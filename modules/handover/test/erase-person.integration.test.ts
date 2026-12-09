// modules/handover/test/erase-person.integration.test.ts
//
// Erasing a person: afterwards no table of the tenant database holds their user id or name, the events
// they were part of still load, the sealed snapshots still verify (their values are redacted, their
// commitments stay), and the pseudonym is consistent so the rows stay distinct. The call is safe to repeat
// and safe to retry after a crash.
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { verifySnapshot } from '../src/logic/snapshot.ts'
import { createEvent, frozenEvent, expectRefusal, getEvent, seedTrack, signAs, signatoryOf, signFloor, startLeaf, storedSnapshot, toHandoff, uid, type EventLeaf, type Reply } from './support/event-leaf.ts'
import { tenantHandoverDb } from './support/scratch-pg.ts'
import { TENANT_A } from './support/tenants.ts'

let l: EventLeaf

beforeAll(async () => {
  l = await startLeaf()
}, 90_000)

afterAll(async () => {
  await l?.stop()
}, 60_000)

const pseudonymOf = (userId: string): string => `erased-${createHash('sha256').update(userId).digest('hex').slice(0, 16)}`

/** Every table of the tenant database, as text per row, for a "nothing names this person" scan. */
async function tablesNaming(needles: string[]): Promise<string[]> {
  const tables = await l.root<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'handover\\_%'`
  const hits: string[] = []
  for (const { tablename } of tables) {
    const rows = await l.root.unsafe<{ t: string }[]>(`SELECT row_to_json(x)::text AS t FROM "${tablename}" x`)
    for (const needle of needles) {
      if (rows.some((r) => r.t.toLowerCase().includes(needle.toLowerCase()))) hits.push(`${tablename}:${needle}`)
    }
  }
  return hits
}

interface Person {
  id: string
  name: string
}

/** A person with a footprint in every table that can name one. */
async function person(prefix: string): Promise<Person & { eventId: string; snapshotId: string; otherId: string; trackId: string }> {
  const me: Person = { id: uid(), name: `${prefix} Beispiel` }
  const other: Person = { id: uid(), name: 'Bob Gegenueber' }
  const track = await seedTrack(l, { sections: [{ title: 'Kontakte', body: `Ansprechperson ist ${me.name}, Raum 12`, required: true }] })
  await l.app`UPDATE handover_track SET created_by = ${me.id} WHERE id = ${track.trackId}`
  await l.app`UPDATE handover_section SET updated_by = ${me.id} WHERE track_id = ${track.trackId}`

  const created = await createEvent(l, {
    trackId: track.trackId,
    outgoing: me.id,
    outgoingName: me.name,
    incoming: other.id,
    incomingName: other.name,
    termEnd: '2027-03-31',
    requiredSteps: [{ moduleId: 'board', stepId: 'archive_cards' }],
  })
  await l.call('POST', `/events/${created.id}/steps/board:archive_cards/complete`, {}, me.id)
  await l.call('POST', `/events/${created.id}/gaps`, { code: 'later', note: `${me.name} klaert das noch` }, me.id)
  const q = await l.call('POST', `/events/${created.id}/questions`, { question: `Was macht ${me.name} im Sommer?` }, other.id)
  await l.call('POST', `/questions/${q.body.data.id}/answer`, { answer: `${me.name} ist verreist` }, me.id)
  await l.app`
    INSERT INTO handover_event_contribution (event_id, module_id, section_type, status, payload)
    VALUES (${created.id}, 'board', 'open_cards', 'ok',
      ${l.app.json({ items: [{ id: 'c1', title: 'Haushalt', assignee: me.id }, { id: 'c2', title: 'Belege', assignee: me.name }, { id: 'c3', title: 'Ordner', assignee: other.id }], totalCount: 3, truncated: false })})`
  await toHandoff(l, created.id)
  const view = await getEvent(l, created.id)
  for (const kind of ['outgoing', 'incoming']) {
    const s = view.signatories.find((x: any) => x.partyKind === kind)
    const r = await l.call('POST', `/events/${created.id}/signatories/${s.id}/sign`, { stepUpAt: new Date().toISOString(), capacity: kind === 'outgoing' ? `Referent ${me.name}` : 'Nachfolge' }, s.userId)
    expect(r.status).toBe(200)
  }
  const frozen = await l.call('POST', `/events/${created.id}/freeze`, {})
  expect(frozen.status).toBe(200)
  expect((await l.call('POST', `/events/${created.id}/finalize`, { auditLogId: 77, auditRowHash: 'd'.repeat(64) })).status).toBe(200)
  // a redaction the person asked for on an earlier occasion
  const { values } = await storedSnapshot(l, frozen.body.data.snapshotId)
  const path = values.find((v) => v.value === 'Haushalt')!.path
  expect((await l.call('POST', `/snapshots/${frozen.body.data.snapshotId}/redactions`, { path, reason: 'rectification' }, me.id)).status).toBe(200)
  return { ...me, eventId: created.id, snapshotId: frozen.body.data.snapshotId, otherId: other.id, trackId: track.trackId }
}

describe('records of a person', () => {
  it('lists the events a person is in and the snapshot paths that name them', async () => {
    const p = await person('Anna')
    const r = await l.call('GET', `/people/${p.id}/records`)
    expect(r.status).toBe(200)
    expect(r.body.data.events).toHaveLength(1)
    const rec = r.body.data.events[0]
    expect(rec.eventId).toBe(p.eventId)
    expect(rec.paths.length).toBeGreaterThanOrEqual(4)
    const { values } = await storedSnapshot(l, p.snapshotId)
    for (const path of rec.paths) {
      const v = values.find((x) => x.path === path)!
      expect(v.value === null || v.value.includes(p.id) || v.value.toLowerCase().includes(p.name.toLowerCase())).toBe(true)
    }
    expect(rec.paths).toEqual([...rec.paths].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)))
    expect((await l.call('GET', `/people/${uid()}/records`)).body.data).toEqual({ events: [] })
  })
})

describe('erasing a person', () => {
  it('after the erase no table holds the user id or the name, the event loads, the snapshot verifies', async () => {
    const p = await person('Berta')
    const { snap: before } = await storedSnapshot(l, p.snapshotId)
    expect(await tablesNaming([p.id, p.name])).not.toEqual([])

    const r = await l.call('POST', `/people/${p.id}/erase`, {}, 'actor-dpo')
    expect(r.status).toBe(200)
    expect(r.body.data.pseudonym).toBe(pseudonymOf(p.id))
    expect(r.body.data.counts.snapshotValuesRedacted).toBeGreaterThan(0)

    expect(await tablesNaming([p.id, p.name, 'Berta'])).toEqual([])

    const view = await getEvent(l, p.eventId)
    expect(view).toMatchObject({ state: 'SIGNED', outgoingUserId: pseudonymOf(p.id), incomingUserId: p.otherId })
    expect(view.signatories.find((s: any) => s.partyKind === 'outgoing')).toMatchObject({ userId: pseudonymOf(p.id), displayName: '[erased]' })
    expect(view.signatories.find((s: any) => s.partyKind === 'incoming')).toMatchObject({ userId: p.otherId, displayName: 'Bob Gegenueber' })
    expect(view.gaps[0]).toMatchObject({ createdBy: pseudonymOf(p.id), note: '[erased] klaert das noch' })
    expect(view.steps[0].completedBy).toBe(pseudonymOf(p.id))
    expect(view.questions[0]).toMatchObject({ askedBy: p.otherId, answeredBy: pseudonymOf(p.id), question: 'Was macht [erased] im Sommer?', answer: '[erased] ist verreist' })
    expect(view.contributions[0].payload.items.map((i: any) => i.assignee)).toEqual([pseudonymOf(p.id), '[erased]', p.otherId])

    const { snap, values, redactions } = await storedSnapshot(l, p.snapshotId)
    expect(snap.content_hash).toBe(before.content_hash)
    expect(snap.payload).toEqual(before.payload)
    expect(verifySnapshot(snap.payload, values, redactions.map((x) => x.path), snap.content_hash)).toEqual({ ok: true, badPaths: [] })
    expect(redactions.some((x) => x.reason === 'person_erasure' && x.actor === 'actor-dpo')).toBe(true)
    // the earlier redaction the person asked for itself no longer names them
    expect(redactions.some((x) => x.actor === pseudonymOf(p.id))).toBe(true)

    // the other person's data is untouched, and the sealed snapshot still reads
    const read = await l.call('GET', `/snapshots/${p.snapshotId}`)
    expect(read.status).toBe(200)
    expect(read.body.data.verification).toEqual({ ok: true, badPaths: [] })
    expect(read.body.data.document.signatories.find((s: any) => s.partyKind === 'incoming').displayName).toBe('Bob Gegenueber')
    expect(read.body.data.document.signatories.find((s: any) => s.partyKind === 'outgoing').displayName).toBeNull()
    expect((await l.call('GET', `/people/${p.id}/records`)).body.data).toEqual({ events: [] })
  })

  it('the pseudonym is consistent: one person in several events and tables maps to one id, other people stay distinct', async () => {
    const a = await person('Clara')
    // the same person, outgoing in a second open event on another track
    const track2 = await seedTrack(l)
    const second = await createEvent(l, { trackId: track2.trackId, outgoing: a.id, outgoingName: a.name, incoming: a.otherId, incomingName: 'Bob Gegenueber' })
    const r = await l.call('POST', `/people/${a.id}/erase`, {}, 'actor-dpo')
    expect(r.status).toBe(200)
    expect((await getEvent(l, second.id)).outgoingUserId).toBe(pseudonymOf(a.id))
    expect((await getEvent(l, a.eventId)).outgoingUserId).toBe(pseudonymOf(a.id))
    const rows = await l.app<{ user_id: string }[]>`SELECT user_id FROM handover_event_signatory WHERE event_id = ${second.id}`
    expect(new Set(rows.map((x) => x.user_id)).size).toBe(rows.length)
    expect(await tablesNaming([a.id, a.name])).toEqual([])
  })

  it('is idempotent: a second call finds nothing and changes nothing', async () => {
    const p = await person('Dora')
    const first = await l.call('POST', `/people/${p.id}/erase`, {}, 'actor-dpo')
    const [n1] = await l.app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_redaction`
    const second = await l.call('POST', `/people/${p.id}/erase`, {}, 'actor-dpo')
    const [n2] = await l.app<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_snapshot_redaction`
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(Object.values(second.body.data.counts).every((c) => c === 0)).toBe(true)
    expect(n2!.n).toBe(n1!.n)
    // the pseudonym itself is not a person to erase again
    const again = await l.call('POST', `/people/${pseudonymOf(p.id)}/erase`, {}, 'actor-dpo')
    expect(again.status).toBe(200)
    expect(Object.values(again.body.data.counts).every((c) => c === 0)).toBe(true)
  })

  it('finishes after a half-done earlier attempt: some paths already redacted, the rest follow', async () => {
    const p = await person('Emma')
    const { values } = await storedSnapshot(l, p.snapshotId)
    const early = values.find((v) => v.value === p.id)
    expect(early).toBeDefined()
    await l.app`SELECT handover_redact_value(${p.snapshotId}::uuid, ${early!.path}, 'person_erasure', 'actor-dpo')`
    const r = await l.call('POST', `/people/${p.id}/erase`, {}, 'actor-dpo')
    expect(r.status).toBe(200)
    expect(await tablesNaming([p.id, p.name])).toEqual([])
    const { snap, values: after, redactions } = await storedSnapshot(l, p.snapshotId)
    expect(verifySnapshot(snap.payload, after, redactions.map((x) => x.path), snap.content_hash).ok).toBe(true)
    expect(redactions.filter((x) => x.path === early!.path)).toHaveLength(1)
  })

  it('is one transaction: a failure in the middle leaves the person untouched', async () => {
    const p = await person('Frieda')
    // a snapshot value row the erase cannot redact (made unreadable for it) is not possible with the seal in
    // place, so provoke the failure from the other side: a gap row the update refuses
    await l.root`ALTER TABLE handover_event_gap ADD CONSTRAINT test_refuses_erased CHECK (created_by NOT LIKE 'erased-%') NOT VALID`
    try {
      const r = await l.call('POST', `/people/${p.id}/erase`, {}, 'actor-dpo')
      expect(r.status).toBe(500)
    } finally {
      await l.root`ALTER TABLE handover_event_gap DROP CONSTRAINT test_refuses_erased`
    }
    const view = await getEvent(l, p.eventId)
    expect(view.outgoingUserId).toBe(p.id)
    expect(view.signatories.find((s: any) => s.partyKind === 'outgoing').displayName).toBe(p.name)
    const { values } = await storedSnapshot(l, p.snapshotId)
    expect(values.find((v) => v.value === p.id)).toBeDefined()
    // and the retry, with the obstacle gone, completes it
    expect((await l.call('POST', `/people/${p.id}/erase`, {}, 'actor-dpo')).status).toBe(200)
    expect(await tablesNaming([p.id, p.name])).toEqual([])
  })

  it('a person who erases themselves: the redaction log names the pseudonym, not them', async () => {
    const p = await person('Greta')
    const r = await l.call('POST', `/people/${p.id}/erase`, {}, p.id)
    expect(r.status).toBe(200)
    expect(await tablesNaming([p.id, p.name])).toEqual([])
  })

  it('a single-word name matches a whole value only: Jan does not take Januar, neben or Jan Hoffmann with it', async () => {
    const bystanderBody = 'Januar bis neben dem Buero, Jan Hoffmann bleibt Ansprechperson'
    const track = await seedTrack(l, { sections: [{ title: 'Kontakte', body: bystanderBody, required: true }] })
    const bystander = await frozenEvent(l, { trackId: track.trackId })
    const me = uid()
    const mine = await frozenEvent(l, { outgoing: me, outgoingName: 'Jan' })
    const before = await l.call('GET', `/snapshots/${bystander.snapshotId}`)
    expect(before.body.data.document.sections[0].body).toBe(bystanderBody)

    const r = await l.call('POST', `/people/${me}/erase`, {}, 'actor-dpo')
    expect(r.status).toBe(200)

    // the person's own name, as a whole value, is gone from their snapshot; the bystander's text is untouched
    const mineAfter = await l.call('GET', `/snapshots/${mine.snapshotId}`)
    expect(mineAfter.body.data.document.signatories.find((s: any) => s.partyKind === 'outgoing').displayName).toBeNull()
    const after = await l.call('GET', `/snapshots/${bystander.snapshotId}`)
    expect(after.body.data.document.sections[0].body).toBe(bystanderBody)
    expect(after.body.data.redactions).toEqual([])
    const [living] = await l.app<{ body: string }[]>`SELECT body FROM handover_section WHERE track_id = ${track.trackId}`
    expect(living!.body).toBe(bystanderBody)
    expect(await tablesNaming([me])).toEqual([])
  })

  it('refuses a request without an actor and leaves a person with no records alone', async () => {
    expect((await l.call('POST', `/people/${uid()}/erase`, {}, null)).status).toBe(400)
    const r = await l.call('POST', `/people/${uid()}/erase`, {}, 'actor-dpo')
    expect(r.status).toBe(200)
    expect(Object.values(r.body.data.counts).every((c) => c === 0)).toBe(true)
  })

  it('an open event of the person keeps working after the erase: its other party still sees it', async () => {
    const { trackId } = await seedTrack(l)
    const me = uid()
    const other = uid()
    const created = await createEvent(l, { trackId, outgoing: me, incoming: other, outgoingName: 'Hanna Beispiel', incomingName: 'Ida Gegenueber' })
    await l.call('POST', `/people/${me}/erase`, {}, 'actor-dpo')
    const view = await getEvent(l, created.id)
    expect(view.state).toBe('PREPARING')
    expect(view.outgoingUserId).toBe(pseudonymOf(me))
    expect(view.incomingUserId).toBe(other)
    // the same track can host a new open event for another person afterwards
    expect((await frozenEvent(l, { trackId })).view.state).toBe('HANDOFF')
  })
})

// An erased person who had not signed can never sign. The event must neither take a signature that leads
// nowhere nor stay closed to a replacement when a signature came first.
describe('an unsigned party who is erased does not leave the event stuck', () => {
  const erase = async (id: string): Promise<void> => {
    expect((await l.call('POST', `/people/${id}/erase`, {}, 'actor-dpo')).status).toBe(200)
  }
  const party = (partyKind: string, userId: string, displayName = 'Nora Nachfolge') => ({ partyKind, userId, displayName })
  const designate = (eventId: string, signatories: unknown[]): Promise<Reply> => l.call('PUT', `/events/${eventId}/signatories`, { signatories })
  const start = async (countersign = false) => {
    const { trackId } = await seedTrack(l, { countersign })
    const [out, inc, counter] = [uid(), uid(), uid()]
    const { id } = await createEvent(l, { trackId, outgoing: out, incoming: inc, outgoingName: 'Olga Vorgang', incomingName: 'Ivo Nachgang' })
    const base = [party('outgoing', out, 'Olga Vorgang'), party('incoming', inc, 'Ivo Nachgang')]
    if (countersign) expect((await designate(id, [...base, party('countersign', counter, 'Carla Gegen')])).status).toBe(200)
    await toHandoff(l, id)
    return { id, out, inc, counter, base }
  }
  const freeze = (id: string): Promise<Reply> => l.call('POST', `/events/${id}/freeze`, {})

  it('erased before any signature: the other party cannot sign until the designation is fixed, then it freezes', async () => {
    const e = await start()
    await erase(e.out)
    expectRefusal(await signAs(l, await getEvent(l, e.id), 'incoming'), 422, 'floor_unreachable')
    const next = uid()
    expect((await designate(e.id, [party('outgoing', next), e.base[1]])).status).toBe(200)
    await signFloor(l, e.id)
    expect((await freeze(e.id)).status).toBe(200)
  })

  it('an erased incoming party closes the witness path too, so the first signature is refused', async () => {
    const e = await start()
    expect((await designate(e.id, [...e.base, party('witness', uid())])).status).toBe(200)
    await erase(e.inc)
    expectRefusal(await signAs(l, await getEvent(l, e.id), 'outgoing'), 422, 'floor_unreachable')
  })

  it.each(['outgoing', 'incoming'])('a signature first, then the unsigned %s party is erased: only that party is replaced, then it freezes', async (gone) => {
    const e = await start()
    const signer = gone === 'outgoing' ? 'incoming' : 'outgoing'
    const signed = await signAs(l, await getEvent(l, e.id), signer)
    expect(signed.status).toBe(200)
    await erase(gone === 'outgoing' ? e.out : e.inc)
    const kept = { partyKind: signer, userId: signed.body.data.userId, displayName: 'Ein Anderer Name' }
    // the signature stays: its person cannot be dropped, and nobody is added beyond the replacement
    expectRefusal(await designate(e.id, [party('outgoing', uid()), party('incoming', uid())]), 409, 'signatories_locked')
    expectRefusal(await designate(e.id, [kept, party(gone, uid()), party('witness', uid())]), 409, 'signatories_locked')
    const next = uid()
    expect((await designate(e.id, [kept, party(gone, next)])).status).toBe(200)
    const view = await getEvent(l, e.id)
    expect(signatoryOf(view, signer)).toEqual(signed.body.data)
    expect(signatoryOf(view, gone).userId).toBe(next)
    expect(gone === 'outgoing' ? view.outgoingUserId : view.incomingUserId).toBe(next)
    // nobody erased is left: the designation is closed again
    expectRefusal(await designate(e.id, [kept, party(gone, uid())]), 409, 'signatories_locked')
    expect((await signAs(l, view, gone)).status).toBe(200)
    expect((await freeze(e.id)).status).toBe(200)
  })

  it('the erased successor can give way to a witness, but not to nobody', async () => {
    const e = await start()
    expect((await signAs(l, await getEvent(l, e.id), 'outgoing')).status).toBe(200)
    await erase(e.inc)
    expectRefusal(await designate(e.id, [e.base[0]]), 422, 'floor_unreachable')
    expect((await designate(e.id, [e.base[0], party('witness', uid())])).status).toBe(200)
    expect((await l.call('POST', `/events/${e.id}/gaps`, { code: 'no_successor' })).status).toBe(201)
    expect((await signAs(l, await getEvent(l, e.id), 'witness')).status).toBe(200)
    expect((await freeze(e.id)).status).toBe(200)
  })

  it('an erased required countersigner is replaced after both parties signed', async () => {
    const e = await start(true)
    await signFloor(l, e.id)
    await erase(e.counter)
    expectRefusal(await designate(e.id, e.base), 422, 'countersign_required')
    expect((await designate(e.id, [...e.base, party('countersign', uid())])).status).toBe(200)
    expect((await signAs(l, await getEvent(l, e.id), 'countersign')).status).toBe(200)
    expect((await freeze(e.id)).status).toBe(200)
  })
})

// The cases a review found: what the first matcher missed, and what two writers at once could undo.

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Statements of the tenant database that currently wait for a lock held by somebody else. */
async function waitForLockWaiters(n: number): Promise<void> {
  const deadline = Date.now() + 15_000
  for (;;) {
    const [w] = await l.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = ${tenantHandoverDb(TENANT_A.id)} AND wait_event_type = 'Lock' AND state = 'active'`
    if (w!.n >= n) return
    if (Date.now() > deadline) throw new Error(`only ${w!.n} of ${n} statements are waiting on a lock`)
    await sleep(25)
  }
}

/** A side transaction that runs `hold` (taking its locks) and keeps them until `release` is called. */
async function holdLocks(hold: (tx: any) => Promise<void>): Promise<{ release: () => Promise<void> }> {
  let release!: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  let ready!: () => void
  const readyP = new Promise<void>((r) => {
    ready = r
  })
  const held = l.root.begin(async (tx) => {
    await hold(tx)
    ready()
    await gate
  })
  held.catch(() => {})
  await readyP
  return {
    async release() {
      release()
      await held
    },
  }
}

const expectStatus = (r: Reply, status: number): void => expect({ status: r.status, error: r.body?.error }).toEqual({ status, error: undefined })

const NFD = (s: string): string => s.normalize('NFD')

describe('names the first matcher missed', () => {
  it('a name with the German genitive s or an apostrophe s is still the name', async () => {
    const me = uid()
    const body = 'Erika Mustermanns Ordner steht im Schrank, Erika Mustermann’s Notizen auch, Erika Mustermann’ Schluessel nicht'
    const track = await seedTrack(l, { sections: [{ title: 'Ablage', body, required: true }] })
    const ev = await frozenEvent(l, { trackId: track.trackId, outgoing: me, outgoingName: 'Erika Mustermann' })
    expect((await l.call('POST', `/people/${me}/erase`, {}, 'actor-dpo')).status).toBe(200)
    expect(await tablesNaming(['Erika Mustermann', me])).toEqual([])
    const [living] = await l.app<{ body: string }[]>`SELECT body FROM handover_section WHERE track_id = ${track.trackId}`
    expect(living!.body).toBe('[erased] Ordner steht im Schrank, [erased] Notizen auch, [erased] Schluessel nicht')
    const read = await l.call('GET', `/snapshots/${ev.snapshotId}`)
    expect(read.body.data.document.sections[0].body).toBeNull()
    expect(read.body.data.verification.ok).toBe(true)
  })

  it('whitespace runs, line breaks and the decomposed form of a name do not hide it', async () => {
    const me = uid()
    const name = 'Jörg Müller'
    const bodies = ['Jörg   Müller ist erreichbar', 'Jörg\nMüller ist erreichbar', `${NFD(name)} ist erreichbar`, 'Jörg Müller ist erreichbar', 'JÖRG MÜLLER ist erreichbar']
    const track = await seedTrack(l, { sections: bodies.map((body, i) => ({ title: `Teil ${i}`, body, required: false })) })
    const ev = await frozenEvent(l, { trackId: track.trackId, outgoing: me, outgoingName: name })
    expect((await l.call('POST', `/people/${me}/erase`, {}, 'actor-dpo')).status).toBe(200)
    const rows = await l.app<{ body: string }[]>`SELECT body FROM handover_section WHERE track_id = ${track.trackId}`
    for (const r of rows) expect(r.body).toBe('[erased] ist erreichbar')
    const read = await l.call('GET', `/snapshots/${ev.snapshotId}`)
    for (const s of read.body.data.document.sections) expect(s.body).toBeNull()
    expect(read.body.data.verification.ok).toBe(true)
    // the name as it was written, in any form, is nowhere in the sealed values either
    const { values } = await storedSnapshot(l, ev.snapshotId)
    expect(values.filter((v) => v.value !== null && /m(ü|ü)ller/i.test(v.value))).toEqual([])
  })

  it('the name of the track and its description go with the person', async () => {
    const me = uid()
    const track = await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'Raum 12', required: true }] })
    await l.app`UPDATE handover_track SET name = 'Kasse (Tilda Testfrau)', description = 'Nachfolge von Tilda Testfrau' WHERE id = ${track.trackId}`
    const ev = await frozenEvent(l, { trackId: track.trackId, outgoing: me, outgoingName: 'Tilda Testfrau' })
    expect((await l.call('POST', `/people/${me}/erase`, {}, 'actor-dpo')).status).toBe(200)
    expect(await tablesNaming(['Tilda Testfrau', me])).toEqual([])
    const [t] = await l.app<{ name: string; description: string }[]>`SELECT name, description FROM handover_track WHERE id = ${track.trackId}`
    expect(t).toEqual({ name: 'Kasse ([erased])', description: 'Nachfolge von [erased]' })
    const read = await l.call('GET', `/snapshots/${ev.snapshotId}`)
    expect(read.body.data.document.track.name).toBeNull()
    expect(read.body.data.verification.ok).toBe(true)
  })
})

describe('two people with the same name', () => {
  it.each(['Anna Namensgleich', 'Jan'])('erasing one %s leaves the sealed snapshot of the other one alone', async (name) => {
    const a = uid()
    const b = uid()
    const ea = await frozenEvent(l, { outgoing: a, outgoingName: name })
    const eb = await frozenEvent(l, { outgoing: b, outgoingName: name })
    expect((await l.call('POST', `/people/${a}/erase`, {}, 'actor-dpo')).status).toBe(200)
    const outgoing = (r: Reply): any => r.body.data.document.signatories.find((s: any) => s.partyKind === 'outgoing')
    const readA = await l.call('GET', `/snapshots/${ea.snapshotId}`)
    const readB = await l.call('GET', `/snapshots/${eb.snapshotId}`)
    expect(outgoing(readA)).toMatchObject({ displayName: null, userId: null })
    expect(outgoing(readB)).toMatchObject({ displayName: name, userId: b })
    expect(readB.body.data.redactions).toEqual([])
    expect(readB.body.data.verification.ok).toBe(true)
    const [living] = await l.app<{ display_name: string }[]>`SELECT display_name FROM handover_event_signatory WHERE event_id = ${eb.view.id} AND user_id = ${b}`
    expect(living!.display_name).toBe(name)
  })
})

describe('writers at the same time', () => {
  it('two erasures that name each other on one section both finish: no erased name comes back', async () => {
    const a = uid()
    const b = uid()
    const track = await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'Ada Eins und Ben Zwei', required: true }] })
    await createEvent(l, { trackId: track.trackId, outgoing: a, outgoingName: 'Ada Eins' })
    await createEvent(l, { trackId: track.trackId, outgoing: b, outgoingName: 'Ben Zwei' })
    const hold = await holdLocks(async (tx) => {
      await tx`SELECT 1 FROM handover_section WHERE track_id = ${track.trackId} FOR UPDATE`
    })
    let both: Promise<[Reply, Reply]>
    try {
      both = Promise.all([l.call('POST', `/people/${a}/erase`, {}, 'actor-dpo'), l.call('POST', `/people/${b}/erase`, {}, 'actor-dpo')])
      await waitForLockWaiters(2)
    } finally {
      await hold.release()
    }
    const [ra, rb] = await both
    expect([ra.status, rb.status]).toEqual([200, 200])
    const [living] = await l.app<{ body: string }[]>`SELECT body FROM handover_section WHERE track_id = ${track.trackId}`
    expect(living!.body).toBe('[erased] und [erased]')
    expect(await tablesNaming(['Ada Eins', 'Ben Zwei', a, b])).toEqual([])
  })

  it('a section edit that commits while an erase waits is not overwritten with the old text', async () => {
    const me = uid()
    const track = await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'alt: Ruth Zufall ist zustaendig', required: true }] })
    await createEvent(l, { trackId: track.trackId, outgoing: me, outgoingName: 'Ruth Zufall' })
    const hold = await holdLocks(async (tx) => {
      await tx`UPDATE handover_section SET body = 'neu und wichtig', updated_at = now() WHERE track_id = ${track.trackId}`
    })
    let running: Promise<Reply>
    try {
      running = l.call('POST', `/people/${me}/erase`, {}, 'actor-dpo')
      await waitForLockWaiters(1)
    } finally {
      await hold.release()
    }
    expect((await running).status).toBe(200)
    const [living] = await l.app<{ body: string }[]>`SELECT body FROM handover_section WHERE track_id = ${track.trackId}`
    expect(living!.body).toBe('neu und wichtig')
  })

  it('a freeze in flight on another event of the track cannot seal the name after the erase has finished', async () => {
    const me = uid()
    const other = uid()
    const track = await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'Ansprechperson Greta Gefroren, Raum 4', required: true }] })
    await createEvent(l, { trackId: track.trackId, outgoing: me, outgoingName: 'Greta Gefroren' })
    const second = await createEvent(l, { trackId: track.trackId, outgoing: other, incoming: uid(), outgoingName: 'Otto Anders', incomingName: 'Bob Example' })
    await toHandoff(l, second.id)
    await signFloor(l, second.id)
    // hold the freeze at the insert of its values: by then it has read the playbook
    const hold = await holdLocks(async (tx) => {
      await tx`LOCK TABLE handover_snapshot_value IN SHARE ROW EXCLUSIVE MODE`
    })
    let freezing: Promise<Reply>
    let erasing: Promise<Reply>
    try {
      freezing = l.call('POST', `/events/${second.id}/freeze`, {})
      await waitForLockWaiters(1)
      erasing = l.call('POST', `/people/${me}/erase`, {}, 'actor-dpo')
      await sleep(1500)
    } finally {
      await hold.release()
    }
    const [f, e] = await Promise.all([freezing, erasing])
    expect([f.status, e.status]).toEqual([200, 200])
    expect(await tablesNaming(['Greta Gefroren', me])).toEqual([])
    const read = await l.call('GET', `/snapshots/${f.body.data.snapshotId}`)
    expect(read.body.data.verification.ok).toBe(true)
  })
})

describe('locks in one order', () => {
  /** The ids of every signatory row, in the order the erasure locks them. */
  async function signatoryIds(): Promise<string[]> {
    return (await l.root<{ id: string }[]>`SELECT id FROM handover_event_signatory ORDER BY id`).map((r) => r.id)
  }

  it('a designation that updates the rows of one event in another order than their ids does not deadlock with a lock held from the side', async () => {
    const me = uid()
    const { trackId } = await seedTrack(l)
    const created = await createEvent(l, { trackId, outgoing: me, outgoingName: 'Ida Reihenfolge', incoming: uid(), incomingName: 'Jonas Reihenfolge' })
    const rows = await l.root<{ id: string; user_id: string; party_kind: string; display_name: string }[]>`
      SELECT id, user_id, party_kind, display_name FROM handover_event_signatory WHERE event_id = ${created.id} ORDER BY id`
    expect(rows).toHaveLength(2)
    const [low, high] = rows as [(typeof rows)[number], (typeof rows)[number]]

    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    let lowLocked!: () => void
    const lowLockedP = new Promise<void>((r) => {
      lowLocked = r
    })
    // a side transaction that holds the LOWER row first and takes the HIGHER one later, as the erasure does
    const side = l.root.begin(async (tx) => {
      await tx`SELECT 1 FROM handover_event_signatory WHERE id = ${low.id} FOR UPDATE`
      lowLocked()
      await gate
      await tx`SELECT 1 FROM handover_event_signatory WHERE id = ${high.id} FOR UPDATE`
    })
    side.catch(() => {})
    await lowLockedP
    // the designation lists the HIGHER row first
    const list = [high, low].map((r) => ({ partyKind: r.party_kind, userId: r.user_id, displayName: `${r.display_name} geaendert` }))
    const designating = l.call('PUT', `/events/${created.id}/signatories`, { signatories: list })
    await waitForLockWaiters(1)
    release()
    const sideResult = await side.then(
      () => 'ok',
      (e: any) => `failed ${e?.code}`,
    )
    const reply = await designating
    expect({ side: sideResult, status: reply.status }).toEqual({ side: 'ok', status: 200 })
  })

  it('an erasure that is chosen as the deadlock victim runs again and finishes', async () => {
    const me = uid()
    const { trackId } = await seedTrack(l)
    await createEvent(l, { trackId, outgoing: me, outgoingName: 'Karla Verlierer', incoming: uid(), incomingName: 'Lukas Gewinner' })
    const ids = await signatoryIds()
    const first = ids[0]!
    const last = ids[ids.length - 1]!
    expect(first).not.toBe(last)

    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    let lastLocked!: () => void
    const lastLockedP = new Promise<void>((r) => {
      lastLocked = r
    })
    // the side transaction holds the LAST row and then asks for the FIRST one, which the erasure holds by then:
    // a cycle. Its own detection is set far out, so the erasure is the one Postgres aborts (40P01).
    const side = l.root.begin(async (tx) => {
      await tx`SET LOCAL deadlock_timeout = '30s'`
      await tx`SELECT 1 FROM handover_event_signatory WHERE id = ${last} FOR UPDATE`
      lastLocked()
      await gate
      await tx`SELECT 1 FROM handover_event_signatory WHERE id = ${first} FOR UPDATE`
    })
    side.catch(() => {})
    await lastLockedP
    const erasing = l.call('POST', `/people/${me}/erase`, {}, 'actor-dpo')
    await waitForLockWaiters(1)
    release()
    await side
    const reply = await erasing
    expectStatus(reply, 200)
    expect(await tablesNaming([me, 'Karla Verlierer'])).toEqual([])
  })
})

describe('retry safety', () => {
  it('a person with a second open event on a track where the first one already carries the pseudonym still erases', async () => {
    const me = uid()
    const { trackId } = await seedTrack(l)
    const first = await createEvent(l, { trackId, outgoing: me, outgoingName: 'Hanna Beispiel' })
    expect((await l.call('POST', `/people/${me}/erase`, {}, 'actor-dpo')).status).toBe(200)
    const second = await createEvent(l, { trackId, outgoing: me, outgoingName: 'Hanna Beispiel' })
    const again = await l.call('POST', `/people/${me}/erase`, {}, 'actor-dpo')
    expect(again.status).toBe(200)
    expect(await tablesNaming([me, 'Hanna Beispiel'])).toEqual([])
    const a = (await getEvent(l, first.id)).outgoingUserId as string
    const b = (await getEvent(l, second.id)).outgoingUserId as string
    expect(a).toBe(pseudonymOf(me))
    expect(b.startsWith(pseudonymOf(me))).toBe(true)
    expect(b).not.toBe(a)
    // the signatory row of the event that carries the suffix carries it too, so saving the designation again works
    const view = await getEvent(l, second.id)
    const outgoing = view.signatories.find((x: any) => x.partyKind === 'outgoing')
    expect(outgoing.userId).toBe(view.outgoingUserId)
    const save = await l.call('PUT', `/events/${second.id}/signatories`, {
      signatories: view.signatories.map((x: any) => ({ partyKind: x.partyKind, userId: x.userId, displayName: x.displayName })),
    })
    expect({ status: save.status, error: save.body?.error }).toEqual({ status: 200, error: undefined })
    expect((await getEvent(l, second.id)).outgoingUserId).toBe(view.outgoingUserId)
    // and once more: nothing is left to do
    const third = await l.call('POST', `/people/${me}/erase`, {}, 'actor-dpo')
    expect(Object.values(third.body.data.counts).every((c) => c === 0)).toBe(true)
  })
})
