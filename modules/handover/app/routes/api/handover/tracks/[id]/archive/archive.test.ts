// @vitest-environment node
// POST /api/handover/tracks/[id]/archive over the REAL service with a fake leaf client: the install admin only
// (403 for anyone else, the leaf is not asked), an id that is no track or no guid is 404.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'

const h = vi.hoisted(() => ({ client: { archive: vi.fn() } }))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.client }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: ['u1'] }) },
}))
vi.mock('$lib/server/db', () => ({ getDb: () => Object.assign(async () => [], {}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null }))

import { POST } from './+server'

const signedIn = (user: unknown) => (user ? { ...(user as object), signInAt: Math.floor(Date.now() / 1000) } : null)
const asUser = (user: unknown) => ({ user: signedIn(user), auth: async () => (user ? { user } : null) })
const bob = { id: 'bob', roles: ['member'] }
const root = { id: 'root', roles: ['it-admin', 'member'] }
const post = (user: unknown, id = TRACK) =>
  POST({ locals: asUser(user), params: { id }, request: new Request('http://x.invalid', { method: 'POST' }) } as never)

beforeEach(() => h.client.archive.mockReset())

describe('POST /api/handover/tracks/[id]/archive', () => {
  it.each([[null], [{ id: 'g', roles: ['guest'] }]])('%j is 403 and the leaf is not asked', async (user) => {
    expect((await post(user)).status).toBe(403)
    expect(h.client.archive).not.toHaveBeenCalled()
  })

  it('a member is 403 for any id, existing or not: the answer tells nothing about the id', async () => {
    for (const id of [TRACK, '0192f0c4-0000-7000-8000-0000000000ff', 'a/b']) {
      expect((await post(bob, id)).status, id).toBe(403)
    }
    expect(h.client.archive).not.toHaveBeenCalled()
  })

  it('the admin archives the track', async () => {
    h.client.archive.mockResolvedValueOnce({ id: TRACK, archivedAt: '2027-01-01T00:00:00.000Z' })
    const res = await post(root)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { id: TRACK, archivedAt: '2027-01-01T00:00:00.000Z' } })
    expect(h.client.archive).toHaveBeenCalledWith('root', { admin: true, unitIds: [] }, TRACK)
  })

  it('an unknown track is 404 not_found; an id that is no guid is 404 and never reaches the leaf', async () => {
    h.client.archive.mockRejectedValueOnce(new HandoverServiceError(404, 'not_found'))
    expect((await post(root, '0192f0c4-0000-7000-8000-0000000000ff')).status).toBe(404)
    h.client.archive.mockClear()
    const res = await post(root, 'a/b')
    expect(res.status).toBe(404)
    expect(h.client.archive).not.toHaveBeenCalled()
  })

  it('an unreachable leaf is a 503 handover_unavailable, not a 500', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.client.archive.mockRejectedValueOnce(new TypeError('fetch failed'))
    const res = await post(root)
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'handover_unavailable' })
  })
})
