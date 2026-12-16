// @vitest-environment node
// PUT /api/handover/tracks/[id]/bindings over the REAL service with a fake leaf client: admin only, a role is
// sent with the unit the kernel says it sits in, an unknown role never reaches the leaf, a duplicate is 409.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const ROLE = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'
const UNIT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'

const h = vi.hoisted(() => ({ client: { setBindings: vi.fn() }, kernelRoles: [] as Array<{ id: string; org_unit_id: string }> }))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.client }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: [] }) },
}))
vi.mock('$lib/server/handover/roster-reads', () => ({ allOffices: async () => h.kernelRoles.map((r) => ({ id: r.id, name: 'Amt', orgUnitId: r.org_unit_id })) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null }))

import { PUT } from './+server'

const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const bob = { id: 'bob', roles: ['member'] }
const root = { id: 'root', roles: ['it-admin', 'member'] }
const put = (user: unknown, body: unknown) =>
  PUT({ locals: asUser(user), params: { id: TRACK }, request: new Request('http://x.invalid', { method: 'PUT', body: JSON.stringify(body) }) } as never)

beforeEach(() => {
  h.client.setBindings.mockReset()
  h.kernelRoles = [{ id: ROLE, org_unit_id: UNIT }]
})

describe('PUT /api/handover/tracks/[id]/bindings', () => {
  it('a member is 403', async () => {
    expect((await put(bob, { bindings: [] })).status).toBe(403)
    expect(h.client.setBindings).not.toHaveBeenCalled()
  })

  it('the admin binds a role, sent with the unit it sits in', async () => {
    h.client.setBindings.mockResolvedValueOnce({ id: TRACK })
    const res = await put(root, { bindings: [{ kind: 'role', roleId: ROLE }] })
    expect(res.status).toBe(200)
    expect(h.client.setBindings).toHaveBeenCalledWith('root', { admin: true, unitIds: [] }, TRACK, [{ kind: 'role', roleId: ROLE, resolvedOrgUnitId: UNIT }])
  })

  it('a role the kernel does not know is 422 unknown_role and the leaf is not called', async () => {
    h.kernelRoles = []
    const res = await put(root, { bindings: [{ kind: 'role', roleId: ROLE }] })
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'unknown_role', roleId: ROLE })
    expect(h.client.setBindings).not.toHaveBeenCalled()
  })

  it('a duplicate binding is 409 binding_exists', async () => {
    h.client.setBindings.mockRejectedValueOnce(new HandoverServiceError(409, 'binding_exists'))
    const res = await put(root, { bindings: [{ kind: 'role', roleId: ROLE }, { kind: 'role', roleId: ROLE }] })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'binding_exists' })
  })

  it('a payload that is no list of bindings is 422', async () => {
    for (const body of [{}, { bindings: 'x' }, { bindings: [{ kind: 'team' }] }]) {
      expect((await put(root, body)).status, JSON.stringify(body)).toBe(422)
    }
  })
})
