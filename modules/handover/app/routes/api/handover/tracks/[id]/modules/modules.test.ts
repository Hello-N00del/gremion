// @vitest-environment node
// PUT /api/handover/tracks/[id]/modules over the REAL service with a fake leaf client: the install admin only,
// the selection is a list of module ids, a payload that is not one is 422, an unknown track is 404.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'

const h = vi.hoisted(() => ({ client: { setModules: vi.fn() } }))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.client }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: ['u1'] }) },
}))
vi.mock('$lib/server/db', () => ({ getDb: () => Object.assign(async () => [], {}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null }))

import { PUT } from './+server'

const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const bob = { id: 'bob', roles: ['member'] }
const root = { id: 'root', roles: ['it-admin', 'member'] }
const put = (user: unknown, body: unknown, id = TRACK) =>
  PUT({ locals: asUser(user), params: { id }, request: new Request('http://x.invalid', { method: 'PUT', body: JSON.stringify(body) }) } as never)

beforeEach(() => h.client.setModules.mockReset())

describe('PUT /api/handover/tracks/[id]/modules', () => {
  it('a member is 403 for any id and the leaf is not asked', async () => {
    for (const id of [TRACK, '0192f0c4-0000-7000-8000-0000000000ff', 'a/b']) {
      expect((await put(bob, { modules: ['board'] }, id)).status, id).toBe(403)
    }
    expect(h.client.setModules).not.toHaveBeenCalled()
  })

  it('the admin sets the contribution selection', async () => {
    h.client.setModules.mockResolvedValueOnce({ id: TRACK, modules: ['board', 'minutes'] })
    const res = await put(root, { modules: ['board', 'minutes'] })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { id: TRACK, modules: ['board', 'minutes'] } })
    expect(h.client.setModules).toHaveBeenCalledWith('root', { admin: true, unitIds: [] }, TRACK, ['board', 'minutes'])
  })

  it('an empty selection is allowed (a track without contributions)', async () => {
    h.client.setModules.mockResolvedValueOnce({ id: TRACK, modules: [] })
    expect((await put(root, { modules: [] })).status).toBe(200)
  })

  it('a payload that is no list of module ids is 422 and the leaf is not asked', async () => {
    for (const body of [{}, { modules: 'board' }, { modules: [1] }, { modules: ['board'], extra: 1 }, null]) {
      expect((await put(root, body)).status, JSON.stringify(body)).toBe(422)
    }
    expect(h.client.setModules).not.toHaveBeenCalled()
  })

  it('an unknown track is 404 and an id that is no guid never reaches the leaf', async () => {
    h.client.setModules.mockRejectedValueOnce(new HandoverServiceError(404, 'not_found'))
    expect((await put(root, { modules: [] }, '0192f0c4-0000-7000-8000-0000000000ff')).status).toBe(404)
    h.client.setModules.mockClear()
    expect((await put(root, { modules: [] }, 'a/b')).status).toBe(404)
    expect(h.client.setModules).not.toHaveBeenCalled()
  })

  it('an archived track is 409 track_archived (the leaf decides)', async () => {
    h.client.setModules.mockRejectedValueOnce(new HandoverServiceError(409, 'track_archived'))
    const res = await put(root, { modules: ['board'] })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'track_archived' })
  })
})
