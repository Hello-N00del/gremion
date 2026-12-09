// modules/handover/test/snapshot.integration.test.ts
//
// Freeze and finalize: the snapshot is built once and only once, it carries what was true at the freeze,
// the event takes nothing the snapshot should have held afterwards, and the finish (audit anchor, then
// SIGNED) is retry-safe and cannot be completed with two different audit entries.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { verifySnapshot } from '../src/logic/snapshot.ts'
import { retainUntil } from '../src/logic/retention.ts'
import {
  createEvent,
  expectRefusal,
  frozenEvent,
  getEvent,
  rowCount,
  seedTrack,
  signFloor,
  startLeaf,
  storedSnapshot,
  toHandoff,
  uid,
  withEventLockHeld,
  type EventLeaf,
} from './support/event-leaf.ts'

let l: EventLeaf

beforeAll(async () => {
  l = await startLeaf()
}, 90_000)

afterAll(async () => {
  await l?.stop()
}, 60_000)

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)

async function verified(snapshotId: string) {
  const { snap, values, redactions } = await storedSnapshot(l, snapshotId)
  return verifySnapshot(snap.payload, values, redactions.map((r) => r.path), snap.content_hash)
}

describe('freeze', () => {
  it('freezing twice yields the identical snapshot id and content hash, and writes it once', async () => {
    const { view, snapshotId, contentHash } = await frozenEvent(l)
    expect(contentHash).toMatch(/^[0-9a-f]{64}$/)
    const again = await l.call('POST', `/events/${view.id}/freeze`, {})
    expect(again.status).toBe(200)
    expect(again.body.data).toEqual({ snapshotId, contentHash })
    expect(await l.app`SELECT 1 FROM handover_snapshot WHERE event_id = ${view.id}`).toHaveLength(1)
    const [values] = await l.app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId}`
    const again2 = await l.call('POST', `/events/${view.id}/freeze`, {})
    expect(again2.body.data.contentHash).toBe(contentHash)
    const [values2] = await l.app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId}`
    expect(values2!.n).toBe(values!.n)
  })

  it('two freezes at the same time end in one snapshot', async () => {
    const { trackId } = await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'Frau Muster', required: true }] })
    const created = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    await toHandoff(l, created.id)
    await signFloor(l, created.id)
    const [a, b] = await withEventLockHeld(l, created.id, 2, () =>
      Promise.all([l.call('POST', `/events/${created.id}/freeze`, {}), l.call('POST', `/events/${created.id}/freeze`, {})]),
    )
    expect([a.status, b.status]).toEqual([200, 200])
    expect(a.body.data).toEqual(b.body.data)
    expect(await l.app`SELECT 1 FROM handover_snapshot WHERE event_id = ${created.id}`).toHaveLength(1)
  })

  it('verifySnapshot is ok on the stored rows, and the stored values are the document', async () => {
    const { snapshotId, contentHash } = await frozenEvent(l)
    expect(await verified(snapshotId)).toEqual({ ok: true, badPaths: [] })
    const { snap } = await storedSnapshot(l, snapshotId)
    expect(snap.content_hash).toBe(contentHash)
    expect(snap.finalized_at).toBeNull()
    const read = await l.call('GET', `/snapshots/${snapshotId}`)
    expect(read.status).toBe(200)
    expect(read.body.data).toMatchObject({ id: snapshotId, contentHash, auditLogId: null, auditRowHash: null, finalizedAt: null, verification: { ok: true, badPaths: [] }, redactions: [] })
    expect(read.body.data.document).toMatchObject({
      v: 1,
      sections: [{ title: 'Kontakte', body: 'Frau Muster, Raum 12', required: true }],
      gaps: [],
    })
  })

  it('the document holds what was true at the freeze: sections, signatories with capacity, steps, contributions, retention', async () => {
    const track = await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'Frau Muster, Raum 12', required: true }] })
    await l.app`
      INSERT INTO handover_section (track_id, section_type, source_kind, module_id, title, body, required, sort_order)
      VALUES (${track.trackId}, 'open_cards', 'module', 'board', 'Offene Karten', NULL, true, 9)`
    const created = await createEvent(l, {
      trackId: track.trackId,
      outgoing: uid(),
      incoming: uid(),
      termEnd: '2027-03-31',
      requiredSteps: [{ moduleId: 'board', stepId: 'archive_cards' }],
    })
    await l.app`
      INSERT INTO handover_event_contribution (event_id, module_id, section_type, status, payload)
      VALUES (${created.id}, 'board', 'open_cards', 'ok', ${l.app.json({ items: [{ id: 'c1', title: 'Haushalt überarbeiten \u{1F4C2}', assignee: null, dueDate: '2027-01-15' }], totalCount: 1, truncated: false })})`
    await l.call('POST', `/events/${created.id}/steps/board:archive_cards/complete`, {}, 'actor-1')
    await l.call('POST', `/events/${created.id}/questions`, { question: 'Wo ist das Archiv?' })
    await toHandoff(l, created.id)
    await signFloor(l, created.id)
    const frozen = await l.call('POST', `/events/${created.id}/freeze`, {})
    expect(frozen.status).toBe(200)
    const doc = (await l.call('GET', `/snapshots/${frozen.body.data.snapshotId}`)).body.data.document

    expect(doc.event).toMatchObject({ id: created.id, trackId: track.trackId, outgoingUserId: created.outgoingUserId, incomingUserId: created.incomingUserId, termEnd: '2027-03-31' })
    expect(doc.sections.map((s: any) => s.title)).toEqual(['Kontakte', 'Offene Karten'])
    expect(doc.signatories).toHaveLength(2)
    for (const s of doc.signatories) expect(s).toMatchObject({ capacity: 'Referent Finanzen' })
    expect(doc.steps).toEqual([expect.objectContaining({ moduleId: 'board', stepId: 'archive_cards', completedBy: 'actor-1' })])
    expect(doc.contributions[0]).toMatchObject({ moduleId: 'board', sectionType: 'open_cards', status: 'ok' })
    expect(doc.contributions[0].payload.items[0].title).toBe('Haushalt überarbeiten \u{1F4C2}')
    expect(doc.questions).toEqual([expect.objectContaining({ question: 'Wo ist das Archiv?', answer: null })])
    expect(doc.retention).toMatchObject({ rowId: 'RC-HND-TRACK', anchor: 'term_end', anchorDate: '2027-03-31', retainUntil: retainUntil('2027-03-31') })
    expect(doc.retention.snapshotRowId).toBe('RC-HND-SNAP')
  })

  it('a track without a term end anchors retention at the day of the last signature and says so', async () => {
    const { snapshotId, view } = await frozenEvent(l, { termEnd: null })
    const doc = (await l.call('GET', `/snapshots/${snapshotId}`)).body.data.document
    const lastSigned = view.signatories.map((s: any) => s.signedAt as string).sort().at(-1) as string
    expect(doc.retention.anchor).toBe('signed_at')
    expect(doc.retention.anchorDate).toBe(lastSigned.slice(0, 10))
    expect(doc.retention.retainUntil).toBe(retainUntil(lastSigned.slice(0, 10)))
  })

  it('a large contribution (500 cards) with non-ASCII text freezes and verifies', async () => {
    const track = await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'x', required: true }] })
    const created = await createEvent(l, { trackId: track.trackId, outgoing: uid(), incoming: uid() })
    const items = Array.from({ length: 500 }, (_, i) => ({ id: `card-${i}`, title: `Karte ${i} äöüß \u{1F680} ${'W'.repeat(200)}`, detail: null, dueDate: null, assignee: null }))
    await l.app`
      INSERT INTO handover_event_contribution (event_id, module_id, section_type, status, payload)
      VALUES (${created.id}, 'board', 'open_cards', 'ok', ${l.app.json({ items, totalCount: 500, truncated: false })})`
    await toHandoff(l, created.id)
    await signFloor(l, created.id)
    const frozen = await l.call('POST', `/events/${created.id}/freeze`, {})
    expect(frozen.status).toBe(200)
    expect(await verified(frozen.body.data.snapshotId)).toEqual({ ok: true, badPaths: [] })
    const [n] = await l.app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_value WHERE snapshot_id = ${frozen.body.data.snapshotId}`
    expect(n!.n).toBeGreaterThan(1000) // more than one insert chunk
  })

  it('the living playbook stays editable after the freeze: the snapshot keeps the old text', async () => {
    const { snapshotId, trackId } = await frozenEvent(l)
    await l.app`UPDATE handover_section SET body = 'Geaendert nach dem Einfrieren' WHERE track_id = ${trackId}`
    const doc = (await l.call('GET', `/snapshots/${snapshotId}`)).body.data.document
    expect(doc.sections[0].body).toBe('Frau Muster, Raum 12')
    expect(await verified(snapshotId)).toEqual({ ok: true, badPaths: [] })
  })

  it('after the freeze, gaps, questions, answers and steps are refused with 409 frozen and nothing is written', async () => {
    const track = await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'x', required: true }] })
    const created = await createEvent(l, { trackId: track.trackId, outgoing: uid(), incoming: uid(), requiredSteps: [{ moduleId: 'files', stepId: 'handover_folder' }] })
    const q = await l.call('POST', `/events/${created.id}/questions`, { question: 'Offene Frage?' })
    await l.call('POST', `/events/${created.id}/steps/files:handover_folder/complete`, {})
    await toHandoff(l, created.id)
    await signFloor(l, created.id)
    expect((await l.call('POST', `/events/${created.id}/freeze`, {})).status).toBe(200)

    const gaps = await rowCount(l, 'handover_event_gap')
    const questions = await rowCount(l, 'handover_event_question')
    const attempts = [
      l.call('POST', `/events/${created.id}/gaps`, { code: 'later' }),
      l.call('POST', `/events/${created.id}/questions`, { question: 'Noch eine?' }),
      l.call('POST', `/questions/${q.body.data.id}/answer`, { answer: 'Zu spaet' }),
      l.call('POST', `/events/${created.id}/steps/files:handover_folder/complete`, {}),
    ]
    const results = await Promise.all(attempts)
    expect(results.map((r) => [r.status, r.body.error])).toEqual([
      [409, 'frozen'],
      [409, 'frozen'],
      [409, 'frozen'],
      // an already completed step is answered with its stored row, like any repeat
      [200, undefined],
    ])
    expect(await rowCount(l, 'handover_event_gap')).toBe(gaps)
    expect(await rowCount(l, 'handover_event_question')).toBe(questions)
    expect((await getEvent(l, created.id)).questions[0].answer).toBeNull()
  })

  it('after the freeze a step that is still open cannot be completed: 409 frozen', async () => {
    const track = await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'x', required: true }] })
    const created = await createEvent(l, { trackId: track.trackId, outgoing: uid(), incoming: uid(), requiredSteps: [{ moduleId: 'files', stepId: 'handover_folder' }] })
    expect((await l.call('POST', `/events/${created.id}/gaps`, { stepKey: 'files:handover_folder', code: 'later', note: 'wird nachgereicht' })).status).toBe(201)
    await toHandoff(l, created.id)
    await signFloor(l, created.id)
    expect((await l.call('POST', `/events/${created.id}/freeze`, {})).status).toBe(200)
    expectRefusal(await l.call('POST', `/events/${created.id}/steps/files:handover_folder/complete`, {}), 409, 'frozen')
    expect((await getEvent(l, created.id)).steps[0].completedAt).toBeNull()
  })
})

describe('finalize', () => {
  it('SIGNED only through finalize: the event shows its snapshot, and snapshotPending is true in between', async () => {
    const { view, snapshotId } = await frozenEvent(l)
    expect(view).toMatchObject({ state: 'HANDOFF', frozen: true, snapshotPending: true, snapshotId })

    const done = await l.call('POST', `/events/${view.id}/finalize`, { auditLogId: 4711, auditRowHash: HASH_A })
    expect(done.status).toBe(200)
    expect(done.body.data).toMatchObject({ state: 'SIGNED', frozen: true, snapshotPending: false, snapshotId })
    expect(done.body.data.signedAt).not.toBeNull()

    const read = await l.call('GET', `/snapshots/${snapshotId}`)
    expect(read.body.data).toMatchObject({ auditLogId: '4711', auditRowHash: HASH_A })
    expect(read.body.data.finalizedAt).not.toBeNull()
    const [row] = await l.app<{ state: string; signed_at: Date }[]>`SELECT state, signed_at FROM handover_event WHERE id = ${view.id}`
    expect(row!.state).toBe('SIGNED')
  })

  it('finalize twice with the same ids is 200 both times and changes nothing; other ids are 409 audit_mismatch', async () => {
    const { view } = await frozenEvent(l)
    const first = await l.call('POST', `/events/${view.id}/finalize`, { auditLogId: 12, auditRowHash: HASH_A })
    const [before] = await l.app<{ signed_at: Date }[]>`SELECT signed_at FROM handover_event WHERE id = ${view.id}`
    const second = await l.call('POST', `/events/${view.id}/finalize`, { auditLogId: '12', auditRowHash: HASH_A })
    const [after] = await l.app<{ signed_at: Date }[]>`SELECT signed_at FROM handover_event WHERE id = ${view.id}`
    expect([first.status, second.status]).toEqual([200, 200])
    expect(after!.signed_at.getTime()).toBe(before!.signed_at.getTime())
    expect(second.body.data.signedAt).toBe(first.body.data.signedAt)

    for (const body of [
      { auditLogId: 13, auditRowHash: HASH_A },
      { auditLogId: 12, auditRowHash: HASH_B },
    ]) {
      const r = await l.call('POST', `/events/${view.id}/finalize`, body)
      expect(r.status).toBe(409)
      expect(r.body.error).toBe('audit_mismatch')
    }
    expect((await getEvent(l, view.id)).state).toBe('SIGNED')
  })

  it('a crash between the audit write and finalize is retried safely: the event stays HANDOFF and the retry finishes it', async () => {
    const { view } = await frozenEvent(l)
    // the audit entry was written, finalize never arrived
    expect((await getEvent(l, view.id)).snapshotPending).toBe(true)
    // a second freeze while the finish is pending changes nothing
    expect((await l.call('POST', `/events/${view.id}/freeze`, {})).status).toBe(200)
    expect((await l.call('POST', `/events/${view.id}/finalize`, { auditLogId: 99, auditRowHash: HASH_A })).status).toBe(200)
    // and a freeze after SIGNED is still the same snapshot
    const after = await l.call('POST', `/events/${view.id}/freeze`, {})
    expect(after.status).toBe(200)
    expect(after.body.data.snapshotId).toBe((await getEvent(l, view.id)).snapshotId)
  })

  it('two finalizes with different audit entries at once: one wins, the other is audit_mismatch, one SIGNED event', async () => {
    const { view } = await frozenEvent(l)
    const [a, b] = await withEventLockHeld(l, view.id, 2, () =>
      Promise.all([
        l.call('POST', `/events/${view.id}/finalize`, { auditLogId: 1, auditRowHash: HASH_A }),
        l.call('POST', `/events/${view.id}/finalize`, { auditLogId: 2, auditRowHash: HASH_B }),
      ]),
    )
    expect([a.status, b.status].sort((x, y) => x - y)).toEqual([200, 409])
    const loser = a.status === 409 ? a : b
    expect(loser.body.error).toBe('audit_mismatch')
    const [snap] = await l.app<{ audit_log_id: string }[]>`SELECT audit_log_id::text FROM handover_snapshot WHERE event_id = ${view.id}`
    expect(snap!.audit_log_id).toBe(a.status === 200 ? '1' : '2')
    expect((await getEvent(l, view.id)).state).toBe('SIGNED')
  })

  it('refuses malformed audit values with 400 and an event without a snapshot with 409 not_frozen', async () => {
    const { view } = await frozenEvent(l)
    for (const body of [
      { auditLogId: -1, auditRowHash: HASH_A },
      { auditLogId: 1.5, auditRowHash: HASH_A },
      { auditLogId: 'abc', auditRowHash: HASH_A },
      { auditLogId: 1, auditRowHash: '' },
      { auditLogId: 1 },
      { auditLogId: 1, auditRowHash: 'x'.repeat(500) },
    ]) {
      expect((await l.call('POST', `/events/${view.id}/finalize`, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect((await getEvent(l, view.id)).state).toBe('HANDOFF')

    const { trackId } = await seedTrack(l)
    const created = await createEvent(l, { trackId, outgoing: uid() })
    const r = await l.call('POST', `/events/${created.id}/finalize`, { auditLogId: 1, auditRowHash: HASH_A })
    expect(r.status).toBe(409)
    expect(r.body.error).toBe('not_frozen')
  })

  it('an unknown or malformed snapshot id is 404', async () => {
    const unknown = await l.call('GET', `/snapshots/${uid()}`)
    expectRefusal(unknown, 404, 'snapshot_not_found')
    expect(unknown.body).toEqual({ success: false, error: 'snapshot_not_found' })
    expectRefusal(await l.call('GET', '/snapshots/not-a-uuid'), 404, 'snapshot_not_found')
  })
})
