// @vitest-environment node
// GET /api/handover/snapshots/[id]: the sealed snapshot for anybody who sees its event; the snapshot of an event the
// person cannot see answers 404 not_found with the body of an id that does not exist: never 403, never data.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({ client: { get: vi.fn(), getSnapshot: vi.fn() }, tracks: { get: vi.fn(), list: vi.fn() } }))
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
const SNAPSHOT = '0192f0c4-0000-7000-8000-0000000000d1'
const UNKNOWN = '0192f0c4-0000-7000-8000-0000000000ff'
const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const TRACK_ROW = { id: 'track-1', archivedAt: null, bindings: [{ id: 'b', kind: 'org_unit', roleId: null, orgUnitId: 'unit-1', resolvedOrgUnitId: 'unit-1' }] }
const view = { id: EVENT, trackId: 'track-1', outgoingUserId: 'alice', incomingUserId: 'bob', signatories: [{ id: 's2', partyKind: 'incoming', userId: 'bob' }] }
const get = (user: unknown, id: string) => GET({ locals: asUser(user), params: { id } } as never)

beforeEach(() => {
  h.client.getSnapshot.mockReset().mockImplementation(async (_a: string, id: string) => {
    if (id === SNAPSHOT) return { id: SNAPSHOT, eventId: EVENT, document: { v: 1 }, verification: { ok: true, badPaths: [] } }
    throw new HandoverServiceError(404, 'snapshot_not_found')
  })
  h.client.get.mockReset().mockResolvedValue(view)
  h.tracks.get.mockReset().mockResolvedValue(TRACK_ROW)
  h.tracks.list.mockReset().mockResolvedValue([TRACK_ROW])
})

describe('GET /api/handover/snapshots/[id]', () => {
  it.each([
    ['the outgoing person', { id: 'alice', roles: ['member'] }],
    ['the incoming person', { id: 'bob', roles: ['member'] }],
    ['an admin', { id: 'root', roles: ['it-admin', 'member'] }],
    ['a member of the unit the track is bound to', { id: 'dan', roles: ['member'] }],
  ])('%s reads it', async (_who, user) => {
    const res = await get(user, SNAPSHOT)
    expect(res.status).toBe(200)
    expect((await res.json()).data.verification).toEqual({ ok: true, badPaths: [] })
  })

  it('a person who cannot see the event gets 404 not_found, the body of an id that does not exist: no document', async () => {
    const eve = { id: 'eve', roles: ['member'] }
    const hidden = await get(eve, SNAPSHOT)
    const random = await get(eve, UNKNOWN)
    expect([hidden.status, await hidden.json()]).toEqual([404, { error: 'not_found' }])
    expect([random.status, await random.json()]).toEqual([404, { error: 'not_found' }])
  })

  it('an id that is no uuid is 404 not_found and the leaf is not asked', async () => {
    const res = await get({ id: 'root', roles: ['it-admin', 'member'] }, '../events')
    expect([res.status, await res.json()]).toEqual([404, { error: 'not_found' }])
    expect(h.client.getSnapshot).not.toHaveBeenCalled()
  })

  it('a blocked leaf database is its own answer (404 tenant_not_provisioned), not "no such snapshot"', async () => {
    h.client.getSnapshot.mockRejectedValueOnce(new HandoverServiceError(404, 'tenant_not_provisioned'))
    const res = await get({ id: 'root', roles: ['it-admin', 'member'] }, SNAPSHOT)
    expect([res.status, await res.json()]).toEqual([404, { error: 'tenant_not_provisioned' }])
  })

  it('403 for a guest', async () => {
    expect((await get({ id: 'g', roles: ['guest'] }, SNAPSHOT)).status).toBe(403)
  })
})
