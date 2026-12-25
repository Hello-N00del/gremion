// The invite methods of the Keycloak admin client (user management, U14): each call's path, query and body, and that no error, error name or
// log line carries an address, a name or Keycloak's own text.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/tenant/secrets', () => ({ resolveSecret: (ref: string) => `secret-for-${ref}` }))

import { KcAdminError, KcInviteError, KcUserExistsError, KeycloakAdminClient } from './keycloak-admin'

interface Seen {
  method: string
  path: string
  query: string
  body: unknown
}

const ADDRESS = 'someone.private@example.org'
const NEUTRAL = /^[a-z][a-z0-9]{3}-[a-z0-9]{4}$/
const NAME = 'Privatename'
const ID = '00000000-0000-7000-8000-000000000001'

/** One scripted answer per call, recorded with the request that provoked it. */
function clientWith(answers: Array<Response | Error>) {
  const seen: Seen[] = []
  const queue = [...answers]
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.pathname.endsWith('/protocol/openid-connect/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 300 }), { status: 200 })
      seen.push({ method: init?.method ?? 'GET', path: url.pathname.replace(/^.*\/admin\/realms\/[^/]+/, ''), query: url.search, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
      const next = queue.shift()
      if (next === undefined) throw new Error('no scripted answer left')
      if (next instanceof Error) throw next
      return next
    }),
  )
  return { kc: new KeycloakAdminClient('http://keycloak:8080/auth', 'realm-x', 'gremion-admin', 'secret'), seen }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const user = (email: string, extra: Record<string, unknown> = {}) => ({ id: ID, username: 'u', email, firstName: 'F', lastName: 'L', enabled: true, emailVerified: false, ...extra })

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Whatever an error exposes: name, message, status, code, stack. */
const surface = (err: unknown) => JSON.stringify([err instanceof Error ? [err.name, err.message, err.stack ?? ''] : String(err), (err as { status?: unknown }).status, (err as { code?: unknown }).code, (err as { cause?: unknown }).cause === undefined])

describe('executeActionsEmail', () => {
  it('without options sends exactly the request it always sent', async () => {
    const { kc, seen } = clientWith([new Response(null, { status: 204 })])
    await kc.executeActionsEmail(ID, ['UPDATE_PASSWORD'])
    expect(seen).toEqual([{ method: 'PUT', path: `/users/${ID}/execute-actions-email`, query: '', body: ['UPDATE_PASSWORD'] }])
  })

  it('with the lifespan, the client and a redirect address sends them as the query, in that order', async () => {
    const { kc, seen } = clientWith([new Response(null, { status: 204 })])
    await kc.executeActionsEmail(ID, ['UPDATE_PASSWORD'], { lifespanSeconds: 259200, clientId: 'gremion-ui', redirectUri: 'https://example.org/' })
    expect(seen[0]!.query).toBe('?lifespan=259200&client_id=gremion-ui&redirect_uri=https%3A%2F%2Fexample.org%2F')
    expect(seen[0]!.body).toEqual(['UPDATE_PASSWORD'])
  })

  it.each([
    ['http://example.org/'],
    ['https://user:secret@example.org/'],
    ['https://user@example.org/'],
    ['javascript:alert(1)'],
    ['not an address'],
    ['https://example.org/#frag'],
  ])('refuses the redirect address %s before any request', async (redirectUri) => {
    const { kc, seen } = clientWith([])
    const err = await kc.executeActionsEmail(ID, ['UPDATE_PASSWORD'], { clientId: 'gremion-ui', redirectUri }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(KcInviteError)
    expect((err as KcInviteError).code).toBe('redirect_uri_invalid')
    expect(seen).toEqual([])
  })

  it('refuses a redirect address without a client id', async () => {
    const { kc } = clientWith([])
    await expect(kc.executeActionsEmail(ID, ['UPDATE_PASSWORD'], { redirectUri: 'https://example.org/' })).rejects.toMatchObject({ code: 'redirect_uri_invalid' })
  })

  it('a refusal carries the status and not Keycloak text', async () => {
    const { kc } = clientWith([new Response(`{"errorMessage":"mail to ${ADDRESS} failed for ${NAME}"}`, { status: 500 })])
    const err = await kc.executeActionsEmail(ID, ['UPDATE_PASSWORD'], { lifespanSeconds: 60 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(KcAdminError)
    expect((err as KcAdminError).status).toBe(500)
    expect(surface(err)).not.toContain(ADDRESS)
    expect(surface(err)).not.toContain(NAME)
  })
})

describe('findUserByEmail', () => {
  it('asks for the address, exact, and answers the account', async () => {
    const { kc, seen } = clientWith([json([user(ADDRESS)])])
    const found = await kc.findUserByEmail(` ${ADDRESS.toUpperCase()} `)
    expect(found?.id).toBe(ID)
    expect(seen[0]).toMatchObject({ method: 'GET', path: '/users', query: `?email=${encodeURIComponent(ADDRESS)}&exact=true` })
  })

  it('answers null for none', async () => {
    const { kc } = clientWith([json([])])
    expect(await kc.findUserByEmail(ADDRESS)).toBeNull()
  })

  it('does not trust the server to be exact: a near match is none', async () => {
    const { kc } = clientWith([json([user('someone.private@example.org.evil'), user('x' + ADDRESS)])])
    expect(await kc.findUserByEmail(ADDRESS)).toBeNull()
  })

  it('compares in lower case again', async () => {
    const { kc } = clientWith([json([user('Someone.Private@Example.ORG')])])
    expect((await kc.findUserByEmail(ADDRESS))?.id).toBe(ID)
  })

  it('more than one account for the address is an error with a code, never the first one', async () => {
    const { kc } = clientWith([json([user(ADDRESS), user(ADDRESS.toUpperCase(), { id: 'other' })])])
    const err = await kc.findUserByEmail(ADDRESS).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(KcInviteError)
    expect((err as KcInviteError).code).toBe('ambiguous_email')
    expect(surface(err)).not.toContain(ADDRESS)
  })

  it('an answer that is not a list is an error, not "none"', async () => {
    const { kc } = clientWith([json({ error: 'x' })])
    await expect(kc.findUserByEmail(ADDRESS)).rejects.toMatchObject({ code: 'unexpected_response' })
  })

  it('a failing read is an error without the address', async () => {
    const { kc } = clientWith([new Response(`user ${ADDRESS}`, { status: 503 })])
    const err = await kc.findUserByEmail(ADDRESS).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(KcAdminError)
    expect(surface(err)).not.toContain(ADDRESS)
  })
})

describe('createInvitedUser', () => {
  const input = { email: ADDRESS.toUpperCase(), firstName: NAME, lastName: 'Surname', locale: 'de' as const, requiredActions: ['UPDATE_PASSWORD', 'CONFIGURE_TOTP'] }

  const created = () => new Response(null, { status: 201, headers: { Location: `http://keycloak:8080/auth/admin/realms/realm-x/users/${ID}` } })
  const nameClash = () => new Response('{"errorMessage":"User exists with same username"}', { status: 409 })
  const usernameOf = (call: Seen) => (call.body as { username: string }).username

  it('posts the user with a neutral username, the locale attribute and the actions, and takes the id from the Location header', async () => {
    const { kc, seen } = clientWith([created()])
    expect(await kc.createInvitedUser(input)).toBe(ID)
    expect(usernameOf(seen[0]!)).toMatch(NEUTRAL)
    for (const part of ['someone', 'private', 'example', NAME.toLowerCase()]) expect(usernameOf(seen[0]!)).not.toContain(part)
    expect(seen[0]).toEqual({
      method: 'POST',
      path: '/users',
      query: '',
      body: {
        username: expect.any(String),
        email: ADDRESS,
        firstName: NAME,
        lastName: 'Surname',
        enabled: true,
        emailVerified: false,
        requiredActions: ['UPDATE_PASSWORD', 'CONFIGURE_TOTP'],
        attributes: { locale: ['de'] },
      },
    })
  })

  it('a created user whose answer carries no id is an error', async () => {
    const { kc } = clientWith([new Response(null, { status: 201 })])
    await expect(kc.createInvitedUser(input)).rejects.toMatchObject({ code: 'no_user_id' })
  })

  it('a 409 for the address is user_exists, with no Keycloak text', async () => {
    const { kc, seen } = clientWith([new Response(`{"errorMessage":"User exists with same email ${ADDRESS}"}`, { status: 409 })])
    const err = await kc.createInvitedUser(input).catch((e: unknown) => e)
    expect(seen.map((c) => c.method)).toEqual(['POST']) // a second invitation of one address: no second try, no second account
    expect(err).toBeInstanceOf(KcUserExistsError)
    expect(err).toBeInstanceOf(KcAdminError)
    expect((err as KcUserExistsError).code).toBe('user_exists')
    expect((err as KcUserExistsError).status).toBe(409)
    expect(surface(err)).not.toContain(ADDRESS)
  })

  it('a username clash while an account holds the address is user_exists too (Keycloak names the username first)', async () => {
    const { kc } = clientWith([new Response('{"errorMessage":"User exists with same username"}', { status: 409 }), json([user(ADDRESS)])])
    await expect(kc.createInvitedUser(input)).rejects.toMatchObject({ code: 'user_exists' })
  })

  it('a username that another account holds is drawn again', async () => {
    const { kc, seen } = clientWith([nameClash(), json([]), created()])
    expect(await kc.createInvitedUser(input)).toBe(ID)
    expect(seen.map((c) => c.method)).toEqual(['POST', 'GET', 'POST'])
    expect(usernameOf(seen[2]!)).toMatch(NEUTRAL)
    expect(usernameOf(seen[2]!)).not.toBe(usernameOf(seen[0]!))
  })

  it('when every drawn name is held it is username_taken, after five tries', async () => {
    const { kc, seen } = clientWith(Array.from({ length: 5 }, () => [nameClash(), json([])]).flat())
    await expect(kc.createInvitedUser(input)).rejects.toMatchObject({ code: 'username_taken', status: 409 })
    expect(seen.filter((c) => c.method === 'POST')).toHaveLength(5)
  })

  it('any other refusal is a KcAdminError with the status and no text', async () => {
    const { kc } = clientWith([new Response(`bad ${ADDRESS} ${NAME}`, { status: 400 })])
    const err = await kc.createInvitedUser(input).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(KcAdminError)
    expect((err as KcAdminError).status).toBe(400)
    expect(surface(err)).not.toContain(ADDRESS)
    expect(surface(err)).not.toContain(NAME)
  })
})

describe('hasCredentials', () => {
  it('is true for any credential and false for an empty list', async () => {
    expect(await clientWith([json([{ type: 'password' }])]).kc.hasCredentials(ID)).toBe(true)
    expect(await clientWith([json([{ type: 'otp' }])]).kc.hasCredentials(ID)).toBe(true)
    const { kc, seen } = clientWith([json([])])
    expect(await kc.hasCredentials(ID)).toBe(false)
    expect(seen[0]).toMatchObject({ method: 'GET', path: `/users/${ID}/credentials` })
  })

  it('FAILS CLOSED: a read error is an error, not "has none"', async () => {
    await expect(clientWith([new Response('', { status: 500 })]).kc.hasCredentials(ID)).rejects.toBeInstanceOf(KcAdminError)
    await expect(clientWith([new Response('', { status: 404 })]).kc.hasCredentials(ID)).rejects.toBeInstanceOf(KcAdminError)
    await expect(clientWith([new Error('connection refused')]).kc.hasCredentials(ID)).rejects.toThrow('connection refused')
  })

  it('an answer that is not a list is an error', async () => {
    await expect(clientWith([json({})]).kc.hasCredentials(ID)).rejects.toMatchObject({ code: 'unexpected_response' })
    await expect(clientWith([new Response('not json', { status: 200 })]).kc.hasCredentials(ID)).rejects.toMatchObject({ code: 'unexpected_response' })
  })

  it('rejects a path-steering id before any request', async () => {
    const { kc, seen } = clientWith([])
    await expect(kc.hasCredentials('..')).rejects.toThrow('Invalid Keycloak id')
    expect(seen).toEqual([])
  })
})

describe('addRequiredActions keeps what is there and sends the whole user', () => {
  it('merges and writes the stored user back with the merged actions', async () => {
    const stored = { ...user(ADDRESS), requiredActions: ['VERIFY_EMAIL'], attributes: { locale: ['de'] } }
    const { kc, seen } = clientWith([json(stored), new Response(null, { status: 204 })])
    await kc.addRequiredActions(ID, ['CONFIGURE_TOTP'])
    expect(seen[1]).toMatchObject({ method: 'PUT', path: `/users/${ID}` })
    expect(seen[1]!.body).toEqual({ ...stored, requiredActions: ['VERIFY_EMAIL', 'CONFIGURE_TOTP'] })
  })
})
