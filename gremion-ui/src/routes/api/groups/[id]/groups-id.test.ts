// @vitest-environment node
// F1-FIX-01-K (H03): /api/groups/[id] must never forward a non-uuid id to the
// Keycloak realm-admin API. SvelteKit hands the handler the DECODED param, so
// `..%2Fclients` arrives as `../clients`.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const kc = {
  getGroup: vi.fn(),
  updateGroup: vi.fn(),
  deleteGroup: vi.fn(),
}
// The route branches on `instanceof KcAdminError`, so the mocked module must
// export a class of its own; the test throws instances of that same class.
const { KcAdminError } = vi.hoisted(() => {
  class KcAdminError extends Error {
    constructor(readonly status: number, body: string) {
      super(`Keycloak Admin API error: ${status} ${body}`)
      this.name = 'KcAdminError'
    }
  }
  return { KcAdminError }
})
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClient: () => kc,
  KcAdminError,
}))
vi.mock('$lib/auth', () => ({
  hasRole: vi.fn(() => true),
  Role: { Guest: 'guest', Member: 'member', CouncilAdmin: 'council-admin', ITAdmin: 'it-admin' },
}))

import { GET, PATCH, DELETE } from './+server'

const UUID = '3f2c1d0e-1a2b-4c3d-8e9f-0a1b2c3d4e5f'
const admin = { id: 'u-admin', roles: ['council-admin', 'it-admin'], groups: [], loa: 1, authTime: 0 }
const signedInAgo = (seconds: number) => ({ ...admin, signInAt: Math.floor(Date.now() / 1000) - seconds })
const locals = {
  tenant: { id: 'default' },
  user: signedInAgo(5),
  auth: async () => ({ user: admin }),
}
const patchReq = () =>
  new Request('http://localhost/api/groups/x', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'renamed' }),
  })

const BAD_IDS = ['../clients/x/client-secret', '..', '.', '..%2Fclients', 'a/b', '', '3f2c1d0e-1a2b-4c3d-8e9f-0a1b2c3d4e5f/../x']

beforeEach(() => {
  kc.getGroup.mockReset().mockResolvedValue({ id: UUID, name: 'g', path: '/g' })
  kc.updateGroup.mockReset().mockResolvedValue(undefined)
  kc.deleteGroup.mockReset().mockResolvedValue(undefined)
})

describe('api/groups/[id] id validation', () => {
  it.each(BAD_IDS)('GET %j answers 404 and makes no Keycloak admin call', async (id) => {
    // @ts-expect-error partial event
    const res = await GET({ params: { id }, locals })
    expect(res.status).toBe(404)
    expect(kc.getGroup).not.toHaveBeenCalled()
  })

  it.each(BAD_IDS)('PATCH %j answers 404 and makes no Keycloak admin call', async (id) => {
    // @ts-expect-error partial event
    const res = await PATCH({ params: { id }, locals, request: patchReq() })
    expect(res.status).toBe(404)
    expect(kc.updateGroup).not.toHaveBeenCalled()
  })

  it.each(BAD_IDS)('DELETE %j answers 404 and makes no Keycloak admin call', async (id) => {
    // @ts-expect-error partial event
    const res = await DELETE({ params: { id }, locals })
    expect(res.status).toBe(404)
    expect(kc.deleteGroup).not.toHaveBeenCalled()
  })

  it('a valid uuid still reaches Keycloak', async () => {
    // @ts-expect-error partial event
    const get = await GET({ params: { id: UUID }, locals })
    expect(get.status).toBe(200)
    expect(kc.getGroup).toHaveBeenCalledWith(UUID)
    // @ts-expect-error partial event
    const patch = await PATCH({ params: { id: UUID }, locals, request: patchReq() })
    expect(patch.status).toBe(200)
    expect(kc.updateGroup).toHaveBeenCalledWith(UUID, { name: 'renamed' })
    // @ts-expect-error partial event
    const del = await DELETE({ params: { id: UUID }, locals })
    expect(del.status).toBe(200)
    expect(kc.deleteGroup).toHaveBeenCalledWith(UUID)
  })

  it('GET: kc.getGroup rejecting KcAdminError(404) answers 404 Gruppe nicht gefunden', async () => {
    kc.getGroup.mockRejectedValueOnce(new KcAdminError(404, 'x'))
    // @ts-expect-error partial event
    const res = await GET({ params: { id: UUID }, locals })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ success: false, error: 'Gruppe nicht gefunden' })
  })

  it('GET: a KcAdminError(500) whose body mentions 404 is rethrown, not turned into a 404', async () => {
    const upstream = new KcAdminError(500, '{"error":"upstream /groups/404 failed"}')
    kc.getGroup.mockRejectedValueOnce(upstream)
    // @ts-expect-error partial event
    await expect(GET({ params: { id: UUID }, locals })).rejects.toBe(upstream)
  })

  it('GET: the old "Group not found" string no longer maps to a 404 (status is the only signal)', async () => {
    const plain = new Error('Group not found')
    kc.getGroup.mockRejectedValueOnce(plain)
    // @ts-expect-error partial event
    await expect(GET({ params: { id: UUID }, locals })).rejects.toBe(plain)
  })

  it('the role check still runs first: a non-admin gets 403, not a 404 oracle', async () => {
    const guest = { ...locals, auth: async () => ({ user: { id: 'u', roles: [], groups: [] } }) }
    const { hasRole } = await import('$lib/auth')
    vi.mocked(hasRole).mockReturnValueOnce(false)
    // @ts-expect-error partial event
    const res = await GET({ params: { id: '..' }, locals: guest })
    expect(res.status).toBe(403)
  })
})

describe('DELETE api/groups/[id] asks for a recent sign-in', () => {
  const run = (user: unknown) =>
    // @ts-expect-error partial event
    DELETE({ params: { id: UUID }, locals: { ...locals, user } })

  it.each([
    ['an old sign-in', signedInAgo(900)],
    ['no sign-in time', admin],
    ['a stale level-2 step-up', { ...admin, loa: 2, authTime: Math.floor(Date.now() / 1000) - 900 }],
  ])('%s answers 403 SIGN_IN_AGAIN and makes no Keycloak call', async (_name, user) => {
    const res = await run(user)
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe('SIGN_IN_AGAIN')
    expect(kc.deleteGroup).not.toHaveBeenCalled()
  })

  it.each([
    ['a recent sign-in', signedInAgo(5)],
    ['a fresh level-2 step-up', { ...admin, loa: 2, authTime: Math.floor(Date.now() / 1000) - 5 }],
  ])('%s deletes the group', async (_name, user) => {
    const res = await run(user)
    expect(res.status).toBe(200)
    expect(kc.deleteGroup).toHaveBeenCalledWith(UUID)
  })

  it('the right check still comes first: without the right there is no sign-in prompt', async () => {
    const { hasRole } = await import('$lib/auth')
    vi.mocked(hasRole).mockReturnValueOnce(false)
    const res = await run(signedInAgo(900))
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBeUndefined()
  })
})
