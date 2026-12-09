// @vitest-environment node
// PUT /api/handover/events/[id]/signatories: the admin designates who signs; the people in the event, even the
// outgoing person, cannot. Dropping the incoming person is the admin's right too.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({ client: { get: vi.fn(), designate: vi.fn() }, tracks: { get: vi.fn(), list: vi.fn() }, names: vi.fn() }))
vi.mock('$lib/server/handover/backend/events-client', async (orig) => ({ ...(await orig<object>()), eventsClient: h.client }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { id: string; roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: u.id === 'dan' ? ['unit-1'] : [] }) },
}))
vi.mock('$lib/server/handover/backend/tracks-client', async (orig) => ({ ...(await orig<object>()), tracksClient: h.tracks }))
vi.mock('$lib/server/handover/kernel-reads', () => ({ displayNamesOf: (ids: string[]) => h.names(ids), kernelReads: {} }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [] }))

import { PUT } from './+server'

const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
const UNKNOWN = '0192f0c4-0000-7000-8000-0000000000ff'
const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const TRACK_ROW = { id: 'track-1', archivedAt: null, bindings: [{ id: 'b', kind: 'org_unit', roleId: null, orgUnitId: 'unit-1', resolvedOrgUnitId: 'unit-1' }] }
const alice = { id: 'alice', roles: ['member'] }
const eve = { id: 'eve', roles: ['member'] }
const root = { id: 'root', roles: ['it-admin', 'member'] }
const view = {
  id: EVENT,
  trackId: 'track-1',
  outgoingUserId: 'alice',
  incomingUserId: 'bob',
  signatories: [
    { id: 's1', partyKind: 'outgoing', userId: 'alice' },
    { id: 's2', partyKind: 'incoming', userId: 'bob' },
  ],
}
const put = (user: unknown, id: string, body: unknown) =>
  PUT({ locals: asUser(user), params: { id }, request: new Request('http://x.invalid', { method: 'PUT', body: JSON.stringify(body) }) } as never)

beforeEach(() => {
  h.client.get.mockReset().mockImplementation(async (_a: string, id: string) => {
    if (id === EVENT) return view
    throw new HandoverServiceError(404, 'event_not_found')
  })
  h.client.designate.mockReset().mockResolvedValue(view)
  h.tracks.get.mockReset().mockResolvedValue(TRACK_ROW)
  h.tracks.list.mockReset().mockResolvedValue([TRACK_ROW])
  h.names.mockReset().mockImplementation(async (ids: string[]) => new Map(ids.map((i) => [i, `Name ${i}`])))
})

describe('PUT /api/handover/events/[id]/signatories', () => {
  const list = [
    { partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example' },
    { partyKind: 'incoming', userId: 'bob' },
    { partyKind: 'witness', userId: 'carla' },
  ]

  it('an admin designates; names the body lacks come from the identity provider', async () => {
    const res = await put(root, EVENT, { signatories: list })
    expect(res.status).toBe(200)
    expect(h.client.designate).toHaveBeenCalledWith('root', EVENT, [
      { partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example' },
      { partyKind: 'incoming', userId: 'bob', displayName: 'Name bob' },
      { partyKind: 'witness', userId: 'carla', displayName: 'Name carla' },
    ])
  })

  it('the outgoing person sees the event and is 403; nothing is sent', async () => {
    const res = await put(alice, EVENT, { signatories: list })
    expect([res.status, await res.json()]).toEqual([403, { error: 'forbidden' }])
    expect(h.client.designate).not.toHaveBeenCalled()
  })

  it('a person who cannot see the event is 404 not_found, the body of an id that does not exist', async () => {
    const hidden = await put(eve, EVENT, { signatories: list })
    const random = await put(eve, UNKNOWN, { signatories: list })
    expect([hidden.status, await hidden.json()]).toEqual([404, { error: 'not_found' }])
    expect([random.status, await random.json()]).toEqual([404, { error: 'not_found' }])
  })

  it('dropping the incoming person (a proposed successor removed) is the admin\'s right and works', async () => {
    const res = await put(root, EVENT, { signatories: [list[0]] })
    expect(res.status).toBe(200)
    expect(h.client.designate.mock.calls[0]![2]).toHaveLength(1)
  })

  it('a malformed list is 422 invalid_input; the leaf\'s refusal of a late change is passed on', async () => {
    expect((await put(root, EVENT, { signatories: 'alice' })).status).toBe(422)
    expect((await put(root, EVENT, { signatories: [{ partyKind: 'outgoing' }] })).status).toBe(422)
    h.client.designate.mockRejectedValueOnce(new HandoverServiceError(409, 'signatories_locked'))
    const res = await put(root, EVENT, { signatories: list })
    expect([res.status, await res.json()]).toEqual([409, { error: 'signatories_locked' }])
  })
})
