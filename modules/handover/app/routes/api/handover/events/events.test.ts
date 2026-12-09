// @vitest-environment node
// GET/POST /api/handover/events: the list shows an admin everything, anybody else the events of the tracks they see
// plus those they are a party of; creating is the admin's, from a proposal or by hand, with the required steps of
// the track's modules and names the identity provider supplies when the body has none.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({
  client: { list: vi.fn(), create: vi.fn(), get: vi.fn() },
  tracks: { get: vi.fn(), list: vi.fn() },
  getTrack: vi.fn(),
  listVisibleTracks: vi.fn(),
  names: vi.fn(),
}))
vi.mock('$lib/server/handover/backend/events-client', async (orig) => ({ ...(await orig<object>()), eventsClient: h.client }))
vi.mock('$lib/server/handover/backend/tracks-client', async (orig) => ({ ...(await orig<object>()), tracksClient: h.tracks }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { id: string; roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: u.id === 'bob' ? ['unit-1'] : [] }) },
}))
vi.mock('$lib/server/handover/tracks-service', async (orig) => ({ ...(await orig<object>()), getTrack: h.getTrack, listVisibleTracks: h.listVisibleTracks }))
vi.mock('$lib/server/handover/kernel-reads', () => ({ displayNamesOf: (ids: string[]) => h.names(ids), kernelReads: {} }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [] }))

import { GET, POST } from './+server'

const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const bob = { id: 'bob', roles: ['member'] }
const root = { id: 'root', roles: ['it-admin', 'member'] }
const summary = (id: string, trackId: string, createdAt: string) => ({ id, trackId, createdAt, state: 'PREPARING', outgoingUserId: 'x', incomingUserId: null })
const list = (user: unknown, query = '') => GET({ locals: asUser(user), url: new URL(`http://x.invalid/api/handover/events${query}`) } as never)
const create = (user: unknown, body: unknown) => POST({ locals: asUser(user), request: new Request('http://x.invalid', { method: 'POST', body: JSON.stringify(body) }) } as never)

beforeEach(() => {
  for (const f of [...Object.values(h.client), ...Object.values(h.tracks), h.getTrack, h.listVisibleTracks, h.names]) f.mockReset()
  h.listVisibleTracks.mockResolvedValue([])
  h.names.mockImplementation(async (ids: string[]) => new Map(ids.map((i) => [i, `Name ${i}`])))
  h.tracks.get.mockResolvedValue({ id: TRACK, modules: ['board'] })
  h.client.create.mockImplementation(async (_a: string, input: unknown) => ({ id: 'new', contributions: [], ...(input as object) }))
})

describe('GET /api/handover/events', () => {
  it('an admin gets what the leaf lists, with the filter', async () => {
    h.client.list.mockResolvedValue([summary('e1', 't1', '2027-01-01')])
    const res = await list(root, `?state=HANDOFF&trackId=${TRACK}`)
    expect((await res.json()).data).toHaveLength(1)
    expect(h.client.list).toHaveBeenCalledWith('root', { state: 'HANDOFF', trackId: TRACK })
  })

  it('anybody else gets the events of the tracks they see and the ones they are a party of, once each, newest first', async () => {
    // the tracks of the person's UNITS only: a track a person is a signatory on does not make its other events visible
    h.tracks.list.mockResolvedValue([
      { id: 't-mine', archivedAt: null, bindings: [{ id: 'b', kind: 'org_unit', roleId: null, orgUnitId: 'unit-1', resolvedOrgUnitId: 'unit-1' }] },
      { id: 't-other', archivedAt: null, bindings: [{ id: 'c', kind: 'org_unit', roleId: null, orgUnitId: 'unit-9', resolvedOrgUnitId: 'unit-9' }] },
      { id: 't-archived', archivedAt: '2027-01-01T00:00:00.000Z', bindings: [{ id: 'd', kind: 'org_unit', roleId: null, orgUnitId: 'unit-1', resolvedOrgUnitId: 'unit-1' }] },
    ])
    // like the leaf: a track filter narrows, and an unfiltered list is the newest 500 of the whole install
    h.client.list.mockImplementation(async (_a: string, f: { userId?: string; trackId?: string }) =>
      f.userId
        ? [summary('e-party', 't-other', '2027-01-03'), summary('e-both', 't-mine', '2027-01-02')]
        : f.trackId === 't-mine'
          ? [summary('e-both', 't-mine', '2027-01-02'), summary('e-track', 't-mine', '2027-01-01')]
          : f.trackId === undefined
            ? Array.from({ length: 500 }, (_, i) => summary(`n${i}`, 't-other', '2027-02-01'))
            : [],
    )
    const res = await list(bob)
    expect((await res.json()).data.map((e: { id: string }) => e.id)).toEqual(['e-party', 'e-both', 'e-track'])
    expect(h.client.list).toHaveBeenCalledWith('bob', { userId: 'bob' })
    // asked per track the person sees: 500 newer events of other tracks must not push theirs out of the leaf list
    expect(h.client.list).toHaveBeenCalledWith('bob', { trackId: 't-mine' })
    expect(h.client.list).not.toHaveBeenCalledWith('bob', {})
  })

  it('a filter that is none is 422 invalid_input and the leaf is not asked', async () => {
    for (const q of ['?state=DONE', '?trackId=x', '?termFrom=soon', '?orgUnitIds=x']) {
      const res = await list(root, q)
      expect(res.status, q).toBe(422)
    }
    expect(h.client.list).not.toHaveBeenCalled()
  })

  it('403 for a guest', async () => {
    expect((await list({ id: 'g', roles: ['guest'] })).status).toBe(403)
  })
})

describe('POST /api/handover/events', () => {
  it('is the admin\'s: a member is 403 and nothing is created', async () => {
    const res = await create(bob, { trackId: TRACK, outgoingUserId: 'alice' })
    expect([res.status, await res.json()]).toEqual([403, { error: 'forbidden' }])
    expect(h.client.create).not.toHaveBeenCalled()
  })

  it('an admin creates it (201) with the names of the identity provider and the required steps of the track modules', async () => {
    const res = await create(root, { trackId: TRACK, outgoingUserId: 'alice', incomingUserId: 'bob', termEnd: '2027-03-31' })
    expect(res.status).toBe(201)
    expect(h.client.create).toHaveBeenCalledWith('root', {
      trackId: TRACK,
      outgoingUserId: 'alice',
      outgoingName: 'Name alice',
      incomingUserId: 'bob',
      incomingName: 'Name bob',
      termEnd: '2027-03-31',
      requiredSteps: [],
    })
  })

  it('names the body sends are used, and a missing incoming person is none', async () => {
    await create(root, { trackId: TRACK, outgoingUserId: 'alice', outgoingName: 'Alice Example' })
    expect(h.client.create.mock.calls[0]![1]).toMatchObject({ outgoingName: 'Alice Example', incomingUserId: null, incomingName: '', termEnd: null })
    expect(h.names).not.toHaveBeenCalled()
  })

  it('a track that does not exist is 404 not_found', async () => {
    h.tracks.get.mockRejectedValue(new HandoverServiceError(404, 'not_found'))
    const res = await create(root, { trackId: TRACK, outgoingUserId: 'alice' })
    expect([res.status, await res.json()]).toEqual([404, { error: 'not_found' }])
  })

  it('a body that is not an event is 422 invalid_input naming the field; unknown fields (a role, a client step list) are refused', async () => {
    expect(await (await create(root, { outgoingUserId: 'alice' })).json()).toEqual({ field: 'trackId', error: 'invalid_input' })
    expect((await create(root, { trackId: TRACK, outgoingUserId: 'alice', requiredSteps: [] })).status).toBe(422)
    expect((await create(root, { trackId: TRACK, outgoingUserId: 'alice', termEnd: 'March' })).status).toBe(422)
    expect(h.client.create).not.toHaveBeenCalled()
  })

  it('an event that is already open for the person is the leaf\'s 409 event_open, passed on', async () => {
    h.client.create.mockRejectedValue(new HandoverServiceError(409, 'event_open'))
    const res = await create(root, { trackId: TRACK, outgoingUserId: 'alice' })
    expect([res.status, await res.json()]).toEqual([409, { error: 'event_open' }])
  })
})
