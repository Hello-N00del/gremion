// @vitest-environment node
// Who sees which handover tracks. The unit ids come from the kernel's org-unit membership; the person
// who administers the install (it-admin, the same role the board's scope resolver reads) sees all.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ getOrgUnitIdsForUser: vi.fn(), mode: 'shadow' as 'shadow' | 'decide', grants: new Set<string>(), fail: false }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnitIdsForUser: h.getOrgUnitIdsForUser }))
// the shared rights check: the module's rights mode, and what can() answers for the person (the grants they hold)
vi.mock('$lib/server/rollout', () => ({ getRollout: async (key: string) => (key === 'roster.source' ? 'app' : h.mode) }))
vi.mock('$lib/rights/can', async (original) => ({ ...(await original<typeof import('$lib/rights/can')>()), canStrict: async (_u: unknown, right: string) => { if (h.fail) throw new Error('rights unreadable'); return h.grants.has(right) } }))
vi.mock('$lib/rights/shadow', async (original) => ({ ...(await original<typeof import('$lib/rights/shadow')>()), shadowLog: async () => {} }))

import { createHandoverAccess, handoverAccess, visibleUnitIds } from './access'

const A = '0192f0c4-0000-7000-8000-00000000000a'
const B = '0192f0c4-0000-7000-8000-00000000000b'
const USER = 'user-alice-example-org'

beforeEach(() => {
  h.mode = 'shadow'
  h.grants = new Set()
  h.fail = false
})

describe('HandoverAccess.visibleUnitIds', () => {
  it('a member of units A and B gets exactly [A, B] and is no admin', async () => {
    h.getOrgUnitIdsForUser.mockResolvedValueOnce([A, B])
    expect(await visibleUnitIds({ id: USER, roles: ['member'] })).toEqual({ admin: false, unitIds: [A, B] })
    expect(h.getOrgUnitIdsForUser).toHaveBeenCalledWith(USER)
  })

  it('the it-admin role gets admin:true (and still names the units the person belongs to)', async () => {
    h.getOrgUnitIdsForUser.mockResolvedValueOnce([A])
    expect(await visibleUnitIds({ id: USER, roles: ['member', 'it-admin'] })).toEqual({ admin: true, unitIds: [A] })
  })

  it.each([['council-admin'], ['vorstand'], ['auditor'], ['finance'], ['admin'], ['IT-ADMIN'], ['guest']])(
    'the role %s does not make a person an admin of handover',
    async (role) => {
      h.getOrgUnitIdsForUser.mockResolvedValueOnce([])
      expect((await visibleUnitIds({ id: USER, roles: [role] })).admin).toBe(false)
    },
  )

  it('a person with no unit gets an empty list, never undefined', async () => {
    h.getOrgUnitIdsForUser.mockResolvedValueOnce([])
    expect(await visibleUnitIds({ id: USER, roles: [] })).toEqual({ admin: false, unitIds: [] })
  })

  it('a unit listed twice is listed once, in the order first seen', async () => {
    h.getOrgUnitIdsForUser.mockResolvedValueOnce([B, A, B])
    expect((await visibleUnitIds({ id: USER, roles: [] })).unitIds).toEqual([B, A])
  })

  it('a failing membership read is thrown, not turned into "sees nothing"', async () => {
    h.getOrgUnitIdsForUser.mockRejectedValueOnce(new Error('db down'))
    await expect(visibleUnitIds({ id: USER, roles: ['member'] })).rejects.toThrow('db down')
  })

  it('is a port: another implementation can stand behind it (the PDP, later) without the callers changing', async () => {
    const access = createHandoverAccess({ orgUnitIdsForUser: async () => [A] })
    expect(await access.visibleUnitIds({ id: USER, roles: [] })).toEqual({ admin: false, unitIds: [A] })
    expect(typeof handoverAccess.visibleUnitIds).toBe('function')
  })
})

describe('the admin flag is the right handover.admin (decide mode) and the it-admin role (shadow mode)', () => {
  it('decide: the it-admin who holds the grant is admin, the council admin is not', async () => {
    h.mode = 'decide'
    h.grants = new Set(['handover.admin'])
    h.getOrgUnitIdsForUser.mockResolvedValue([A])
    expect((await visibleUnitIds({ id: USER, roles: ['member', 'it-admin'] })).admin).toBe(true)
    h.grants = new Set()
    expect((await visibleUnitIds({ id: USER, roles: ['council-admin'] })).admin).toBe(false)
    expect((await visibleUnitIds({ id: USER, roles: ['member', 'it-admin'] })).admin, 'the role name alone no longer makes an admin').toBe(false)
  })

  it('shadow: the role decides, whatever the grants say', async () => {
    h.grants = new Set(['handover.admin'])
    h.getOrgUnitIdsForUser.mockResolvedValue([])
    expect((await visibleUnitIds({ id: USER, roles: ['member'] })).admin).toBe(false)
    h.grants = new Set()
    expect((await visibleUnitIds({ id: USER, roles: ['it-admin'] })).admin).toBe(true)
  })

  it('a rights read that fails denies in decide mode and leaves the role in charge in shadow mode', async () => {
    h.fail = true
    h.getOrgUnitIdsForUser.mockResolvedValue([])
    h.mode = 'decide'
    expect((await visibleUnitIds({ id: USER, roles: ['it-admin'] })).admin).toBe(false)
    h.mode = 'shadow'
    expect((await visibleUnitIds({ id: USER, roles: ['it-admin'] })).admin).toBe(true)
  })
})
