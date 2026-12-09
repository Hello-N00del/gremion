// modules/handover/test/event-lifecycle.integration.test.ts
//
// The event lifecycle in the leaf, over HTTP against a real tenant database as the app role: creating an
// event, the completeness gate that keeps a required section from being silently empty, the state machine,
// gaps, steps and questions, and the free-text caps and the secret guard on every text the leaf accepts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createEvent,
  expectRefusal,
  getEvent,
  rowCount,
  seedTrack,
  signAs,
  startLeaf,
  toHandoff,
  transition,
  uid,
  type EventLeaf,
} from './support/event-leaf.ts'

let l: EventLeaf

beforeAll(async () => {
  l = await startLeaf()
}, 90_000)

afterAll(async () => {
  await l?.stop()
}, 60_000)

describe('no required section can be silently empty', () => {
  it('a required section with an empty body blocks PREPARING -> READY until a gap is documented', async () => {
    const { trackId, sectionIds } = await seedTrack(l, {
      sections: [
        { title: 'Kontakte', body: '   ', required: true },
        { title: 'Lehren', body: 'Belege rechtzeitig sammeln', required: true },
        { title: 'Optional', body: null, required: false },
      ],
    })
    const event = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    expect(event.state).toBe('PREPARING')
    expect(event.gate.ok).toBe(false)

    const blocked = await transition(l, event.id, 'READY')
    expect(blocked.status).toBe(422)
    expect(blocked.body).toMatchObject({ success: false, error: 'gate_open', blocking: [sectionIds[0]] })

    const gap = await l.call('POST', `/events/${event.id}/gaps`, { sectionId: sectionIds[0], code: 'not_applicable', note: 'Gibt es dieses Jahr nicht' })
    expect(gap.status).toBe(201)
    expect(gap.body.data).toMatchObject({ sectionId: sectionIds[0], code: 'not_applicable', createdBy: 'actor-admin' })

    const view = await getEvent(l, event.id)
    expect(view.gaps).toHaveLength(1)
    expect(view.gaps[0]).toMatchObject({ sectionId: sectionIds[0], code: 'not_applicable' })
    expect(view.gate.ok).toBe(true)
    expect(view.gate.items.find((i: any) => i.id === sectionIds[0])).toMatchObject({ state: 'gap', required: true })

    const passed = await transition(l, event.id, 'READY')
    expect(passed.status).toBe(200)
    expect(passed.body.data.state).toBe('READY')
  })

  it('the gate is checked again on READY -> HANDOFF: a section emptied in between blocks it', async () => {
    const { trackId, sectionIds } = await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'Frau Muster', required: true }] })
    const event = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    expect((await transition(l, event.id, 'READY')).status).toBe(200)
    await l.app`UPDATE handover_section SET body = '' WHERE id = ${sectionIds[0]!}`
    const blocked = await transition(l, event.id, 'HANDOFF')
    expect(blocked.status).toBe(422)
    expect(blocked.body.blocking).toEqual([sectionIds[0]])
    expect((await getEvent(l, event.id)).state).toBe('READY')
  })

  it('a required module step blocks the gate until it is completed, and completing it twice is harmless', async () => {
    const { trackId } = await seedTrack(l)
    const event = await createEvent(l, { trackId, outgoing: uid(), requiredSteps: [{ moduleId: 'board', stepId: 'archive_cards' }] })
    expect(event.steps).toHaveLength(1)
    expect(event.steps[0]).toMatchObject({ moduleId: 'board', stepId: 'archive_cards', required: true, completedAt: null })
    const blocked = await transition(l, event.id, 'READY')
    expect(blocked.status).toBe(422)
    expect(blocked.body.blocking).toEqual(['step:board:archive_cards'])

    const done = await l.call('POST', `/events/${event.id}/steps/board:archive_cards/complete`, {}, 'actor-1')
    expect(done.status).toBe(200)
    expect(done.body.data).toMatchObject({ moduleId: 'board', stepId: 'archive_cards', completedBy: 'actor-1' })
    const again = await l.call('POST', `/events/${event.id}/steps/board:archive_cards/complete`, {}, 'actor-2')
    expect(again.status).toBe(200)
    expect(again.body.data.completedBy).toBe('actor-1')
    expect((await transition(l, event.id, 'READY')).status).toBe(200)

    expectRefusal(await l.call('POST', `/events/${event.id}/steps/board:unknown/complete`, {}), 404, 'step_not_found')
  })

  it('a gap can cover a step; one gap per target and code, a second call updates its note', async () => {
    const { trackId } = await seedTrack(l)
    const event = await createEvent(l, { trackId, outgoing: uid(), requiredSteps: [{ moduleId: 'files', stepId: 'handover_folder' }] })
    const g1 = await l.call('POST', `/events/${event.id}/gaps`, { stepKey: 'files:handover_folder', code: 'later', note: 'erste' })
    const g2 = await l.call('POST', `/events/${event.id}/gaps`, { stepKey: 'files:handover_folder', code: 'later', note: 'zweite' })
    expect(g1.status).toBe(201)
    expect(g2.body.data.id).toBe(g1.body.data.id)
    const view = await getEvent(l, event.id)
    expect(view.gaps).toHaveLength(1)
    expect(view.gaps[0].note).toBe('zweite')
    expect(view.gate.ok).toBe(true)

    expectRefusal(await l.call('POST', `/events/${event.id}/gaps`, { stepKey: 'files:nope', code: 'later' }), 404, 'step_not_found')
    expectRefusal(await l.call('POST', `/events/${event.id}/gaps`, { sectionId: uid(), code: 'later' }), 404, 'section_not_found')
    expect((await l.call('POST', `/events/${event.id}/gaps`, { sectionId: uid(), stepKey: 'files:handover_folder', code: 'later' })).status).toBe(422)
    expect((await l.call('POST', `/events/${event.id}/gaps`, { code: 'Not A Code' })).status).toBe(422)
  })
})

describe('the signing floor in the event view', () => {
  it('a witness plus a no_successor gap meets the floor when no successor is designated', async () => {
    const { trackId } = await seedTrack(l)
    const event = await createEvent(l, { trackId, outgoing: uid(), incoming: null })
    const witness = uid()
    const set = await l.call('PUT', `/events/${event.id}/signatories`, {
      signatories: [
        { partyKind: 'outgoing', userId: event.outgoingUserId, displayName: 'Alice Example' },
        { partyKind: 'witness', userId: witness, displayName: 'Carol Example' },
      ],
    })
    expect(set.status).toBe(200)
    await toHandoff(l, event.id)
    let view = await getEvent(l, event.id)
    await signAs(l, view, 'outgoing')
    await signAs(l, view, 'witness', 'Zeugin')
    view = await getEvent(l, event.id)
    expect(view.floor).toEqual({ ok: false, missing: ['incoming_acknowledgement_or_witness_with_no_successor_gap'] })

    const gap = await l.call('POST', `/events/${event.id}/gaps`, { code: 'no_successor', note: 'Das Amt bleibt vorerst unbesetzt' })
    expect(gap.status).toBe(201)
    view = await getEvent(l, event.id)
    expect(view.floor).toEqual({ ok: true, missing: [] })
    expect(view.incomingUserId).toBeNull()
  })

  it('a designated but unsigned incoming party is not bypassed by a witness and a no_successor gap', async () => {
    const { trackId } = await seedTrack(l)
    const event = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    const set = await l.call('PUT', `/events/${event.id}/signatories`, {
      signatories: [
        { partyKind: 'outgoing', userId: event.outgoingUserId, displayName: 'Alice Example' },
        { partyKind: 'incoming', userId: event.incomingUserId, displayName: 'Bob Example' },
        { partyKind: 'witness', userId: uid(), displayName: 'Carol Example' },
      ],
    })
    expect(set.status).toBe(200)
    await toHandoff(l, event.id)
    await l.call('POST', `/events/${event.id}/gaps`, { code: 'no_successor' })
    let view = await getEvent(l, event.id)
    await signAs(l, view, 'outgoing')
    await signAs(l, view, 'witness', 'Zeuge')
    view = await getEvent(l, event.id)
    expect(view.floor.ok).toBe(false)
    expect(view.floor.missing).toEqual(['incoming_acknowledgement_or_witness_with_no_successor_gap'])
  })

  it('a track that requires a countersignature needs it in the floor and in the designation', async () => {
    const { trackId } = await seedTrack(l, { countersign: true })
    const event = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    const noCounter = await l.call('PUT', `/events/${event.id}/signatories`, {
      signatories: [
        { partyKind: 'outgoing', userId: event.outgoingUserId, displayName: 'Alice Example' },
        { partyKind: 'incoming', userId: event.incomingUserId, displayName: 'Bob Example' },
      ],
    })
    expect(noCounter.status).toBe(422)
    expect(noCounter.body.error).toBe('countersign_required')

    const counter = uid()
    const ok = await l.call('PUT', `/events/${event.id}/signatories`, {
      signatories: [
        { partyKind: 'outgoing', userId: event.outgoingUserId, displayName: 'Alice Example' },
        { partyKind: 'incoming', userId: event.incomingUserId, displayName: 'Bob Example' },
        { partyKind: 'countersign', userId: counter, displayName: 'Dora Example' },
      ],
    })
    expect(ok.status).toBe(200)
    await toHandoff(l, event.id)
    let view = await getEvent(l, event.id)
    await signAs(l, view, 'outgoing')
    await signAs(l, view, 'incoming')
    view = await getEvent(l, event.id)
    expect(view.floor).toEqual({ ok: false, missing: ['countersignature'] })
    await signAs(l, view, 'countersign', 'Gegenzeichnung Vorsitz')
    expect((await getEvent(l, event.id)).floor.ok).toBe(true)

    const two = await l.call('PUT', `/events/${event.id}/signatories`, {
      signatories: [
        { partyKind: 'outgoing', userId: event.outgoingUserId, displayName: 'Alice Example' },
        { partyKind: 'countersign', userId: uid(), displayName: 'E' },
        { partyKind: 'countersign', userId: uid(), displayName: 'F' },
      ],
    })
    expect(two.status).toBe(422)
  })
})

describe('the state machine', () => {
  it('moves one step forward at a time, never to SIGNED, never back', async () => {
    const { trackId } = await seedTrack(l)
    const event = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    for (const to of ['HANDOFF', 'SIGNED', 'PREPARING']) {
      const r = await transition(l, event.id, to)
      expect(r.status, to).toBe(409)
      expect(r.body.error, to).toBe(to === 'SIGNED' ? 'finalize_required' : 'invalid_transition')
    }
    expect((await transition(l, event.id, 'READY')).status).toBe(200)
    expect((await transition(l, event.id, 'READY')).status).toBe(409)
    expect((await transition(l, event.id, 'PREPARING')).status).toBe(409)
    expect((await transition(l, event.id, 'HANDOFF')).status).toBe(200)
    expect((await transition(l, event.id, 'SIGNED')).status).toBe(409)
    expect((await l.call('POST', `/events/${event.id}/transition`, { to: 'DONE' })).status).toBe(400)
  })
})

describe('creating and reading events', () => {
  it('creates the event with its outgoing and incoming signatories and refuses the same person in both', async () => {
    const { trackId } = await seedTrack(l)
    const out = uid()
    const inc = uid()
    const event = await createEvent(l, { trackId, outgoing: out, incoming: inc, termEnd: '2027-03-31' })
    expect(event).toMatchObject({ trackId, state: 'PREPARING', outgoingUserId: out, incomingUserId: inc, termEnd: '2027-03-31', frozen: false, snapshotPending: false, snapshotId: null })
    expect(event.signatories.map((s: any) => [s.partyKind, s.userId, s.displayName, s.signedAt])).toEqual(
      [
        ['outgoing', out, 'Alice Example', null],
        ['incoming', inc, 'Bob Example', null],
      ],
    )

    const same = uid()
    const before = await rowCount(l, 'handover_event')
    const r = await l.call('POST', '/events', { trackId, outgoingUserId: same, outgoingName: 'A', incomingUserId: same, incomingName: 'A', termEnd: null, requiredSteps: [] })
    expect(r.status).toBe(422)
    expect(r.body.error).toBe('same_person')
    expect(await rowCount(l, 'handover_event')).toBe(before)
  })

  it('one open event per person and track: 409; an unknown or malformed track is 404', async () => {
    const { trackId } = await seedTrack(l)
    const out = uid()
    await createEvent(l, { trackId, outgoing: out })
    const dup = await l.call('POST', '/events', { trackId, outgoingUserId: out, outgoingName: 'A', incomingUserId: null, incomingName: '', termEnd: null, requiredSteps: [] })
    expect(dup.status).toBe(409)
    expect(dup.body.error).toBe('event_open')
    for (const id of [uid(), 'not-a-uuid']) {
      const r = await l.call('POST', '/events', { trackId: id, outgoingUserId: uid(), outgoingName: 'A', incomingUserId: null, incomingName: '', termEnd: null, requiredSteps: [] })
      expectRefusal(r, 404, 'track_not_found')
    }
    const archived = await seedTrack(l)
    await l.app`UPDATE handover_track SET archived_at = now() WHERE id = ${archived.trackId}`
    const r = await l.call('POST', '/events', { trackId: archived.trackId, outgoingUserId: uid(), outgoingName: 'A', incomingUserId: null, incomingName: '', termEnd: null, requiredSteps: [] })
    expect(r.status).toBe(409)
    expect(r.body.error).toBe('track_archived')
  })

  it('refuses a term end that is not a calendar day, and an unknown or malformed event id answers 404', async () => {
    const { trackId } = await seedTrack(l)
    const r = await l.call('POST', '/events', { trackId, outgoingUserId: uid(), outgoingName: 'A', incomingUserId: null, incomingName: '', termEnd: '2027-02-30', requiredSteps: [] })
    expect(r.status).toBe(422)
    expect(r.body.error).toBe('invalid_term_end')
    // year 0000 is a real day for JavaScript and no date at all for Postgres: a refusal, never an internal error
    const zero = await l.call('POST', '/events', { trackId, outgoingUserId: uid(), outgoingName: 'A', incomingUserId: null, incomingName: '', termEnd: '0000-01-01', requiredSteps: [] })
    expectRefusal(zero, 422, 'invalid_term_end')
    expectRefusal(await l.call('GET', `/events/${uid()}`), 404, 'event_not_found')
    expectRefusal(await l.call('GET', '/events/not-a-uuid'), 404, 'event_not_found')
    expectRefusal(await l.call('POST', '/events/not-a-uuid/transition', { to: 'READY' }), 404, 'event_not_found')
  })

  it('lists events by track, state, term window and person', async () => {
    const { trackId } = await seedTrack(l)
    const a = await createEvent(l, { trackId, outgoing: uid(), termEnd: '2027-03-31' })
    const b = await createEvent(l, { trackId, outgoing: uid(), incoming: uid(), termEnd: '2028-03-31' })
    await transition(l, b.id, 'READY')
    const all = await l.call('GET', `/events?trackId=${trackId}`)
    expect(all.status).toBe(200)
    expect(all.body.data.map((e: any) => e.id).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))).toEqual([a.id, b.id].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)))
    const ready = await l.call('GET', `/events?trackId=${trackId}&state=READY`)
    expect(ready.body.data.map((e: any) => e.id)).toEqual([b.id])
    const window = await l.call('GET', `/events?trackId=${trackId}&termFrom=2028-01-01&termTo=2028-12-31`)
    expect(window.body.data.map((e: any) => e.id)).toEqual([b.id])
    const person = await l.call('GET', `/events?userId=${b.incomingUserId}`)
    expect(person.body.data.map((e: any) => e.id)).toEqual([b.id])
    expect((await l.call('GET', '/events?state=DONE')).status).toBe(400)
    expect((await l.call('GET', '/events?trackId=nope')).status).toBe(400)
    for (const q of ['termFrom=2027-02-30', 'termTo=2027-13-01', 'termFrom=tomorrow', 'termFrom=0000-01-01', 'termTo=0000-12-31']) {
      expectRefusal(await l.call('GET', `/events?${q}`), 400, 'invalid_query')
    }
  })

  it('a mutating call without an actor is refused', async () => {
    const { trackId } = await seedTrack(l)
    const r = await l.call('POST', '/events', { trackId, outgoingUserId: uid(), outgoingName: 'A', incomingUserId: null, incomingName: '', termEnd: null, requiredSteps: [] }, null)
    expect(r.status).toBe(400)
    expect(r.body.error).toBe('actor_required')
  })
})

describe('a gap that is sent again', () => {
  it('keeps its note when none is sent, and a changed note names the person who changed it', async () => {
    const { trackId } = await seedTrack(l)
    const event = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    const gap = (body: object, actor: string) => l.call('POST', `/events/${event.id}/gaps`, { code: 'later', ...body }, actor)
    expect((await gap({ note: 'folgt im Mai' }, 'actor-a')).status).toBe(201)
    expect((await gap({}, 'actor-b')).body.data).toMatchObject({ note: 'folgt im Mai', createdBy: 'actor-a' })
    expect((await gap({ note: 'folgt im Mai' }, 'actor-b')).body.data).toMatchObject({ note: 'folgt im Mai', createdBy: 'actor-a' })
    expect((await gap({ note: 'folgt im Juni' }, 'actor-b')).body.data).toMatchObject({ note: 'folgt im Juni', createdBy: 'actor-b' })
  })

  it('no_successor is a statement about the event: it is refused on a section or a step', async () => {
    const { trackId, sectionIds } = await seedTrack(l, { sections: [{ title: 'Kontakte', body: null, required: false }] })
    const event = await createEvent(l, { trackId, outgoing: uid(), requiredSteps: [{ moduleId: 'board', stepId: 'cards' }] })
    for (const target of [{ sectionId: sectionIds[0] }, { stepKey: 'board:cards' }]) {
      expectRefusal(await l.call('POST', `/events/${event.id}/gaps`, { code: 'no_successor', ...target }), 422, 'invalid_gap_code')
    }
    expect((await getEvent(l, event.id)).gaps).toEqual([])
  })
})

describe('questions of the successor and answers of the outgoing person', () => {
  it('stores a question and its answer, lets a later answer replace it with its author, and knows no other question', async () => {
    const { trackId } = await seedTrack(l)
    const event = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    const q = await l.call('POST', `/events/${event.id}/questions`, { question: 'Wo liegt der Schluessel zum Archiv?' }, 'actor-succ')
    expect(q.status).toBe(201)
    expect(q.body.data).toMatchObject({ askedBy: 'actor-succ', answer: null })
    const a = await l.call('POST', `/questions/${q.body.data.id}/answer`, { answer: 'Beim Hausmeister, Raum 12' }, 'actor-out')
    expect(a.status).toBe(200)
    expect(a.body.data).toMatchObject({ answeredBy: 'actor-out', answer: 'Beim Hausmeister, Raum 12' })
    const view = await getEvent(l, event.id)
    expect(view.questions).toHaveLength(1)
    expect(view.questions[0].answer).toBe('Beim Hausmeister, Raum 12')
    const again = await l.call('POST', `/questions/${q.body.data.id}/answer`, { answer: 'Beim Hausmeister, Raum 14' }, 'actor-admin')
    expect(again.body.data).toMatchObject({ answeredBy: 'actor-admin', answer: 'Beim Hausmeister, Raum 14' })
    expectRefusal(await l.call('POST', `/questions/${uid()}/answer`, { answer: 'x' }), 404, 'question_not_found')
    expectRefusal(await l.call('POST', '/questions/not-a-uuid/answer', { answer: 'x' }), 404, 'question_not_found')
  })
})

describe('free text: the length cap runs before the secret guard, and a secret-looking text is refused', () => {
  it('gap note, question, answer and capacity: 422 looks_like_secret, nothing stored', async () => {
    const { trackId } = await seedTrack(l)
    const event = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    const secret = 'Passwort: hunter2hunter2'
    const gaps = await rowCount(l, 'handover_event_gap')
    const questions = await rowCount(l, 'handover_event_question')

    const g = await l.call('POST', `/events/${event.id}/gaps`, { code: 'later', note: secret })
    expect(g.status).toBe(422)
    expect(g.body.error).toBe('looks_like_secret')
    const q = await l.call('POST', `/events/${event.id}/questions`, { question: secret })
    expect(q.status).toBe(422)
    expect(q.body.error).toBe('looks_like_secret')
    expect(await rowCount(l, 'handover_event_gap')).toBe(gaps)
    expect(await rowCount(l, 'handover_event_question')).toBe(questions)

    const ok = await l.call('POST', `/events/${event.id}/questions`, { question: 'Wer hat den Tresorschluessel?' })
    const a = await l.call('POST', `/questions/${ok.body.data.id}/answer`, { answer: secret })
    expect(a.status).toBe(422)
    expect(a.body.error).toBe('looks_like_secret')
    expect((await getEvent(l, event.id)).questions[0].answer).toBeNull()

    // a pointer is a location, not a secret
    const pointer = await l.call('POST', `/questions/${ok.body.data.id}/answer`, { answer: 'Passwort: siehe Tresor' })
    expect(pointer.status).toBe(200)
  })

  it('names go through the secret guard too: they are sealed into the snapshot', async () => {
    const { trackId } = await seedTrack(l)
    const bad = { trackId, outgoingUserId: uid(), outgoingName: 'Passwort: hunter2hunter2', incomingUserId: null, incomingName: '', termEnd: null, requiredSteps: [] }
    expectRefusal(await l.call('POST', '/events', bad), 422, 'looks_like_secret')
    const event = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    const r = await l.call('PUT', `/events/${event.id}/signatories`, {
      signatories: [{ partyKind: 'outgoing', userId: event.outgoingUserId, displayName: 'Passwort: hunter2hunter2' }],
    })
    expectRefusal(r, 422, 'looks_like_secret')
    expect((await getEvent(l, event.id)).signatories[0].displayName).toBe('Alice Example')
  })

  it('a text over its cap that also looks like a secret answers the length error: the cap runs first', async () => {
    const { trackId } = await seedTrack(l)
    const event = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    const long = `Passwort: hunter2hunter2 ${'x '.repeat(3000)}`
    for (const [path, body] of [
      [`/events/${event.id}/gaps`, { code: 'later', note: long }],
      [`/events/${event.id}/questions`, { question: long }],
    ] as const) {
      const r = await l.call('POST', path, body)
      expect(r.status, path).toBe(422)
      expect(r.body.error, path).toBe('text_too_long')
    }
    const asked = await l.call('POST', `/events/${event.id}/questions`, { question: 'Kurze Frage?' })
    const longAnswer = await l.call('POST', `/questions/${asked.body.data.id}/answer`, { answer: long })
    expect(longAnswer.status).toBe(422)
    expect(longAnswer.body.error).toBe('text_too_long')
    const signer = await getEvent(l, event.id)
    const s = signer.signatories[0]
    const cap = await l.call('POST', `/events/${event.id}/signatories/${s.id}/sign`, { stepUpAt: new Date().toISOString(), capacity: long }, s.userId)
    expect(cap.status).toBe(422)
    expect(cap.body.error).toBe('text_too_long')
    const names = await l.call('PUT', `/events/${event.id}/signatories`, {
      signatories: [{ partyKind: 'outgoing', userId: event.outgoingUserId, displayName: 'n'.repeat(500) }],
    })
    expect(names.status).toBe(422)
    expect(names.body.error).toBe('text_too_long')
  })
})
