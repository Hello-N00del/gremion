// A sign-in callback that fails a recoverable check (Auth.js InvalidCheck: the state / PKCE
// cookie is missing, expired, already used or unreadable on return) must send the visitor
// back to a fresh sign-in with a short notice. Left alone, Auth.js redirects to its own error
// page, which answers HTTP 500.
//
// These tests drive the REAL Auth.js handle (SvelteKitAuth wired in ../../../auth) through the
// recovery wrapper; only the tenant row and the env are stubbed.
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { format } from 'node:util'
import type { Handle, RequestEvent } from '@sveltejs/kit'
import { AccessDenied, InvalidCheck } from '@auth/core/errors'

const envMock: Record<string, string> = {}
vi.mock('$env/dynamic/private', () => ({ env: envMock }))
vi.mock('$lib/server/tenant/secrets', () => ({ resolveSecret: (ref: string) => `secret-for-${ref}` }))

import { withCallbackRecovery, authCallbackLogger } from './callback-recovery'

const ISSUER = 'https://kc.example.org/realms/tenant-a'
const tenant = {
  id: 'a', realmName: 'tenant-a', issuer: ISSUER,
  kcInternal: 'http://keycloak:8080/auth/realms/tenant-a', authExternalBase: ISSUER,
  authClientId: 'gremion-ui', authClientSecretRef: 'ui-a', audiences: ['gremion-ui'],
}
const ORIGIN = 'https://app.example.org'

function eventFor(path: string, cookie?: string): RequestEvent {
  const url = new URL(path, ORIGIN)
  const request = new Request(url, { headers: cookie ? { cookie } : {} })
  return { url, request, locals: { tenant, decodedPath: url.pathname }, getClientAddress: () => '127.0.0.1' } as unknown as RequestEvent
}

const resolve = vi.fn(async () => new Response('page', { status: 200 }))

async function run(event: RequestEvent): Promise<Response> {
  const { handle } = await import('../../../auth')
  return withCallbackRecovery(handle)({ event, resolve })
}

const locationOf = (res: Response) => new URL(res.headers.get('location') ?? '', ORIGIN)
const errorRedirect: Handle = async () =>
  new Response(null, { status: 302, headers: { location: '/auth/error?error=Configuration' } })

type Spy = { mock: { calls: unknown[][] } }
let warn: Spy
let error: Spy
/** Every line the given console spies received, formatted as the console would. */
const logged = (...spies: Spy[]): string[] => spies.flatMap((s) => s.mock.calls.map((c) => format(...c)))
beforeEach(() => {
  envMock.AUTH_SECRET = 'test-secret'
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
  resolve.mockClear()
})
afterEach(() => vi.restoreAllMocks())

describe('wiring', () => {
  test('hooks.server.ts runs the Auth.js handle inside the recovery wrapper, and auth.ts installs the logger', async () => {
    const { readFileSync } = await import('node:fs')
    const hooks = readFileSync(process.cwd() + '/src/hooks.server.ts', 'utf8')
    expect(hooks).toMatch(/export const authHandleUnlessExempt: Handle = withCallbackRecovery\(/)
    const auth = readFileSync(process.cwd() + '/src/auth.ts', 'utf8')
    expect(auth).toMatch(/logger: authCallbackLogger\(event\)/)
  })
})

describe('a failed sign-in callback restarts the sign-in', () => {
  test('callback without the state cookie redirects to /auth/login, not to the error page', async () => {
    const res = await run(eventFor('/auth/callback/keycloak?code=abc&state=def'))
    expect(res.status).toBe(302)
    expect(locationOf(res).pathname).toBe('/auth/login')
    expect(locationOf(res).searchParams.get('error')).toBe('callback')
  })

  test('a state cookie that cannot be read (wrong key, damaged) takes the same way', async () => {
    // The test origin is https, so the cookie the library reads is the __Secure- one.
    const res = await run(eventFor('/auth/callback/keycloak?code=abc&state=def', '__Secure-authjs.state=SECRETVALUE123'))
    expect(res.status).toBe(302)
    expect(locationOf(res).pathname).toBe('/auth/login')
    const lines = logged(warn)
    expect(lines.filter((l) => l.includes('kind=InvalidCheck'))).toHaveLength(1)
  })

  test('the check cookies are cleared, in the plain and the __Secure- form', async () => {
    const res = await run(eventFor('/auth/callback/keycloak?code=abc&state=def'))
    const cookies = res.headers.getSetCookie()
    for (const name of ['state', 'pkce.code_verifier', 'nonce']) {
      for (const prefix of ['', '__Secure-']) {
        const line = cookies.find((c) => c.startsWith(`${prefix}authjs.${name}=`))
        expect(line, `${prefix}authjs.${name}`).toBeDefined()
        expect(line).toMatch(/Max-Age=0/i)
        expect(line).toMatch(/Path=\//i)
      }
    }
    // The __Secure- form is only accepted by a browser with the Secure attribute.
    const prefixed = cookies.filter((c) => c.startsWith('__Secure-'))
    expect(prefixed).toHaveLength(3)
    for (const line of prefixed) expect(line).toMatch(/;\s*Secure/i)
  })

  test('the page the visitor wanted is carried along, a foreign target is not', async () => {
    const own = await run(eventFor('/auth/callback/keycloak?code=a&state=b', 'authjs.callback-url=' + encodeURIComponent(`${ORIGIN}/finance?tab=2`)))
    expect(locationOf(own).searchParams.get('callbackUrl')).toBe('/finance?tab=2')
    const foreign = await run(eventFor('/auth/callback/keycloak?code=a&state=b', 'authjs.callback-url=' + encodeURIComponent('https://evil.example/x')))
    expect(locationOf(foreign).origin).toBe(ORIGIN)
    expect(locationOf(foreign).searchParams.get('callbackUrl') ?? '/').toBe('/')
  })

  test('the error kind is logged once, with no cookie or code value', async () => {
    await run(eventFor('/auth/callback/keycloak?code=CODEVALUE&state=STATEVALUE', '__Secure-authjs.state=SECRETVALUE123'))
    // One line from our logger; the library's own error logging for the same failure is replaced.
    expect(logged(warn).filter((l) => l.includes('kind=InvalidCheck'))).toHaveLength(1)
    expect(error).not.toHaveBeenCalled()
    const lines = logged(warn, error)
    for (const l of lines) {
      expect(l).not.toContain('SECRETVALUE123')
      expect(l).not.toContain('CODEVALUE')
      expect(l).not.toContain('STATEVALUE')
    }
  })

  // The fixed outer text of InvalidCheck ("state value could not be parsed") hides why the check
  // failed. The wrapped reason is what tells "the cookie did not come back" (attributes, age,
  // host) from "the cookie came back but cannot be read" (a different secret), so it belongs in
  // the single log line; it carries no value of the request.
  test('a callback without the state cookie logs that the cookie was missing', async () => {
    await run(eventFor('/auth/callback/keycloak?code=CODEVALUE&state=STATEVALUE'))
    const lines = logged(warn).filter((l) => l.includes('kind=InvalidCheck'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('cookie was missing')
    expect(lines[0]).not.toContain('CODEVALUE')
    expect(lines[0]).not.toContain('STATEVALUE')
  })

  test('a state cookie that cannot be read logs a reason that differs from the missing one, still without values', async () => {
    await run(eventFor('/auth/callback/keycloak?code=CODEVALUE&state=STATEVALUE', '__Secure-authjs.state=SECRETVALUE123'))
    const lines = logged(warn).filter((l) => l.includes('kind=InvalidCheck'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/cause=\S/)
    expect(lines[0]).not.toContain('cookie was missing')
    for (const v of ['SECRETVALUE123', 'CODEVALUE', 'STATEVALUE']) expect(lines[0]).not.toContain(v)
  })

  test('the logged reason is one bounded line', async () => {
    const event = eventFor('/auth/callback/keycloak?code=a&state=b')
    const long = new InvalidCheck('outer', { cause: new Error('first line\n' + 'x'.repeat(500)) })
    ;(authCallbackLogger(event) as { error?: (e: Error) => void }).error?.(long)
    const lines = logged(warn)
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toContain('\n')
    expect(lines[0].length).toBeLessThan(300)
  })

  test('other auth paths are left alone', async () => {
    // A recoverable kind raised outside the callback route must not turn into a restart.
    const event = eventFor('/auth/signin/keycloak')
    ;(authCallbackLogger(event) as { error?: (e: Error) => void }).error?.(new InvalidCheck('x'))
    const res = await withCallbackRecovery(errorRedirect)({ event, resolve })
    expect(res.headers.get('location')).toBe('/auth/error?error=Configuration')
    expect(res.headers.getSetCookie().some((c) => /Max-Age=0/i.test(c))).toBe(false)
  })

  test('a refusal by the identity provider (AccessDenied) is not turned into a restart', async () => {
    const event = eventFor('/auth/callback/keycloak?code=a&state=b')
    ;(authCallbackLogger(event) as { error?: (e: Error) => void }).error?.(new AccessDenied('denied'))
    const res = await withCallbackRecovery(errorRedirect)({ event, resolve })
    expect(res.headers.get('location')).toBe('/auth/error?error=Configuration')
  })

  // The wrapped failure is the only place the real cause of a server-side fault is recorded: the
  // error's own message is just a pointer to the library docs. It must reach the log on the
  // callback route (where the visitor is restarted) and on every other auth route.
  type WrapError = new (cause: Error, details?: object) => Error
  test.each([
    ['OAuthCallbackError', '/auth/callback/keycloak?code=a&state=b'],
    ['CallbackRouteError', '/auth/callback/keycloak?code=a&state=b'],
    ['CallbackRouteError', '/auth/signin/keycloak'],
  ] as const)('%s on %s keeps the root cause (message and stack) in the log', async (kind, path) => {
    const errors = await import('@auth/core/errors')
    const failure = new Error('token endpoint answered 500 ROOTCAUSE')
    const Ctor = (kind === 'OAuthCallbackError' ? errors.OAuthCallbackError : errors.CallbackRouteError) as unknown as WrapError
    const event = eventFor(path)
    ;(authCallbackLogger(event) as { error?: (e: Error) => void }).error?.(new Ctor(failure, { provider: 'keycloak' }))
    const lines = logged(warn, error)
    expect(lines.some((l) => l.includes(`[auth][error] ${kind}:`))).toBe(true)
    expect(lines.some((l) => l.includes('ROOTCAUSE'))).toBe(true)
    const restarted = (await withCallbackRecovery(errorRedirect)({ event, resolve })).headers.get('location')
    const onCallback = path.startsWith('/auth/callback/')
    expect(restarted?.startsWith(onCallback ? '/auth/login' : '/auth/error')).toBe(true)
  })

  test('the logger marks only its own request', async () => {
    const mine = eventFor('/auth/callback/keycloak?code=a&state=b')
    const other = eventFor('/auth/callback/keycloak?code=a&state=b')
    ;(authCallbackLogger(mine) as { error?: (e: Error) => void }).error?.(new InvalidCheck('x'))
    expect((await withCallbackRecovery(errorRedirect)({ event: mine, resolve })).headers.get('location')).toContain('/auth/login')
    expect((await withCallbackRecovery(errorRedirect)({ event: other, resolve })).headers.get('location')).toBe('/auth/error?error=Configuration')
  })
})
