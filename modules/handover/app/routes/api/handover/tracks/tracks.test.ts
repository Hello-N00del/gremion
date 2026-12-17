// @vitest-environment node
// GET/POST /api/handover/tracks over the REAL service with a fake leaf client: a member lists what the leaf
// answers for their units, the install admin creates (roles resolved to their unit first), anyone else is 403,
// and a payload without a name is 422.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  client: { list: vi.fn(), create: vi.fn() },
  units: { alice: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'] } as Record<string, string[]>,
}))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.client }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { id: string; roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: h.units[u.id] ?? [] }) },
}))
vi.mock('$lib/server/handover/roster-reads', () => ({ allOffices: async () => [{ id: 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1', name: 'Vorsitz', orgUnitId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }] }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null }))

import { GET, POST } from './+server'

const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const alice = { id: 'alice', roles: ['member'] }
const root = { id: 'root', roles: ['it-admin', 'member'] }
const post = (user: unknown, body: unknown) =>
  POST({ locals: asUser(user), request: new Request('http://x.invalid', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }) } as never)

beforeEach(() => {
  h.client.list.mockReset()
  h.client.create.mockReset()
})

describe('GET /api/handover/tracks', () => {
  it('lists what the leaf answers for the units of the member', async () => {
    h.client.list.mockResolvedValueOnce([{ id: 't1', name: 'Vorstand' }])
    const res = await GET({ locals: asUser(alice) } as never)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: [{ id: 't1', name: 'Vorstand' }] })
    expect(h.client.list).toHaveBeenCalledWith('alice', { admin: false, unitIds: h.units.alice })
  })

  it.each([[null], [{ id: 'g', roles: ['guest'] }]])('%j is 403 and the leaf is not asked', async (user) => {
    const res = await GET({ locals: asUser(user) } as never)
    expect(res.status).toBe(403)
    expect(h.client.list).not.toHaveBeenCalled()
  })
})

describe('POST /api/handover/tracks', () => {
  it('by a non-admin is 403', async () => {
    const res = await post(alice, { name: 'Vorstand' })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expect(h.client.create).not.toHaveBeenCalled()
  })

  it('without a name is 422 invalid_input', async () => {
    for (const body of [{}, { description: 'x' }, { name: '' }, 'not json']) {
      const res = await post(root, body)
      expect(res.status, JSON.stringify(body)).toBe(422)
      expect(await res.json()).toMatchObject({ error: 'invalid_input' })
    }
    expect(h.client.create).not.toHaveBeenCalled()
  })

  it('by the admin creates the track with a role bound to the unit the kernel says it sits in, 201', async () => {
    h.client.create.mockResolvedValueOnce({ id: 't9', name: 'Kasse' })
    const res = await post(root, { name: 'Kasse', bindings: [{ kind: 'role', roleId: 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1' }] })
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ data: { id: 't9', name: 'Kasse' } })
    expect(h.client.create).toHaveBeenCalledWith('root', { admin: true, unitIds: [] }, {
      name: 'Kasse',
      bindings: [{ kind: 'role', roleId: 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1', resolvedOrgUnitId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],
    })
  })
})
