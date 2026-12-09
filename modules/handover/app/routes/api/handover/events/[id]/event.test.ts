// @vitest-environment node
// GET /api/handover/events/[id]: the event for anybody who sees it (a party, an admin, a member of the unit the
// track is bound to), 404 not_found for everybody else, with the same body as for an id that does not exist.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({ client: { get: vi.fn() }, tracks: { get: vi.fn(), list: vi.fn() } }))
vi.mock('$lib/server/handover/backend/events-client', async (orig) => ({ ...(await orig<object>()), eventsClient: h.client }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { id: string; roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: u.id === 'dan' ? ['unit-1'] : [] }) },
}))
vi.mock('$lib/server/handover/backend/tracks-client', async (orig) => ({ ...(await orig<object>()), tracksClient: h.tracks }))
vi.mock('$lib/server/handover/kernel-reads', () => ({ displayNamesOf: async () => new Map(), kernelReads: {} }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [] }))

import { GET } from './+server'

const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
const UNKNOWN = '0192f0c4-0000-7000-8000-0000000000ff'
const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const TRACK_ROW = { id: 'track-1', archivedAt: null, bindings: [{ id: 'b', kind: 'org_unit', roleId: null, orgUnitId: 'unit-1', resolvedOrgUnitId: 'unit-1' }] }
const view = { id: EVENT, trackId: 'track-1', state: 'PREPARING', outgoingUserId: 'alice', incomingUserId: 'bob', signatories: [{ id: 's1', partyKind: 'outgoing', userId: 'alice' }] }
const get = (user: unknown, id: string) => GET({ locals: asUser(user), params: { id } } as never)

beforeEach(() => {
  h.client.get.mockReset().mockImplementation(async (_a: string, id: string) => {
    if (id === EVENT) return view
    throw new HandoverServiceError(404, 'event_not_found')
  })
  h.tracks.get.mockReset().mockResolvedValue(TRACK_ROW)
  h.tracks.list.mockReset().mockResolvedValue([TRACK_ROW])
})

describe('GET /api/handover/events/[id]', () => {
  it.each([
    ['the outgoing person', { id: 'alice', roles: ['member'] }],
    ['the incoming person', { id: 'bob', roles: ['member'] }],
    ['an admin', { id: 'root', roles: ['it-admin', 'member'] }],
    ['a member of the unit the track is bound to', { id: 'dan', roles: ['member'] }],
  ])('%s reads it', async (_who, user) => {
    const res = await get(user, EVENT)
    expect(res.status).toBe(200)
    expect((await res.json()).data.id).toBe(EVENT)
  })

  it('a member of another unit gets 404 not_found, the body of an id that does not exist: not 403, not data', async () => {
    const hidden = await get({ id: 'eve', roles: ['member'] }, EVENT)
    const random = await get({ id: 'eve', roles: ['member'] }, UNKNOWN)
    expect([hidden.status, random.status]).toEqual([404, 404])
    expect(await hidden.json()).toEqual({ error: 'not_found' })
    expect(await random.json()).toEqual({ error: 'not_found' })
  })

  it('an id with a slash or a dot segment is 404 not_found and the leaf is not asked', async () => {
    for (const id of ['a/b', '..', '%2e%2e', 'a b']) {
      const res = await get({ id: 'root', roles: ['it-admin', 'member'] }, id)
      expect([res.status, await res.json()], id).toEqual([404, { error: 'not_found' }])
    }
    expect(h.client.get).not.toHaveBeenCalled()
  })

  it('a leaf that is down is not read as "not found"', async () => {
    h.client.get.mockRejectedValueOnce(new HandoverServiceError(503, 'tenant_unavailable'))
    const res = await get({ id: 'alice', roles: ['member'] }, EVENT)
    expect([res.status, await res.json()]).toEqual([503, { error: 'tenant_unavailable' }])
  })

  it('403 for a guest', async () => {
    expect((await get({ id: 'g', roles: ['guest'] }, EVENT)).status).toBe(403)
    expect((await get(null, EVENT)).status).toBe(403)
  })
})
