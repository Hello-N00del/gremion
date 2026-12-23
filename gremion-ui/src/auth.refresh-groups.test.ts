// A token refresh restates the groups as the new token carries them (user management, U5): a refreshed access token with no
// groups claim leaves the session with no groups, not with the list of the previous token.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

const envMock: Record<string, string> = {}
vi.mock('$env/dynamic/private', () => ({ env: envMock }))
vi.mock('$lib/server/tenant/secrets', () => ({ resolveSecret: (ref: string) => `secret-for-${ref}` }))

const tenant = {
  id: 'tenant-a', slug: 'tenant-a', issuer: 'https://kc.example.org/realms/tenant-a',
  kcInternal: 'http://keycloak:8080/auth/realms/tenant-a',
  authExternalBase: 'https://kc.example.org/realms/tenant-a',
  authClientId: 'gremion-ui', authClientSecretRef: 'ui-a', config: {},
} as unknown as TenantContext

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
/** An unsigned access token with the claims the decoder reads (the decoder checks no signature). */
const accessToken = (claims: Record<string, unknown>) => `${b64({ alg: 'none' })}.${b64({ sub: '0192f3e0-1a2b-7c3d-8e4f-0123456789a1', iss: tenant.issuer, realm_access: { roles: ['member'] }, ...claims })}.`

async function refresh(token: Record<string, unknown>, newAccess: string) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, headers: new Headers(), text: async () => '', json: async () => ({ access_token: newAccess, expires_in: 300, refresh_token: 'rt2' }) }))
  const { __jwtCallbackForTests } = await import('./auth')
  return (await runWithTenant(tenant, () => __jwtCallbackForTests({ token, account: null, profile: {} } as never))) as Record<string, unknown>
}

describe('jwtCallback refresh restates the groups', () => {
  beforeEach(() => { envMock.AUTH_SECRET = 'test-secret' })
  afterEach(() => { vi.unstubAllGlobals() })

  const stale = () => ({ refreshToken: 'RT', accessToken: 'AT', accessTokenExpires: Date.now() - 1000, groups: ['admin', 'ref-finanzen'], roles: ['member'] })

  it('a refreshed token with no groups claim leaves the stored groups empty', async () => {
    const out = await refresh(stale(), accessToken({}))
    expect(out.error).toBeUndefined()
    expect(out.groups).toEqual([])
  })

  it('a refreshed token with a groups claim of none leaves them empty too', async () => {
    const out = await refresh(stale(), accessToken({ groups: [] }))
    expect(out.groups).toEqual([])
  })

  it('a refreshed token that names groups replaces the stored list', async () => {
    const out = await refresh(stale(), accessToken({ groups: ['ref-finanzen-kv'] }))
    expect(out.groups).toEqual(['ref-finanzen-kv'])
  })
})
