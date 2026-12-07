// @vitest-environment node
//
// Every route and helper that sends a per-user Matrix token to the homeserver resolves the base URL like its
// neighbours: the tenant's own services.matrixUrl first, then the deployment-wide serviceEnv value. A tenant
// that names its own homeserver gets requests there; a tenant without one gets the shared one.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

const SHARED = 'http://matrix-shared.example.org:8008'
const OWN = 'http://matrix-own.example.org:8008'

const h = vi.hoisted(() => ({
  getMatrixToken: vi.fn(),
  sendTyping: vi.fn(),
  getJoinedRooms: vi.fn(),
  fetched: [] as string[],
  whoamiThrows: false,
}))

vi.mock('$lib/server/env/service-env', () => ({
  serviceEnv: (name: string) =>
    ({ MATRIX_URL: SHARED, SYNAPSE_SERVER_NAME: 'shared.example.org' })[name],
}))
vi.mock('$env/dynamic/private', () => ({ env: { MATRIX_PUBLIC_URL: 'http://matrix-public.example.org' } }))
vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    matrix: () => ({ getMatrixToken: h.getMatrixToken, sendTyping: h.sendTyping, getJoinedRooms: h.getJoinedRooms }),
    synapse: () => ({}),
  }),
}))
vi.mock('$lib/server/messages/matrix-client', () => ({
  getMatrixClient: () => ({ getMatrixToken: h.getMatrixToken }),
}))
vi.mock('$lib/server/messages/auto-join', () => ({ autoJoinOwnUnitRooms: vi.fn() }))

import { PUT as typingPut } from '../../../routes/api/messages/rooms/[roomId]/typing/+server'
import { GET as openidGet } from '../../../routes/api/video/openid-token/+server'
import { POST as widgetPost } from '../../../routes/api/video/matrix-widget-action/+server'
import { GET as matrixTokenGet } from '../../../routes/api/auth/matrix-token/+server'
import { resolveMatrixCreds } from './matrix-creds'

const SHARED_TENANT = { id: 'tid-shared', slug: 'shared' } as unknown as TenantContext
const OWN_TENANT = {
  id: 'tid-own',
  slug: 'own',
  services: { matrixUrl: OWN, synapseServerName: 'own.example.org' },
} as unknown as TenantContext

const USER = { id: 'u1', preferredUsername: 'alice', roles: [] }

function request(url: string, init: RequestInit & { json?: unknown } = {}): Request {
  return new Request(url, {
    method: init.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string>) },
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
  })
}
const sessionEvent = (req: Request, extra: Record<string, unknown> = {}) =>
  ({ locals: { user: USER, auth: async () => ({ accessToken: 'kc-jwt' }) }, request: req, ...extra }) as never

beforeEach(() => {
  vi.clearAllMocks()
  h.fetched = []
  h.whoamiThrows = false
  h.getMatrixToken.mockResolvedValue('matrix-token')
  h.getJoinedRooms.mockResolvedValue(['!joined:example.org'])
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      h.fetched.push(String(url))
      if (h.whoamiThrows && String(url).includes('/account/whoami')) throw new Error('unreachable')
      return new Response(
        JSON.stringify({ user_id: '@alice:example.org', device_id: 'DEV', access_token: 't', expires_in: 60, event_id: '$e' }),
        { status: 200 },
      )
    }),
  )
})

const each = [
  ['a tenant with its own homeserver', OWN_TENANT, OWN],
  ['a tenant without one', SHARED_TENANT, SHARED],
] as const

describe.each(each)('%s', (_label, tenant, base) => {
  const run = <T>(fn: () => T): T => runWithTenant(tenant, fn)

  test('typing asks its homeserver who the caller is', async () => {
    const ev = sessionEvent(request('http://localhost/api/messages/rooms/x/typing', { method: 'PUT', json: { typing: true } }), {
      params: { roomId: '!r:example.org' },
    })
    await run(() => typingPut(ev))
    expect(h.fetched).toEqual([`${base}/_matrix/client/v3/account/whoami`])
  })

  test('openid-token asks its homeserver for the identity and the token', async () => {
    await run(() => openidGet(sessionEvent(request('http://localhost/api/video/openid-token'))))
    expect(h.fetched).toHaveLength(2)
    expect(h.fetched[0]).toBe(`${base}/_matrix/client/v3/account/whoami`)
    expect(h.fetched[1].startsWith(`${base}/_matrix/client/v3/user/`)).toBe(true)
  })

  test('widget-action sends a room event to its homeserver', async () => {
    const ev = sessionEvent(
      request('http://localhost/api/video/matrix-widget-action', {
        method: 'POST',
        json: { action: 'send_event', roomId: '!r:example.org', type: 'm.call.member', content: {} },
      }),
    )
    await run(() => widgetPost(ev))
    expect(h.fetched).toHaveLength(1)
    expect(h.fetched[0].startsWith(`${base}/_matrix/client/v3/rooms/`)).toBe(true)
  })

  test('widget-action updates a delayed event on its homeserver', async () => {
    const ev = sessionEvent(
      request('http://localhost/api/video/matrix-widget-action', {
        method: 'POST',
        json: { action: 'update_delayed_event', delayId: 'd1', updateAction: 'restart' },
      }),
    )
    await run(() => widgetPost(ev))
    expect(h.fetched).toHaveLength(1)
    expect(h.fetched[0].startsWith(`${base}/_matrix/client/unstable/org.matrix.msc4140/delayed_events/`)).toBe(true)
  })

  test('matrix-token asks its homeserver for the user id', async () => {
    const ev = {
      locals: { user: USER },
      request: request('http://localhost/api/auth/matrix-token', { headers: { Authorization: 'Bearer kc-jwt' } }),
      url: new URL('http://localhost/api/auth/matrix-token'),
    } as never
    await run(() => matrixTokenGet(ev))
    expect(h.fetched[0]).toBe(`${base}/_matrix/client/v3/account/whoami`)
  })

  test('matrix-creds asks its homeserver who the caller is', async () => {
    const creds = await run(() => resolveMatrixCreds(sessionEvent(request('http://localhost/x'))))
    expect(creds.userId).toBe('@alice:example.org')
    expect(h.fetched).toEqual([`${base}/_matrix/client/v3/account/whoami`])
  })
})

describe('matrix-token fallback id', () => {
  const ev = () =>
    ({
      locals: { user: USER },
      request: request('http://localhost/api/auth/matrix-token', { headers: { Authorization: 'Bearer kc-jwt' } }),
      url: new URL('http://localhost/api/auth/matrix-token'),
    }) as never

  async function fallbackId(tenant: TenantContext): Promise<string> {
    h.whoamiThrows = true
    const res = (await runWithTenant(tenant, () => matrixTokenGet(ev()))) as Response
    const body = (await res.json()) as { data: { matrixUserId: string } }
    return body.data.matrixUserId
  }

  test('a tenant with its own server name builds the id on it', async () => {
    expect(await fallbackId(OWN_TENANT)).toMatch(/:own\.example\.org$/)
  })

  test('a tenant without one builds the id on the shared server name', async () => {
    expect(await fallbackId(SHARED_TENANT)).toMatch(/:shared\.example\.org$/)
  })
})
