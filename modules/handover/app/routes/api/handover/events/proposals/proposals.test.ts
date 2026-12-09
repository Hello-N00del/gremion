// @vitest-environment node
// GET /api/handover/events/proposals: the offices about to change hands, computed. Admin only (creating an event
// from one is the admin's). Over the REAL proposer with fake leaf and kernel reads: the answer lists what the
// rules in proposal.ts say.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  events: { list: vi.fn() },
  tracks: { list: vi.fn() },
  kernel: { roleAssignments: vi.fn(), unitMembers: vi.fn(), displayNames: vi.fn() },
}))
vi.mock('$lib/server/handover/backend/events-client', async (orig) => ({ ...(await orig<object>()), eventsClient: h.events }))
vi.mock('$lib/server/handover/backend/tracks-client', async (orig) => ({ ...(await orig<object>()), tracksClient: h.tracks }))
vi.mock('$lib/server/handover/kernel-reads', () => ({ displayNamesOf: async () => new Map(), kernelReads: h.kernel }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: [] }) },
}))
vi.mock('$lib/server/handover/tracks-service', async (orig) => ({ ...(await orig<object>()), getTrack: async () => null, listVisibleTracks: async () => [] }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [] }))

import { GET } from './+server'

const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const UNIT = '0192f0c4-1111-7000-8000-00000000000a'
const ROLE = '0192f0c4-2222-7000-8000-00000000000a'
const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const get = (user: unknown) => GET({ locals: asUser(user) } as never)
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

beforeEach(() => {
  h.tracks.list.mockReset().mockResolvedValue([
    { id: TRACK, archivedAt: null, proposalWindowDays: 60, bindings: [{ id: 'b', kind: 'role', roleId: ROLE, orgUnitId: null, resolvedOrgUnitId: UNIT }], modules: [] },
  ])
  h.events.list.mockReset().mockResolvedValue([])
  h.kernel.roleAssignments.mockReset().mockResolvedValue([{ id: 'x1', roleId: ROLE, userId: 'alice', startDate: '2020-01-01', endDate: inDays(20) }])
  h.kernel.unitMembers.mockReset().mockResolvedValue([])
  h.kernel.displayNames.mockReset().mockImplementation(async (ids: string[]) => new Map(ids.map((i) => [i, `Name ${i}`])))
})

describe('GET /api/handover/events/proposals', () => {
  it('an admin gets the proposals', async () => {
    const res = await get({ id: 'root', roles: ['it-admin', 'member'] })
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual([
      { trackId: TRACK, roleId: ROLE, unitId: UNIT, outgoing: { userId: 'alice', displayName: 'Name alice' }, incoming: null, termEnd: inDays(20) },
    ])
  })

  it('a member is 403 forbidden and nothing is read', async () => {
    const res = await get({ id: 'bob', roles: ['member'] })
    expect([res.status, await res.json()]).toEqual([403, { error: 'forbidden' }])
    expect(h.tracks.list).not.toHaveBeenCalled()
  })

  it('403 for a guest and for nobody signed in', async () => {
    expect((await get({ id: 'g', roles: ['guest'] })).status).toBe(403)
    expect((await get(null)).status).toBe(403)
  })
})
