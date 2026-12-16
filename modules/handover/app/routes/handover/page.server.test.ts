// @vitest-environment node
// The track list load over the REAL service and the real screen gate, with a fake leaf client and fake kernel
// reads: only a signed-in member gets in (403, nothing read), the cards are narrowed and carry the kernel's
// CURRENT names, a leaf that is down is a 503 page and never a 500.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'
import de from '$lib/i18n/messages/de.json'

const ROLE = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'
const UNIT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'

const h = vi.hoisted(() => ({
  client: { list: vi.fn() },
  propose: vi.fn(),
  roleRows: [] as Array<{ id: string; name: string; org_unit_id: string }>,
  units: [] as Array<{ id: string; name: string }>,
  scope: { admin: false, unitIds: [] as string[] },
}))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.client }))
vi.mock('$lib/server/handover/proposal', () => ({ proposeTurnovers: h.propose }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))
vi.mock('$lib/server/handover/access', () => {
  const access = { visibleUnitIds: async () => h.scope }
  return { handoverAccess: access, visibleUnitIds: access.visibleUnitIds }
})
vi.mock('$lib/server/handover/roster-reads', () => ({ allOffices: async () => h.roleRows.map((r) => ({ id: r.id, name: r.name, orgUnitId: r.org_unit_id })) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, listOrgUnits: async () => h.units }))

import { load } from './+page.server'

const run = (user: unknown) => (load as unknown as (e: unknown) => Promise<{ tracks: Array<Record<string, unknown>>; admin: boolean; proposals: number | null }>)({ locals: { auth: async () => (user ? { user } : null) } })
const alice = { id: 'alice', roles: ['member'] }

const track = (over: Record<string, unknown> = {}) => ({
  id: TRACK,
  key: 'finanzreferat',
  name: 'Finanzreferat',
  description: null,
  countersignRequired: false,
  proposalWindowDays: 60,
  createdBy: 'root',
  createdAt: '2026-12-01T00:00:00.000Z',
  archivedAt: null,
  bindings: [{ id: 'b1', kind: 'role', roleId: ROLE, orgUnitId: null, resolvedOrgUnitId: UNIT }],
  modules: ['board'],
  ...over,
})

beforeEach(() => {
  h.client.list.mockReset()
  h.propose.mockReset()
  h.propose.mockResolvedValue([])
  h.roleRows = [{ id: ROLE, name: 'Finanzreferentin', org_unit_id: UNIT }]
  h.units = [{ id: UNIT, name: 'StuRa' }]
  h.scope = { admin: false, unitIds: [UNIT] }
})

describe('handover list load', () => {
  it.each([[null], [{ id: 'g', roles: ['guest'] }], [{ id: 'g', roles: [] }]])('%j is refused with 403 and nothing is read', async (user) => {
    await expect(run(user)).rejects.toMatchObject({ status: 403 })
    expect(h.client.list).not.toHaveBeenCalled()
  })

  it('a member gets the tracks as narrowed cards: no creator, no timestamps, the names of the kernel', async () => {
    h.client.list.mockResolvedValueOnce([track()])
    const data = await run(alice)
    expect(data.admin).toBe(false)
    expect(data.tracks).toEqual([
      {
        id: TRACK,
        key: 'finanzreferat',
        name: 'Finanzreferat',
        description: null,
        countersignRequired: false,
        archived: false,
        modules: ['board'],
        bindings: [{ id: 'b1', kind: 'role', roleId: ROLE, orgUnitId: null, roleName: 'Finanzreferentin', unitName: 'StuRa' }],
      },
    ])
    expect(JSON.stringify(data)).not.toContain('createdBy')
    expect(h.client.list).toHaveBeenCalledWith('alice', { admin: false, unitIds: [UNIT] })
  })

  it('an office renamed in the kernel shows its new name, and the binding it is stored under is the same id', async () => {
    h.client.list.mockResolvedValue([track()])
    const before = await run(alice)
    h.roleRows = [{ id: ROLE, name: 'Kassenwartin', org_unit_id: UNIT }]
    h.units = [{ id: UNIT, name: 'Studierendenrat' }]
    const after = await run(alice)
    expect(after.tracks[0]!.bindings).toEqual([{ id: 'b1', kind: 'role', roleId: ROLE, orgUnitId: null, roleName: 'Kassenwartin', unitName: 'Studierendenrat' }])
    expect((before.tracks[0]!.bindings as Array<{ roleId: string }>)[0]!.roleId).toBe(ROLE)
  })

  it('a role that is gone from the kernel is a binding without a name, not an error', async () => {
    h.roleRows = []
    h.client.list.mockResolvedValueOnce([track()])
    const data = await run(alice)
    expect(data.tracks[0]!.bindings).toEqual([{ id: 'b1', kind: 'role', roleId: ROLE, orgUnitId: null, roleName: null, unitName: null }])
  })

  it('an archived track is a card marked archived', async () => {
    h.client.list.mockResolvedValueOnce([track({ archivedAt: '2026-12-02T00:00:00.000Z' })])
    expect((await run(alice)).tracks[0]!.archived).toBe(true)
  })

  it('the install admin is told so (the page offers the admin screen) and the leaf is asked for every track', async () => {
    h.scope = { admin: true, unitIds: [] }
    h.client.list.mockResolvedValueOnce([])
    const data = await run({ id: 'root', roles: ['it-admin', 'member'] })
    expect(data).toEqual({ tracks: [], admin: true, proposals: 0 })
    expect(h.client.list).toHaveBeenCalledWith('root', { admin: true, unitIds: [] })
  })

  it('a leaf that cannot be reached is a 503 page, and one that refuses our own call is a 502, never a 500', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.client.list.mockRejectedValueOnce(new TypeError('fetch failed'))
    await expect(run(alice)).rejects.toMatchObject({ status: 503 })
    h.client.list.mockRejectedValueOnce(new HandoverServiceError(403, 'forbidden'))
    await expect(run(alice)).rejects.toMatchObject({ status: 502 })
  })

  it('the page error of an outage is a readable catalogue text, never the raw code', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unavailable = (de as Record<string, string>)['handover.error.handover_unavailable']!
    h.client.list.mockRejectedValueOnce(new TypeError('fetch failed'))
    await expect(run(alice)).rejects.toMatchObject({ status: 503, body: { message: unavailable } })
    h.client.list.mockRejectedValueOnce(new HandoverServiceError(403, 'forbidden'))
    await expect(run(alice)).rejects.toMatchObject({ status: 502, body: { message: unavailable } })
    h.client.list.mockRejectedValueOnce(new HandoverServiceError(503, 'schema_not_current'))
    await expect(run(alice)).rejects.toMatchObject({ status: 503, body: { message: (de as Record<string, string>)['handover.error.schema_not_current']! } })
  })

  it('a bug of ours is not hidden as an outage', async () => {
    h.client.list.mockRejectedValueOnce(new RangeError('bug'))
    await expect(run(alice)).rejects.toBeInstanceOf(RangeError)
  })

  it('an admin gets the count of the upcoming turnovers; a member gets none and the proposals are not even computed', async () => {
    h.client.list.mockResolvedValue([])
    h.propose.mockResolvedValue([{}, {}, {}])
    h.scope = { admin: true, unitIds: [] }
    expect((await run({ id: 'root', roles: ['it-admin', 'member'] })).proposals).toBe(3)
    h.propose.mockClear()
    h.scope = { admin: false, unitIds: [UNIT] }
    expect((await run(alice)).proposals).toBeNull()
    expect(h.propose).not.toHaveBeenCalled()
  })

  it('a proposals read that fails does not take the list down: the count is null, never 0', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.client.list.mockResolvedValue([track()])
    h.propose.mockRejectedValue(new Error('kernel read failed'))
    h.scope = { admin: true, unitIds: [] }
    const data = await run({ id: 'root', roles: ['it-admin', 'member'] })
    expect(data.proposals).toBeNull()
    expect(data.tracks).toHaveLength(1)
  })
})
