// user.signInAt: the Keycloak `auth_time` claim of the current sign-in, and nothing else.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

const envMock: Record<string, string> = {}
vi.mock('$env/dynamic/private', () => ({ env: envMock }))
vi.mock('$lib/server/tenant/secrets', () => ({ resolveSecret: (ref: string) => `secret-for-${ref}` }))

const b64 = (obj: unknown): string => Buffer.from(JSON.stringify(obj), 'utf-8').toString('base64url')
const jwt = (claims: Record<string, unknown>): string =>
  `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ sub: 'kc-uuid', realm_access: { roles: ['member'] }, groups: [], ...claims })}.sig`

type Token = Record<string, unknown>
const inOneHour = () => Math.floor(Date.now() / 1000) + 3600

async function login(claims: Record<string, unknown>, prior: Token = {}, idClaims?: Record<string, unknown>): Promise<Token> {
  const { __jwtCallbackForTests } = await import('./auth')
  return (await __jwtCallbackForTests({
    token: prior,
    account: { access_token: jwt(claims), id_token: idClaims ? jwt(idClaims) : undefined, expires_at: inOneHour() },
    profile: {},
  } as never)) as Token
}

async function sessionUser(token: Token) {
  const { __sessionCallbackForTests } = await import('./auth')
  const session = (await __sessionCallbackForTests({ session: { user: {} }, token } as never)) as unknown as {
    user: { signInAt?: number; authTime: number }
  }
  return session.user
}

beforeEach(() => { envMock.AUTH_SECRET = 'test-secret' })
afterEach(() => { vi.unstubAllGlobals() })

describe('user.signInAt', () => {
  it('is the auth_time claim of the access token', async () => {
    const user = await sessionUser(await login({ auth_time: 1_700_000_000 }))
    expect(user.signInAt).toBe(1_700_000_000)
  })

  it('falls back to the id token when only that one carries the claim', async () => {
    const user = await sessionUser(await login({}, {}, { auth_time: 1_700_000_001 }))
    expect(user.signInAt).toBe(1_700_000_001)
  })

  it('is absent when no token carries the claim, also at level 2 (authTime is then the server time)', async () => {
    const user = await sessionUser(await login({ acr: 'loa2' }))
    expect(user.signInAt).toBeUndefined()
    expect(user.authTime).toBeGreaterThan(0)
  })

  it('a new sign-in without the claim does not keep an earlier value', async () => {
    const first = await login({ auth_time: 1_700_000_000 })
    const again = await login({}, first)
    expect((await sessionUser(again)).signInAt).toBeUndefined()
  })

  it('a token refresh keeps the value of the sign-in, whatever the new access token says', async () => {
    const tenant = {
      id: 'a', slug: 'a', issuer: 'https://kc.example.org/realms/a', kcInternal: 'http://keycloak:8080/auth/realms/a',
      authExternalBase: 'https://kc.example.org/realms/a', authClientId: 'gremion-ui', authClientSecretRef: 'ui-a', config: {},
    } as unknown as TenantContext
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ access_token: jwt({ auth_time: 1_700_009_999 }), expires_in: 300 }))))
    const prior = { ...(await login({ auth_time: 1_700_000_000 })), accessTokenExpires: 0, refreshToken: 'r' }
    const { __jwtCallbackForTests } = await import('./auth')
    const refreshed = (await runWithTenant(tenant, async () =>
      __jwtCallbackForTests({ token: prior, account: null, profile: {} } as never))) as Token
    expect(refreshed.error).toBeUndefined()
    expect((await sessionUser(refreshed)).signInAt).toBe(1_700_000_000)
  })
})
