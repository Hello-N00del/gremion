// modules/handover/test/signing-lock.integration.test.ts
//
// Signing and the lock around it (Review Focus 3): only the designated person signs, a second click
// returns the stored row, the designation is closed once a signature exists, a frozen event takes no new
// signature, the step-up time reaches the snapshot as given, and the calls that change an event serialise
// on its row so a frozen snapshot can never miss a signature.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createEvent,
  expectRefusal,
  getEvent,
  NOW_ISO,
  rowCount,
  seedTrack,
  signAs,
  signatoryOf,
  signFloor,
  startLeaf,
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

async function handoffEvent(opts: { witnessAndCounter?: boolean } = {}): Promise<{ view: any; witness?: string; counter?: string }> {
  const { trackId } = await seedTrack(l, { countersign: opts.witnessAndCounter ?? false })
  const created = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
  let witness: string | undefined
  let counter: string | undefined
  if (opts.witnessAndCounter) {
    witness = uid()
    counter = uid()
    const r = await l.call('PUT', `/events/${created.id}/signatories`, {
      signatories: [
        { partyKind: 'outgoing', userId: created.outgoingUserId, displayName: 'Alice Example' },
        { partyKind: 'incoming', userId: created.incomingUserId, displayName: 'Bob Example' },
        { partyKind: 'witness', userId: witness, displayName: 'Carol Example' },
        { partyKind: 'countersign', userId: counter, displayName: 'Dora Example' },
      ],
    })
    if (r.status !== 200) throw new Error(`designation failed: ${r.status} ${JSON.stringify(r.body)}`)
  }
  await toHandoff(l, created.id)
  return { view: await getEvent(l, created.id), witness, counter }
}

describe('who signs and when', () => {
  it('a signature by anyone but the designated person is 403 and leaves the row untouched', async () => {
    const { view } = await handoffEvent()
    const s = signatoryOf(view, 'outgoing')
    const other = signatoryOf(view, 'incoming').userId
    for (const actor of [other, 'actor-admin', uid()]) {
      const r = await l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, { stepUpAt: NOW_ISO(), capacity: 'Referent' }, actor)
      expect(r.status).toBe(403)
    }
    const after = signatoryOf(await getEvent(l, view.id), 'outgoing')
    expect(after).toMatchObject({ signedAt: null, capacity: null, stepUpAt: null })
  })

  it('signing twice returns the same row: one signed_at, one row, the first capacity wins', async () => {
    const { view } = await handoffEvent()
    const s = signatoryOf(view, 'outgoing')
    const rows = await rowCount(l, 'handover_event_signatory')
    const first = await l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, { stepUpAt: NOW_ISO(), capacity: 'Kassenwart' }, s.userId)
    const second = await l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, { stepUpAt: NOW_ISO(), capacity: 'Etwas ganz anderes' }, s.userId)
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(second.body.data).toEqual(first.body.data)
    expect(first.body.data.capacity).toBe('Kassenwart')
    expect(await rowCount(l, 'handover_event_signatory')).toBe(rows)
    const [stored] = await l.app<{ n: number; signed: number }[]>`
      SELECT count(*)::int AS n, count(DISTINCT signed_at)::int AS signed FROM handover_event_signatory WHERE id = ${s.id}`
    expect(stored).toEqual({ n: 1, signed: 1 })
  })

  it('two clicks at the same time end in one signature', async () => {
    const { view } = await handoffEvent()
    const s = signatoryOf(view, 'incoming')
    const body = { stepUpAt: NOW_ISO(), capacity: 'Nachfolger' }
    const [a, b] = await Promise.all([
      l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, body, s.userId),
      l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, body, s.userId),
    ])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(a.body.data.signedAt).toBe(b.body.data.signedAt)
    expect(a.body.data.signedAt).not.toBeNull()
  })

  it('a signature is accepted in HANDOFF only', async () => {
    const { trackId } = await seedTrack(l)
    const created = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    const view = await getEvent(l, created.id)
    const s = signatoryOf(view, 'outgoing')
    const early = await l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, { stepUpAt: NOW_ISO(), capacity: 'Referent' }, s.userId)
    expect(early.status).toBe(409)
    expect(early.body.error).toBe('wrong_state')
  })

  it('an unknown signatory is 404; an empty capacity is 422; a bad step-up time is 422', async () => {
    const { view } = await handoffEvent()
    const s = signatoryOf(view, 'outgoing')
    expectRefusal(await l.call('POST', `/events/${view.id}/signatories/${uid()}/sign`, { stepUpAt: NOW_ISO(), capacity: 'x' }, s.userId), 404, 'signatory_not_found')
    expectRefusal(await l.call('POST', `/events/${view.id}/signatories/not-a-uuid/sign`, { stepUpAt: NOW_ISO(), capacity: 'x' }, s.userId), 404, 'signatory_not_found')
    for (const capacity of ['', '   ']) {
      const r = await l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, { stepUpAt: NOW_ISO(), capacity }, s.userId)
      expect(r.status).toBe(422)
      expect(r.body.error).toBe('capacity_required')
    }
    const garbage = await l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, { stepUpAt: 'yesterday', capacity: 'Referent' }, s.userId)
    expect(garbage.status).toBe(422)
    expect(garbage.body.error).toBe('invalid_step_up')
    // only the canonical ISO form is stored verbatim; anything else would come back changed
    const loose = await l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, { stepUpAt: '2026-12-08T10:00:00Z', capacity: 'Referent' }, s.userId)
    expect(loose.status).toBe(422)
    const future = await l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, { stepUpAt: new Date(Date.now() + 3_600_000).toISOString(), capacity: 'Referent' }, s.userId)
    expect(future.status).toBe(422)
    expect(future.body.error).toBe('invalid_step_up')
    expect(signatoryOf(await getEvent(l, view.id), 'outgoing').signedAt).toBeNull()
  })

  it('the capacity goes through the secret guard', async () => {
    const { view } = await handoffEvent()
    const s = signatoryOf(view, 'outgoing')
    const r = await l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, { stepUpAt: NOW_ISO(), capacity: 'Passwort: hunter2hunter2' }, s.userId)
    expect(r.status).toBe(422)
    expect(r.body.error).toBe('looks_like_secret')
    expect(signatoryOf(await getEvent(l, view.id), 'outgoing').signedAt).toBeNull()
  })
})

describe('an event cannot be signed into a dead end', () => {
  const designation = (list: { partyKind: string; userId: string; displayName: string }[]) => ({ signatories: list })

  it('a track that asks for a countersignature: the first signature is refused while nobody is designated for it, and the designation stays open', async () => {
    const { trackId } = await seedTrack(l, { countersign: true })
    const created = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    await toHandoff(l, created.id)
    const view = await getEvent(l, created.id)
    for (const kind of ['outgoing', 'incoming']) {
      const r = await signAs(l, view, kind)
      expect(r.status, kind).toBe(422)
      expect(r.body, kind).toMatchObject({ error: 'floor_unreachable', missing: ['countersignature'] })
    }
    expect((await getEvent(l, created.id)).signatories.filter((s: any) => s.signedAt !== null)).toHaveLength(0)
    // the way out: designate the countersignature, then the event runs to the freeze
    const counter = uid()
    const fixed = await l.call(
      'PUT',
      `/events/${created.id}/signatories`,
      designation([
        { partyKind: 'outgoing', userId: view.outgoingUserId, displayName: 'Alice Example' },
        { partyKind: 'incoming', userId: view.incomingUserId, displayName: 'Bob Example' },
        { partyKind: 'countersign', userId: counter, displayName: 'Dora Example' },
      ]),
    )
    expect(fixed.status).toBe(200)
    const again = fixed.body.data
    for (const kind of ['outgoing', 'incoming', 'countersign']) expect((await signAs(l, again, kind, 'Referent')).status, kind).toBe(200)
    expect((await l.call('POST', `/events/${created.id}/freeze`, {})).status).toBe(200)
  })

  it('an event with only an outgoing party: the signature is refused until a successor or a witness is designated', async () => {
    const { trackId } = await seedTrack(l)
    const created = await createEvent(l, { trackId, outgoing: uid(), incoming: null })
    await toHandoff(l, created.id)
    const view = await getEvent(l, created.id)
    const refused = await signAs(l, view, 'outgoing')
    expect(refused.status).toBe(422)
    expect(refused.body).toMatchObject({ error: 'floor_unreachable', missing: ['incoming_acknowledgement_or_witness_with_no_successor_gap'] })
    expect((await getEvent(l, created.id)).signatories.every((s: any) => s.signedAt === null)).toBe(true)

    const witness = uid()
    const fixed = await l.call(
      'PUT',
      `/events/${created.id}/signatories`,
      designation([
        { partyKind: 'outgoing', userId: view.outgoingUserId, displayName: 'Alice Example' },
        { partyKind: 'witness', userId: witness, displayName: 'Carol Example' },
      ]),
    )
    expect(fixed.status).toBe(200)
    expect((await signAs(l, fixed.body.data, 'outgoing')).status).toBe(200)
    // the no-successor gap may still be recorded after the first signature
    expect((await l.call('POST', `/events/${created.id}/gaps`, { code: 'no_successor', note: 'Das Amt ist noch unbesetzt' })).status).toBe(201)
    expect((await signAs(l, fixed.body.data, 'witness', 'Zeugin')).status).toBe(200)
    expect((await l.call('POST', `/events/${created.id}/freeze`, {})).status).toBe(200)
  })

  it('a repeat click on a stored signature is still answered with the row, whatever the designation looks like', async () => {
    const { view } = await handoffEvent()
    expect((await signAs(l, view, 'outgoing')).status).toBe(200)
    expect((await signAs(l, view, 'outgoing')).status).toBe(200)
  })
})

describe('a step-up time the database cannot store', () => {
  it.each(['0000-01-01T00:00:00.000Z', '0000-12-31T23:59:59.999Z'])('%s is 422 invalid_step_up, not an internal error', async (stepUpAt) => {
    const { view } = await handoffEvent()
    const s = signatoryOf(view, 'outgoing')
    const r = await l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, { stepUpAt, capacity: 'Referent' }, s.userId)
    expectRefusal(r, 422, 'invalid_step_up')
    expect(signatoryOf(await getEvent(l, view.id), 'outgoing').signedAt).toBeNull()
  })
})

describe('the designation is locked once someone has signed', () => {
  it('PUT /signatories after the first signature is 409 signatories_locked and changes nothing', async () => {
    const { view } = await handoffEvent()
    expect((await signAs(l, view, 'outgoing')).status).toBe(200)
    const before = await getEvent(l, view.id)
    const r = await l.call('PUT', `/events/${view.id}/signatories`, {
      signatories: [
        { partyKind: 'outgoing', userId: view.outgoingUserId, displayName: 'Alice Example' },
        { partyKind: 'incoming', userId: uid(), displayName: 'Someone Else' },
      ],
    })
    expect(r.status).toBe(409)
    expect(r.body.error).toBe('signatories_locked')
    expect((await getEvent(l, view.id)).signatories).toEqual(before.signatories)
  })

  it('before any signature the designation can be replaced; rows of unchanged people keep their id', async () => {
    const { view } = await handoffEvent()
    const out = signatoryOf(view, 'outgoing')
    const newIncoming = uid()
    const r = await l.call('PUT', `/events/${view.id}/signatories`, {
      signatories: [
        { partyKind: 'outgoing', userId: out.userId, displayName: 'Alice Umbenannt' },
        { partyKind: 'incoming', userId: newIncoming, displayName: 'Neuer Nachfolger' },
      ],
    })
    expect(r.status).toBe(200)
    const after = r.body.data
    expect(signatoryOf(after, 'outgoing')).toMatchObject({ id: out.id, displayName: 'Alice Umbenannt' })
    expect(after.incomingUserId).toBe(newIncoming)
    expect(after.signatories).toHaveLength(2)
  })

  it('the same person in outgoing and incoming is 422 same_person; so is one person in two roles', async () => {
    const { view } = await handoffEvent()
    const x = uid()
    const lists: { name: string; list: { partyKind: string; userId: string; displayName: string }[] }[] = [
      { name: 'outgoing+incoming', list: [{ partyKind: 'outgoing', userId: x, displayName: 'A' }, { partyKind: 'incoming', userId: x, displayName: 'A' }] },
      { name: 'outgoing+witness', list: [{ partyKind: 'outgoing', userId: x, displayName: 'A' }, { partyKind: 'witness', userId: x, displayName: 'A' }] },
      {
        name: 'incoming+countersign',
        list: [
          { partyKind: 'outgoing', userId: uid(), displayName: 'A' },
          { partyKind: 'incoming', userId: x, displayName: 'B' },
          { partyKind: 'countersign', userId: x, displayName: 'B' },
        ],
      },
    ]
    for (const { name, list } of lists) {
      const r = await l.call('PUT', `/events/${view.id}/signatories`, { signatories: list })
      expect(r.status, name).toBe(422)
      expect(r.body.error, name).toBe('same_person')
    }
    const none = await l.call('PUT', `/events/${view.id}/signatories`, { signatories: [{ partyKind: 'incoming', userId: uid(), displayName: 'B' }] })
    expect(none.status).toBe(422)
    expect(none.body.error).toBe('outgoing_required')
  })

  it('a frozen event takes neither a new designation nor a new signature', async () => {
    const { view, witness } = await handoffEvent({ witnessAndCounter: true })
    await signAs(l, view, 'outgoing')
    await signAs(l, view, 'incoming')
    await signAs(l, view, 'countersign', 'Gegenzeichnung')
    expect(witness).toBeDefined()
    const frozen = await l.call('POST', `/events/${view.id}/freeze`, {})
    expect(frozen.status).toBe(200)
    const late = await signAs(l, view, 'witness', 'Zeuge')
    expect(late.status).toBe(409)
    expect(late.body.error).toBe('frozen')
    const designate = await l.call('PUT', `/events/${view.id}/signatories`, { signatories: [{ partyKind: 'outgoing', userId: view.outgoingUserId, displayName: 'A' }] })
    expect(designate.status).toBe(409)
    expect(designate.body.error).toBe('signatories_locked')
    // a repeat click on an already stored signature is still answered with the row
    const again = await signAs(l, view, 'outgoing')
    expect(again.status).toBe(200)
  })
})

describe('the step-up time and the finish order', () => {
  it('stepUpAt is stored exactly as given and reaches the snapshot document unchanged', async () => {
    const { view } = await handoffEvent()
    const stepUp = new Date(Date.now() - 90_000).toISOString()
    const signed: any[] = []
    for (const kind of ['outgoing', 'incoming']) {
      const s = signatoryOf(view, kind)
      const r = await l.call('POST', `/events/${view.id}/signatories/${s.id}/sign`, { stepUpAt: kind === 'outgoing' ? stepUp : NOW_ISO(), capacity: `Kapazitaet ${kind}` }, s.userId)
      expect(r.status).toBe(200)
      signed.push(r.body.data)
    }
    expect(signed[0].stepUpAt).toBe(stepUp)
    const frozen = await l.call('POST', `/events/${view.id}/freeze`, {})
    expect(frozen.status).toBe(200)
    const snap = await l.call('GET', `/snapshots/${frozen.body.data.snapshotId}`)
    expect(snap.status).toBe(200)
    const out = snap.body.data.document.signatories.find((x: any) => x.partyKind === 'outgoing')
    expect(out).toMatchObject({ stepUpAt: stepUp, capacity: 'Kapazitaet outgoing', userId: view.outgoingUserId })
  })

  it('finalize before freeze is 409 not_frozen and leaves the event in HANDOFF', async () => {
    const { view } = await handoffEvent()
    await signFloor(l, view.id)
    const r = await l.call('POST', `/events/${view.id}/finalize`, { auditLogId: 1, auditRowHash: 'a'.repeat(64) })
    expect(r.status).toBe(409)
    expect(r.body.error).toBe('not_frozen')
    expect((await getEvent(l, view.id)).state).toBe('HANDOFF')
  })

  it('freeze needs the floor: 422 floor_not_met names what is missing', async () => {
    const { view } = await handoffEvent()
    await signAs(l, view, 'outgoing')
    const r = await l.call('POST', `/events/${view.id}/freeze`, {})
    expect(r.status).toBe(422)
    expect(r.body).toMatchObject({ error: 'floor_not_met', missing: ['incoming_acknowledgement_or_witness_with_no_successor_gap'] })
    expect((await getEvent(l, view.id)).frozen).toBe(false)
    expect(await l.app`SELECT 1 FROM handover_snapshot WHERE event_id = ${view.id}`).toHaveLength(0)
  })

  it('freeze outside HANDOFF is 409 wrong_state', async () => {
    const { trackId } = await seedTrack(l)
    const created = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    const r = await l.call('POST', `/events/${created.id}/freeze`, {})
    expect(r.status).toBe(409)
    expect(r.body.error).toBe('wrong_state')
  })
})

describe('calls that change one event serialise on its row', () => {
  it('a signature racing the freeze: either it is in the snapshot or it is refused, never lost', async () => {
    const { view } = await handoffEvent({ witnessAndCounter: true })
    await signAs(l, view, 'outgoing')
    await signAs(l, view, 'incoming')
    await signAs(l, view, 'countersign', 'Gegenzeichnung')
    const witness = signatoryOf(view, 'witness')
    const [freeze, sign] = await withEventLockHeld(l, view.id, 2, () =>
      Promise.all([
        l.call('POST', `/events/${view.id}/freeze`, {}),
        l.call('POST', `/events/${view.id}/signatories/${witness.id}/sign`, { stepUpAt: NOW_ISO(), capacity: 'Zeugin' }, witness.userId),
      ]),
    )
    expect(freeze.status).toBe(200)
    expect([200, 409]).toContain(sign.status)
    const snap = await l.call('GET', `/snapshots/${freeze.body.data.snapshotId}`)
    const inSnapshot = snap.body.data.document.signatories.filter((s: any) => s.signedAt !== null).length
    const stored = (await getEvent(l, view.id)).signatories.filter((s: any) => s.signedAt !== null).length
    expect(inSnapshot).toBe(stored)
    expect(stored).toBe(sign.status === 200 ? 4 : 3)
  })

  it('a gap racing the freeze: it is in the snapshot or refused, never half of each', async () => {
    const { view } = await handoffEvent()
    await signFloor(l, view.id)
    const [freeze, gap] = await withEventLockHeld(l, view.id, 2, () =>
      Promise.all([l.call('POST', `/events/${view.id}/freeze`, {}), l.call('POST', `/events/${view.id}/gaps`, { code: 'later', note: 'noch offen' })]),
    )
    expect(freeze.status).toBe(200)
    expect([201, 409]).toContain(gap.status)
    const snap = await l.call('GET', `/snapshots/${freeze.body.data.snapshotId}`)
    const stored = (await getEvent(l, view.id)).gaps.length
    expect(snap.body.data.document.gaps).toHaveLength(stored)
    expect(stored).toBe(gap.status === 201 ? 1 : 0)
  })
})
