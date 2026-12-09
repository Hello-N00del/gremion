// @vitest-environment node
// GET/PATCH /api/handover/tracks/[id] over the REAL service with a fake leaf client. The point of the GET: a
// track the person cannot see answers 404 not_found, the same body as an id that does not exist, never 403.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({ client: { get: vi.fn(), update: vi.fn() } }))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.client }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: [] }) },
}))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null }))

import { GET, PATCH } from './+server'

const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const bob = { id: 'bob', roles: ['member'] }
const root = { id: 'root', roles: ['it-admin', 'member'] }
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const patch = (user: unknown, body: unknown) =>
  PATCH({ locals: asUser(user), params: { id: TRACK }, request: new Request('http://x.invalid', { method: 'PATCH', body: JSON.stringify(body) }) } as never)

beforeEach(() => {
  h.client.get.mockReset()
  h.client.update.mockReset()
})

describe('GET /api/handover/tracks/[id]', () => {
  it('a visible track is returned', async () => {
    h.client.get.mockResolvedValueOnce({ id: TRACK, name: 'Vorstand' })
    const res = await GET({ locals: asUser(bob), params: { id: TRACK } } as never)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { id: TRACK, name: 'Vorstand' } })
  })

  it('a track the person cannot see is 404 not_found, not 403, and the body is the one of an unknown id', async () => {
    h.client.get.mockRejectedValue(new HandoverServiceError(404, 'not_found'))
    const hidden = await GET({ locals: asUser(bob), params: { id: TRACK } } as never)
    const random = await GET({ locals: asUser(bob), params: { id: '0192f0c4-0000-7000-8000-0000000000ff' } } as never)
    expect(hidden.status).toBe(404)
    expect(await hidden.json()).toEqual({ error: 'not_found' })
    expect(random.status).toBe(404)
    expect(await random.json()).toEqual({ error: 'not_found' })
  })

  it('an id with a slash or a dot segment is 404 not_found like any unknown id, never a 500, and the leaf is not asked', async () => {
    for (const id of ['a/b', '..', 'a b', '%2e%2e']) {
      const res = await GET({ locals: asUser(bob), params: { id } } as never)
      expect(res.status, id).toBe(404)
      expect(await res.json()).toEqual({ error: 'not_found' })
    }
    expect(h.client.get).not.toHaveBeenCalled()
  })

  it('a leaf that is down is not read as "not found"', async () => {
    h.client.get.mockRejectedValueOnce(new HandoverServiceError(503, 'tenant_unavailable'))
    const res = await GET({ locals: asUser(bob), params: { id: TRACK } } as never)
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'tenant_unavailable' })
  })

  it('403 for a guest', async () => {
    expect((await GET({ locals: asUser({ id: 'g', roles: ['guest'] }), params: { id: TRACK } } as never)).status).toBe(403)
    expect(h.client.get).not.toHaveBeenCalled()
  })
})

describe('PATCH /api/handover/tracks/[id]', () => {
  it('is for the admin: a member is 403 and nothing is sent', async () => {
    const res = await patch(bob, { countersignRequired: true })
    expect(res.status).toBe(403)
    expect(h.client.update).not.toHaveBeenCalled()
  })

  it('the admin switches countersignature on', async () => {
    h.client.update.mockResolvedValueOnce({ id: TRACK, countersignRequired: true })
    const res = await patch(root, { countersignRequired: true })
    expect(res.status).toBe(200)
    expect(h.client.update).toHaveBeenCalledWith('root', { admin: true, unitIds: [] }, TRACK, { countersignRequired: true })
  })

  it('a text the leaf takes for a secret is 422 with its reason', async () => {
    h.client.update.mockRejectedValueOnce(new HandoverServiceError(422, 'looks_like_secret', { reason: 'password_label', field: 'description' }))
    const res = await patch(root, { description: 'Passwort: hunter2hunter2' })
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'looks_like_secret', reason: 'password_label', field: 'description' })
  })

  it('a field that is not editable is 422', async () => {
    const res = await patch(root, { key: 'x', createdBy: 'me' })
    expect(res.status).toBe(422)
    expect(h.client.update).not.toHaveBeenCalled()
  })
})
