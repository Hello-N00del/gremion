// @vitest-environment node
// The placeholder of the handover page: it answers only a signed-in member, and tells the page how much
// of the module the person may see. The track list replaces it; the gate on the person stays.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ visibleUnitIds: vi.fn() }))
vi.mock('$lib/server/handover/access', () => ({ visibleUnitIds: h.visibleUnitIds }))

import { load } from './+page.server'

const run = (user: unknown) => (load as unknown as (e: unknown) => Promise<unknown>)({ locals: { auth: async () => (user ? { user } : null) } })

beforeEach(() => h.visibleUnitIds.mockReset())

describe('handover page load', () => {
  it('a member gets the scope as counts, never the unit ids', async () => {
    h.visibleUnitIds.mockResolvedValueOnce({ admin: false, unitIds: ['u1', 'u2'] })
    expect(await run({ id: 'alice', roles: ['member'] })).toEqual({ admin: false, unitCount: 2 })
    expect(h.visibleUnitIds).toHaveBeenCalledWith({ id: 'alice', roles: ['member'] })
  })

  it('an admin is told so', async () => {
    h.visibleUnitIds.mockResolvedValueOnce({ admin: true, unitIds: [] })
    expect(await run({ id: 'root', roles: ['it-admin', 'member'] })).toEqual({ admin: true, unitCount: 0 })
  })

  it.each([[null], [{ id: 'g', roles: ['guest'] }], [{ id: 'g', roles: [] }]])('%j is refused with 403 and nothing is read', async (user) => {
    await expect(run(user)).rejects.toMatchObject({ status: 403 })
    expect(h.visibleUnitIds).not.toHaveBeenCalled()
  })
})
