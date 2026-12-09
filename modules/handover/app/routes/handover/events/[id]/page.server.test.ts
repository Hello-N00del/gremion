// @vitest-environment node
// The event page load and its actions over the REAL services (roles, events-service, signing) with a fake leaf client:
// an event the person cannot see is 404 (the same as an id that does not exist, never 403, never data), a signatory sees
// their own event and no sibling, only a signatory whose turn it is gets to sign, a stale step-up sends the person to the
// step-up and back to this same page.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventsServiceError } from '$lib/server/handover/backend/events-client'
import { HandoverServiceError } from '$lib/server/handover/backend/http'
import { EVENT, OTHER_UNIT, SIBLING, TRACK, UNIT, eventView, sectionView, signatory, trackView } from '$lib/server/handover/screen.testkit'

vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => Object.assign(async () => [], {}) }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))

const h = vi.hoisted(() => ({
  events: {
    get: vi.fn(),
    sign: vi.fn(),
    transition: vi.fn(),
    addGap: vi.fn(),
    completeStep: vi.fn(),
    addQuestion: vi.fn(),
    answerQuestion: vi.fn(),
    freeze: vi.fn(),
    finalize: vi.fn(),
    putContributions: vi.fn(),
  },
  tracks: { get: vi.fn(), list: vi.fn(), listSections: vi.fn() },
  scope: { admin: false, unitIds: [] as string[] },
  names: new Map<string, string>(),
}))

vi.mock('$lib/server/handover/backend/events-client', async (orig) => ({ ...(await orig<typeof import('$lib/server/handover/backend/events-client')>()), eventsClient: h.events }))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.tracks }))
vi.mock('$lib/server/handover/access', () => {
  const access = { visibleUnitIds: async () => h.scope }
  return { handoverAccess: access, visibleUnitIds: access.visibleUnitIds, HANDOVER_ADMIN_ROLE: 'it-admin' }
})
vi.mock('$lib/server/handover/kernel-reads', () => ({
  displayNamesOf: async (ids: string[]) => new Map(ids.map((id) => [id, h.names.get(id) ?? id])),
  kernelReads: {},
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [], listOrgUnits: async () => [], listOrgUnitMembers: async () => [] }))

import { actions, load } from './+page.server'

type Data = Awaited<ReturnType<typeof import('$lib/server/handover/event-screens').loadEventScreen>>
const run = (user: unknown, id = EVENT) => (load as unknown as (e: unknown) => Promise<Data>)({ locals: { auth: async () => (user ? { user } : null) }, params: { id } })

const alice = { id: 'alice', roles: ['member'], loa: 1, authTime: 0 }
const bob = { id: 'bob', roles: ['member'], loa: 1, authTime: 0 }
const carla = { id: 'carla', roles: ['member'], loa: 1, authTime: 0 }
const admin = { id: 'root', roles: ['member', 'it-admin'], loa: 1, authTime: 0 }

beforeEach(() => {
  for (const fn of [...Object.values(h.events), ...Object.values(h.tracks)]) fn.mockReset()
  h.scope = { admin: false, unitIds: [] }
  h.names = new Map([['alice', 'Alice Example'], ['bob', 'Bob Example']])
  h.events.get.mockImplementation(async (_actor: string, id: string) => {
    if (id === EVENT) return eventView()
    throw new HandoverServiceError(404, 'event_not_found')
  })
  h.tracks.get.mockResolvedValue(trackView())
  h.tracks.list.mockResolvedValue([trackView()])
  h.tracks.listSections.mockResolvedValue([sectionView()])
})

describe('event page load: who sees the event', () => {
  it.each([[null], [{ id: 'g', roles: ['guest'] }]])('%j is refused with 403 and nothing is read', async (user) => {
    await expect(run(user)).rejects.toMatchObject({ status: 403 })
    expect(h.events.get).not.toHaveBeenCalled()
  })

  it('a person who is no party, no member of the track units and no admin gets 404, the same as for an unknown id', async () => {
    h.scope = { admin: false, unitIds: [OTHER_UNIT] }
    await expect(run(carla)).rejects.toMatchObject({ status: 404 })
    await expect(run(carla, '0192f0c4-0000-7000-8000-0000000000ff')).rejects.toMatchObject({ status: 404 })
  })

  it('an id that is no guid is 404 and never reaches the leaf', async () => {
    for (const id of ['a/b', '..', 'x', '']) await expect(run(alice, id), id).rejects.toMatchObject({ status: 404 })
    expect(h.events.get).not.toHaveBeenCalled()
  })

  it('a signatory sees their own event and no sibling event of the same track', async () => {
    h.events.get.mockImplementation(async (_a: string, id: string) => {
      if (id === EVENT) return eventView({ signatories: [signatory({ id: 'c1', partyKind: 'witness', userId: 'carla', displayName: 'Carla' })] })
      if (id === SIBLING) return eventView({ id: SIBLING, outgoingUserId: 'dora', incomingUserId: null, signatories: [signatory({ id: 'c9', userId: 'dora' })] })
      throw new HandoverServiceError(404, 'event_not_found')
    })
    h.scope = { admin: false, unitIds: [] }
    expect((await run(carla)).event.id).toBe(EVENT)
    await expect(run(carla, SIBLING)).rejects.toMatchObject({ status: 404 })
  })

  it('a member of a unit the track is bound to sees the event, read-only', async () => {
    h.scope = { admin: false, unitIds: [UNIT] }
    const d = await run(carla)
    expect(d.canEdit).toBe(false)
    expect(d.canSign).toBe(false)
    expect(d.mySignatoryId).toBeNull()
  })

  it('a leaf that is down is a 503 page, not a 500', async () => {
    h.events.get.mockRejectedValue(new TypeError('fetch failed'))
    await expect(run(alice)).rejects.toMatchObject({ status: 503 })
  })
})

describe('event page load: what the person may do', () => {
  it('the outgoing person edits and, while it is the handoff, signs for themself', async () => {
    const d = await run(alice)
    expect(d.canEdit).toBe(true)
    expect(d.canSign).toBe(true)
    expect(d.mySignatoryId).toBe('0192f0c4-0000-7000-8000-0000000000c1')
    expect(d.canAnswer).toBe(true)
    expect(d.canAsk).toBe(false)
  })

  it('the incoming person asks and signs, and does not edit', async () => {
    const d = await run(bob)
    expect(d.canAsk).toBe(true)
    expect(d.canEdit).toBe(false)
    expect(d.mySignatoryId).toBe('0192f0c4-0000-7000-8000-0000000000c2')
  })

  it('an admin edits but is no signatory: no sign button', async () => {
    h.scope = { admin: true, unitIds: [] }
    const d = await run(admin)
    expect(d.admin).toBe(true)
    expect(d.canEdit).toBe(true)
    expect(d.canSign).toBe(false)
    expect(d.mySignatoryId).toBeNull()
  })

  it('a signatory who has signed has nothing left to sign', async () => {
    h.events.get.mockResolvedValue(eventView({ signatories: [signatory({ signedAt: '2027-03-31T10:00:00.000Z', capacity: 'Referentin' })] }))
    expect((await run(alice)).canSign).toBe(false)
  })

  it('before the handoff nobody signs yet', async () => {
    h.events.get.mockResolvedValue(eventView({ state: 'READY' }))
    expect((await run(alice)).canSign).toBe(false)
  })

  it('a frozen event is not edited any more, a SIGNED one neither', async () => {
    h.events.get.mockResolvedValue(eventView({ frozen: true, snapshotPending: true }))
    const d = await run(alice)
    expect(d.canEdit).toBe(false)
    expect(d.event.snapshotPending).toBe(true)
    h.events.get.mockResolvedValue(eventView({ state: 'SIGNED', frozen: true, snapshotId: '0192f0c4-0000-7000-8000-0000000000f1', signedAt: '2027-03-31T10:00:00.000Z' }))
    const s = await run(alice)
    expect(s.canEdit).toBe(false)
    expect(s.canSign).toBe(false)
    expect(s.canAsk).toBe(false)
    expect(s.canAnswer).toBe(false)
    expect(s.nextState).toBeNull()
  })

  it('names the state the next step leads to', async () => {
    h.events.get.mockResolvedValue(eventView({ state: 'PREPARING' }))
    expect((await run(alice)).nextState).toBe('READY')
    h.events.get.mockResolvedValue(eventView({ state: 'READY' }))
    expect((await run(alice)).nextState).toBe('HANDOFF')
    h.events.get.mockResolvedValue(eventView({ state: 'HANDOFF' }))
    expect((await run(alice)).nextState).toBeNull()
  })

  it('an erased signatory who still had to sign is reported as vacant, also after another signature exists', async () => {
    h.events.get.mockResolvedValue(
      eventView({
        signatories: [
          signatory({ signedAt: '2027-03-31T10:00:00.000Z', capacity: 'Referentin' }),
          signatory({ id: '0192f0c4-0000-7000-8000-0000000000c2', partyKind: 'incoming', userId: 'erased-0123456789abcdef', displayName: '[erased]' }),
        ],
      }),
    )
    h.scope = { admin: true, unitIds: [] }
    expect((await run(admin)).vacant).toBe(true)
    h.events.get.mockResolvedValue(eventView({ signatories: [signatory(), signatory({ id: 'c2', partyKind: 'incoming', userId: 'bob' })] }))
    expect((await run(admin)).vacant).toBe(false)
  })
})

describe('event page load: the texts of the gate', () => {
  it('names a section item by its title, a step item by its key and keeps person names', async () => {
    h.events.get.mockResolvedValue(
      eventView({
        gate: {
          ok: false,
          items: [
            { id: '0192f0c4-0000-7000-8000-0000000000b1', kind: 'section', state: 'open', required: true },
            { id: 'step:board:cards_checked', kind: 'step', state: 'open', required: true },
          ],
        },
        steps: [{ moduleId: 'board', stepId: 'cards_checked', key: 'board:cards_checked', required: true, completedAt: null, completedBy: null }],
      }),
    )
    const d = await run(alice)
    expect(d.labels['0192f0c4-0000-7000-8000-0000000000b1']).toBe('Ansprechpersonen')
    expect(d.labels['step:board:cards_checked']).toMatch(/\S/)
    expect(d.people.alice).toBe('Alice Example')
    expect(d.track).toEqual({ id: TRACK, name: 'Finanzreferat' })
  })
})

const form = (fields: Record<string, string>) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(fields)) f.set(k, v)
  return f
}
const act = (name: keyof typeof actions, user: unknown, fields: Record<string, string> = {}) =>
  (actions[name] as unknown as (e: unknown) => Promise<unknown>)({
    locals: { auth: async () => (user ? { user } : null) },
    params: { id: EVENT },
    request: { formData: async () => form(fields) },
  })

describe('event page actions', () => {
  it('sign: a stale step-up redirects to the step-up and back to this event page, with no capacity in the address', async () => {
    const outcome = await act('sign', alice, { signatoryId: '0192f0c4-0000-7000-8000-0000000000c1', capacity: 'Finanzreferentin' }).catch((e: unknown) => e)
    expect(outcome).toMatchObject({ status: 303 })
    const location = (outcome as { location: string }).location
    expect(location).toBe(`/auth/step-up?returnTo=${encodeURIComponent(`/handover/events/${EVENT}`)}`)
    expect(location).not.toContain('Finanzreferentin')
    expect(h.events.sign).not.toHaveBeenCalled()
  })

  it('sign: with a fresh step-up the signature is recorded with the capacity and the time of the authentication', async () => {
    const now = Math.floor(Date.now() / 1000)
    h.events.sign.mockResolvedValue({})
    h.events.get.mockResolvedValue(eventView())
    await act('sign', { ...alice, loa: 2, authTime: now }, { signatoryId: '0192f0c4-0000-7000-8000-0000000000c1', capacity: 'Finanzreferentin' })
    expect(h.events.sign).toHaveBeenCalledWith('alice', EVENT, '0192f0c4-0000-7000-8000-0000000000c1', { stepUpAt: new Date(now * 1000).toISOString(), capacity: 'Finanzreferentin' })
  })

  it("sign: somebody else's signatory row is refused, never signed", async () => {
    const outcome = await act('sign', { ...carla, loa: 2, authTime: Math.floor(Date.now() / 1000) }, { signatoryId: '0192f0c4-0000-7000-8000-0000000000c1', capacity: 'x' })
    expect(outcome).toMatchObject({ status: 404 })
    expect(h.events.sign).not.toHaveBeenCalled()
  })

  it('transition: asks the service for the state in the form and answers a refusal with its status and code', async () => {
    h.events.transition.mockRejectedValue(new HandoverServiceError(422, 'gate_open', { blocking: ['x'] }))
    const outcome = await act('transition', alice, { to: 'READY' })
    expect(h.events.transition).toHaveBeenCalledWith('alice', EVENT, 'READY')
    expect(outcome).toMatchObject({ status: 422, data: { error: 'gate_open' } })
  })

  it('addGap: a section target and a reason are sent as such, a blank note as none', async () => {
    h.events.addGap.mockResolvedValue({})
    await act('addGap', alice, { sectionId: '0192f0c4-0000-7000-8000-0000000000b1', code: 'not_applicable', note: '' })
    expect(h.events.addGap).toHaveBeenCalledWith('alice', EVENT, { sectionId: '0192f0c4-0000-7000-8000-0000000000b1', code: 'not_applicable' })
  })

  it('addGap: the no-successor note has no target at all', async () => {
    h.events.addGap.mockResolvedValue({})
    await act('addGap', alice, { code: 'no_successor' })
    expect(h.events.addGap).toHaveBeenCalledWith('alice', EVENT, { code: 'no_successor' })
  })

  it('addGap: a step target is the step key', async () => {
    h.events.addGap.mockResolvedValue({})
    await act('addGap', alice, { stepKey: 'board:cards_checked', code: 'not_known' })
    expect(h.events.addGap).toHaveBeenCalledWith('alice', EVENT, { stepKey: 'board:cards_checked', code: 'not_known' })
  })

  it('completeStep, ask and answer pass what the form says', async () => {
    h.events.get.mockResolvedValue(eventView({ steps: [{ moduleId: 'board', stepId: 's', key: 'board:s', required: true, completedAt: null, completedBy: null }], questions: [{ id: '0192f0c4-0000-7000-8000-0000000000d1', askedBy: 'bob', question: 'Wo?', answeredBy: null, answer: null, createdAt: '2027-03-01T10:00:00.000Z', answeredAt: null }] }))
    h.events.completeStep.mockResolvedValue({})
    h.events.addQuestion.mockResolvedValue({})
    h.events.answerQuestion.mockResolvedValue({})
    await act('completeStep', alice, { stepKey: 'board:s' })
    expect(h.events.completeStep).toHaveBeenCalledWith('alice', EVENT, 'board:s')
    await act('ask', bob, { question: 'Wo liegt der Schlüssel?' })
    expect(h.events.addQuestion).toHaveBeenCalledWith('bob', EVENT, 'Wo liegt der Schlüssel?')
    await act('answer', alice, { questionId: '0192f0c4-0000-7000-8000-0000000000d1', answer: 'Im Büro.' })
    expect(h.events.answerQuestion).toHaveBeenCalledWith('alice', '0192f0c4-0000-7000-8000-0000000000d1', 'Im Büro.')
  })

  it('ask by somebody who is not the incoming person is refused with 403', async () => {
    expect(await act('ask', alice, { question: 'Hallo?' })).toMatchObject({ status: 403, data: { error: 'forbidden' } })
    expect(h.events.addQuestion).not.toHaveBeenCalled()
  })

  it('finish repeats the finish (freeze, audit entry, finalize) for the event', async () => {
    h.events.freeze.mockResolvedValue({ snapshotId: '0192f0c4-0000-7000-8000-0000000000f1', contentHash: 'h' })
    h.events.finalize.mockResolvedValue(eventView({ state: 'SIGNED' }))
    const { appendAuditOnce } = await import('$lib/server/audit-db')
    vi.mocked(appendAuditOnce).mockResolvedValue({ id: '1', rowHash: 'r' } as never)
    await act('finish', alice)
    expect(h.events.freeze).toHaveBeenCalledWith('alice', EVENT)
  })

  it('a refusal of the service that is the event routes own (EventsServiceError) is answered with its status and code', async () => {
    h.events.get.mockRejectedValue(new EventsServiceError(422, 'invalid_input', { field: 'x' }))
    expect(await act('refresh', alice)).toMatchObject({ status: 422, data: { error: 'invalid_input' } })
  })

  it('an action by a person who is not signed in is 403', async () => {
    await expect(act('transition', null, { to: 'READY' })).rejects.toMatchObject({ status: 403 })
  })
})
