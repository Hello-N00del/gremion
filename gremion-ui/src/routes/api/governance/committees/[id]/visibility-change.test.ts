// PATCH /api/governance/committees/[id] with a visibility: the setting decides who reads what of the committee, so
// the audit log gets an entry of its own with the old and the new value, and only who may edit the committee gets one.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Role } from '$lib/auth/types'
import { runWithRequestStore } from '$lib/rights/request-store'

const { getOrgUnit, update, writeAuditEntry, rename } = vi.hoisted(() => ({ getOrgUnit: vi.fn(), update: vi.fn(), writeAuditEntry: vi.fn(), rename: vi.fn() }))

// the unit project has no database: the rollout flag reads `app` (the old gate decides), can() answers nothing, the shadow log is silent
vi.mock('$lib/server/rollout', async (orig) => (await import('$lib/server/governance/testing/route-gate')).rolloutAsApp(await orig()))
vi.mock('$lib/rights/can', async () => (await import('$lib/server/governance/testing/route-gate')).canNothing())
vi.mock('$lib/rights/shadow', async (orig) => (await import('$lib/server/governance/testing/route-gate')).shadowSilent(await orig()))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit, OrgUnitCycleError: class extends Error {} }))
vi.mock('$lib/server/governance/provisioning/orchestrator', () => ({ updateOrgUnitProvisioned: update, deprovisionOrgUnit: vi.fn() }))
vi.mock('$lib/server/roster/unit-writer', () => ({ renameOrMoveCommittee: rename }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))

import { PATCH } from './+server'

const UNIT = '00000000-0000-7000-8000-000000000001'
const patch = (body: unknown, roles: Role[] = [Role.CouncilAdmin]) =>
  PATCH({
    params: { id: UNIT },
    locals: { auth: async () => ({ user: { id: 'u-admin', roles, groups: [], email: 'a@example.org', name: 'A' } }) },
    request: new Request('https://pilot.test', { method: 'PATCH', body: JSON.stringify(body) }),
  } as never) as Promise<Response>
const entries = () => writeAuditEntry.mock.calls.map((c) => c[0] as { userId: string; field: string; oldValue: string | null; newValue: string })
const ofVisibility = () => entries().filter((e) => e.field === 'org_unit.visibility')

beforeEach(() => {
  getOrgUnit.mockReset().mockResolvedValue({ id: UNIT, visibility: 'committee_only' })
  update.mockReset().mockImplementation(async (id: string, p: object) => ({ id, ...p }))
  writeAuditEntry.mockReset().mockResolvedValue(undefined)
  rename.mockReset().mockResolvedValue('kernel')
})

describe('a change of who may see the committee', () => {
  it('is in the audit log with the old and the new value', async () => {
    expect((await patch({ visibility: 'all_members' })).status).toBe(200)
    expect(ofVisibility()).toEqual([{ userId: 'u-admin', field: 'org_unit.visibility', oldValue: 'committee_only', newValue: `${UNIT}:all_members:ok` }])
  })

  it('reads the old value before the write', async () => {
    const order: string[] = []
    getOrgUnit.mockImplementation(async () => (order.push('read'), { id: UNIT, visibility: 'all_members' }))
    update.mockImplementation(async () => (order.push('write'), { id: UNIT }))
    await patch({ visibility: 'committee_only' })
    expect(order).toEqual(['read', 'write'])
    expect(ofVisibility()[0]).toMatchObject({ oldValue: 'all_members', newValue: `${UNIT}:committee_only:ok` })
  })

  it('an old value that cannot be read stops the request before a new name reaches the kernel', async () => {
    getOrgUnit.mockRejectedValue(new Error('down'))
    await expect(patch({ name: 'Präsidium', visibility: 'all_members' })).rejects.toThrow('down')
    expect(rename).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('a request without a visibility makes no such entry', async () => {
    await patch({ description: 'neu' })
    expect(ofVisibility()).toEqual([])
    expect(entries().map((e) => e.field)).toEqual(['org_unit.update'])
  })

  it('a committee that is not there is a 404 with no entry', async () => {
    getOrgUnit.mockResolvedValue(null)
    update.mockResolvedValue(null)
    expect((await patch({ visibility: 'all_members' })).status).toBe(404)
    expect(entries()).toEqual([])
  })

  it('who may not edit the committee changes nothing', async () => {
    expect((await patch({ visibility: 'all_members' }, [Role.Member])).status).toBe(403)
    expect(update).not.toHaveBeenCalled()
    expect(entries()).toEqual([])
  })

  it('an entry that cannot be written does not undo the change: the answer warns', async () => {
    writeAuditEntry.mockImplementation(async (e: { field: string }) => {
      if (e.field === 'org_unit.visibility') throw new Error('down')
    })
    const res = await runWithRequestStore({}, () => patch({ visibility: 'all_members' }))
    expect(res.status).toBe(200)
    expect(update).toHaveBeenCalledOnce()
    expect(await res.json()).toMatchObject({ success: true, warnings: [{ code: 'audit_failed', detail: 'org_unit.visibility' }] })
  })
})
