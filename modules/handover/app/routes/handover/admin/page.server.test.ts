// @vitest-environment node
// The admin page load: the install admin only. Anyone else is 403 and neither the tracks nor the kernel's
// offices are read. The admin gets every track (archived ones too), the pickers as id and name only, and the
// modules a track can take contributions from.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ROLE = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'
const UNIT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'

const h = vi.hoisted(() => ({
  client: { list: vi.fn() },
  roleRows: [] as Array<{ id: string; name: string; org_unit_id: string }>,
  listOrgUnits: vi.fn(),
  getDb: vi.fn(),
  scope: { admin: false, unitIds: [] as string[] },
}))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.client }))
vi.mock('$lib/server/handover/access', () => {
  const access = { visibleUnitIds: async () => h.scope }
  return { handoverAccess: access, visibleUnitIds: access.visibleUnitIds }
})
// the offices come through the roster port (roster-reads.ts); h.getDb counts how often the roster was asked
vi.mock('$lib/server/handover/roster-reads', () => ({
  allOffices: async () => {
    h.getDb()
    return h.roleRows.map((r) => ({ id: r.id, name: r.name, orgUnitId: r.org_unit_id }))
  },
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, listOrgUnits: h.listOrgUnits }))

import { load } from './+page.server'

type Data = { tracks: Array<Record<string, unknown>>; units: unknown[]; roles: unknown[]; modules: string[] }
const run = (user: unknown) => (load as unknown as (e: unknown) => Promise<Data>)({ locals: { auth: async () => (user ? { user } : null) } })
const root = { id: 'root', roles: ['it-admin', 'member'] }

beforeEach(() => {
  h.client.list.mockReset()
  h.listOrgUnits.mockReset()
  h.getDb.mockReset()
  h.scope = { admin: true, unitIds: [] }
  h.roleRows = [{ id: ROLE, name: 'Finanzreferentin', org_unit_id: UNIT }]
  h.listOrgUnits.mockResolvedValue([{ id: UNIT, name: 'StuRa', kind: 'body', description: 'internal', created_at: new Date() }])
})

describe('handover admin page load', () => {
  it.each([[null], [{ id: 'g', roles: ['guest'] }]])('%j is 403 and nothing is read', async (user) => {
    await expect(run(user)).rejects.toMatchObject({ status: 403 })
    expect(h.client.list).not.toHaveBeenCalled()
  })

  it('a member who is not the admin is 403 and neither the tracks nor the kernel are read', async () => {
    h.scope = { admin: false, unitIds: [UNIT] }
    await expect(run({ id: 'alice', roles: ['member'] })).rejects.toMatchObject({ status: 403 })
    expect(h.client.list).not.toHaveBeenCalled()
    expect(h.listOrgUnits).not.toHaveBeenCalled()
    expect(h.getDb).not.toHaveBeenCalled()
  })

  it('a role named like the admin role in the session alone does not make an admin: the access port decides', async () => {
    h.scope = { admin: false, unitIds: [] }
    await expect(run(root)).rejects.toMatchObject({ status: 403 })
    expect(h.client.list).not.toHaveBeenCalled()
  })

  it('the admin gets every track with archived ones, pickers as id and name only, and the contributing modules', async () => {
    h.client.list.mockResolvedValueOnce([
      { id: TRACK, key: 'k', name: 'Finanzreferat', description: null, countersignRequired: false, proposalWindowDays: 60, createdBy: 'root', createdAt: 'x', archivedAt: null, bindings: [], modules: ['board'] },
      { id: '0192f0c4-0000-7000-8000-0000000000a2', key: 'k2', name: 'Altes Amt', description: null, countersignRequired: false, proposalWindowDays: 60, createdBy: 'root', createdAt: 'x', archivedAt: '2026-01-01T00:00:00.000Z', bindings: [], modules: [] },
    ])
    const data = await run(root)
    expect(data.tracks.map((t) => [t.name, t.archived])).toEqual([
      ['Finanzreferat', false],
      ['Altes Amt', true],
    ])
    expect(data.units).toEqual([{ id: UNIT, name: 'StuRa' }])
    expect(data.roles).toEqual([{ id: ROLE, name: 'Finanzreferentin', orgUnitId: UNIT }])
    expect(data.modules).toEqual(['board', 'minutes', 'calendar', 'files'])
    expect(JSON.stringify(data)).not.toContain('internal')
    expect(h.client.list).toHaveBeenCalledWith('root', { admin: true, unitIds: [] })
  })
})
