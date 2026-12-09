// @vitest-environment node
// The start screen: only an admin starts a handover. It lists the turnover proposals and the tracks, and creates the event
// from a proposal or by hand (the successor is optional). Names the form does not send are read from the identity provider.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'
import { EVENT, TRACK, UNIT, eventView, trackView } from '$lib/server/handover/screen.testkit'

vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => Object.assign(async () => [], {}) }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))

const h = vi.hoisted(() => ({
  events: { create: vi.fn(), list: vi.fn() },
  tracks: { get: vi.fn(), list: vi.fn() },
  scope: { admin: true, unitIds: [] as string[] },
  propose: vi.fn(),
}))

vi.mock('$lib/server/handover/backend/events-client', async (orig) => ({ ...(await orig<typeof import('$lib/server/handover/backend/events-client')>()), eventsClient: h.events }))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.tracks }))
vi.mock('$lib/server/handover/proposal', () => ({ proposeTurnovers: h.propose }))
vi.mock('$lib/server/handover/access', () => {
  const access = { visibleUnitIds: async () => h.scope }
  return { handoverAccess: access, visibleUnitIds: access.visibleUnitIds, HANDOVER_ADMIN_ROLE: 'it-admin' }
})
vi.mock('$lib/server/handover/kernel-reads', () => ({
  displayNamesOf: async (ids: string[]) => new Map(ids.map((id) => [id, id === 'alice' ? 'Alice Example' : id === 'bob' ? 'Bob Example' : id])),
  knownPeople: async () => [
    { userId: 'alice', unitIds: [UNIT] },
    { userId: 'bob', unitIds: [UNIT] },
  ],
  kernelReads: {},
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [], listOrgUnits: async () => [], listOrgUnitMembers: async () => [] }))

import { actions, load } from './+page.server'

type Data = Awaited<ReturnType<typeof import('$lib/server/handover/event-screens').loadStartScreen>>
const locals = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const run = (user: unknown) => (load as unknown as (e: unknown) => Promise<Data>)({ locals: locals(user) })

const root = { id: 'root', roles: ['member', 'it-admin'], loa: 1, authTime: 0 }
const alice = { id: 'alice', roles: ['member'], loa: 1, authTime: 0 }

const proposal = (over: Record<string, unknown> = {}) => ({
  trackId: TRACK,
  roleId: null,
  unitId: UNIT,
  outgoing: { userId: 'alice', displayName: 'Alice Example' },
  incoming: { userId: 'bob', displayName: 'Bob Example' },
  termEnd: '2027-03-31',
  ...over,
})

beforeEach(() => {
  for (const fn of [...Object.values(h.events), ...Object.values(h.tracks), h.propose]) fn.mockReset()
  h.scope = { admin: true, unitIds: [] }
  h.propose.mockResolvedValue([proposal()])
  h.tracks.get.mockResolvedValue(trackView())
  h.tracks.list.mockResolvedValue([trackView(), trackView({ id: '0192f0c4-0000-7000-8000-0000000000a2', name: 'Altbestand', archivedAt: '2026-01-01T00:00:00.000Z' })])
})

describe('start screen load', () => {
  it('is 403 for everybody who is no admin, and nothing is read', async () => {
    h.scope = { admin: false, unitIds: [] }
    h.propose.mockImplementation(async () => {
      throw new Error('proposals are an admin view')
    })
    await expect(run(alice)).rejects.toMatchObject({ status: 403 })
    expect(h.tracks.list).not.toHaveBeenCalled()
    await expect(run(null)).rejects.toMatchObject({ status: 403 })
  })

  it('lists the proposals with the track name, the tracks to start on (not the archived ones) and the people to pick from', async () => {
    const d = await run(root)
    expect(d.proposals).toEqual([{ trackId: TRACK, trackName: 'Finanzreferat', outgoing: { userId: 'alice', name: 'Alice Example' }, incoming: { userId: 'bob', name: 'Bob Example' }, termEnd: '2027-03-31' }])
    expect(d.tracks).toEqual([{ id: TRACK, name: 'Finanzreferat', unitIds: [UNIT] }])
    expect(d.people.map((p) => p.userId)).toEqual(['alice', 'bob'])
  })

  it('a proposal for a track that is archived or gone is not offered', async () => {
    h.propose.mockResolvedValue([proposal({ trackId: '0192f0c4-0000-7000-8000-0000000000a2' })])
    expect((await run(root)).proposals).toEqual([])
  })

  it('a proposals read that fails does not block starting one by hand: it is said, not shown as none', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.propose.mockRejectedValue(new Error('kernel read failed'))
    const d = await run(root)
    expect(d.proposals).toEqual([])
    expect(d.proposalsUnavailable).toBe(true)
    expect(d.tracks).toHaveLength(1)
    h.propose.mockResolvedValue([])
    expect((await run(root)).proposalsUnavailable).toBe(false)
  })

  it('a proposal without a successor reads as one', async () => {
    h.propose.mockResolvedValue([proposal({ incoming: null })])
    expect((await run(root)).proposals[0]!.incoming).toBeNull()
  })
})

const form = (fields: Record<string, string>) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(fields)) f.set(k, v)
  return f
}
const act = (user: unknown, fields: Record<string, string>) =>
  (actions.create as unknown as (e: unknown) => Promise<unknown>)({ locals: locals(user), request: { formData: async () => form(fields) } })

describe('start screen action', () => {
  beforeEach(() => {
    h.events.create.mockResolvedValue(eventView())
  })

  it('creates the event from a proposal (track, both people, the end of the term) and opens it', async () => {
    const outcome = await act(root, { trackId: TRACK, outgoingUserId: 'alice', outgoingName: 'Alice Example', incomingUserId: 'bob', incomingName: 'Bob Example', termEnd: '2027-03-31' }).catch((e: unknown) => e)
    expect(h.events.create).toHaveBeenCalledWith('root', expect.objectContaining({ trackId: TRACK, outgoingUserId: 'alice', outgoingName: 'Alice Example', incomingUserId: 'bob', incomingName: 'Bob Example', termEnd: '2027-03-31' }))
    expect(outcome).toMatchObject({ status: 303, location: `/handover/events/${EVENT}` })
  })

  it('creates the event by hand with no successor: the incoming person is optional, the names come from the identity provider', async () => {
    await act(root, { trackId: TRACK, outgoingUserId: 'alice', incomingUserId: '', termEnd: '' }).catch(() => undefined)
    expect(h.events.create).toHaveBeenCalledWith('root', expect.objectContaining({ trackId: TRACK, outgoingUserId: 'alice', outgoingName: 'Alice Example', incomingUserId: null, termEnd: null }))
  })

  it('creates the event by hand with a successor', async () => {
    await act(root, { trackId: TRACK, outgoingUserId: 'alice', incomingUserId: 'bob', termEnd: '2027-09-30' }).catch(() => undefined)
    expect(h.events.create).toHaveBeenCalledWith('root', expect.objectContaining({ incomingUserId: 'bob', incomingName: 'Bob Example', termEnd: '2027-09-30' }))
  })

  it('without a track or an outgoing person nothing is created', async () => {
    expect(await act(root, { trackId: '', outgoingUserId: 'alice' })).toMatchObject({ status: 422, data: { action: 'create', error: 'invalid_input' } })
    expect(await act(root, { trackId: TRACK, outgoingUserId: '' })).toMatchObject({ status: 422, data: { error: 'invalid_input' } })
    expect(h.events.create).not.toHaveBeenCalled()
  })

  it('a refusal of the leaf (the same person on both sides) comes back as its code', async () => {
    h.events.create.mockRejectedValue(new HandoverServiceError(422, 'same_person'))
    expect(await act(root, { trackId: TRACK, outgoingUserId: 'alice', incomingUserId: 'alice' })).toMatchObject({ status: 422, data: { error: 'same_person' } })
  })

  it('a person who is no admin cannot start a handover: 403 and nothing reaches the leaf', async () => {
    h.scope = { admin: false, unitIds: [] }
    expect(await act(alice, { trackId: TRACK, outgoingUserId: 'alice' })).toMatchObject({ status: 403, data: { error: 'forbidden' } })
    expect(h.events.create).not.toHaveBeenCalled()
  })
})
