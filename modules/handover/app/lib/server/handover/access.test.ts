// @vitest-environment node
// Who sees which handover tracks. The unit ids come from the kernel's org-unit membership; the person
// who administers the install (it-admin, the same role the board's scope resolver reads) sees all.
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ getOrgUnitIdsForUser: vi.fn() }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnitIdsForUser: h.getOrgUnitIdsForUser }))

import { createHandoverAccess, handoverAccess, visibleUnitIds } from './access'

const A = '0192f0c4-0000-7000-8000-00000000000a'
const B = '0192f0c4-0000-7000-8000-00000000000b'
const USER = 'user-alice-example-org'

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
