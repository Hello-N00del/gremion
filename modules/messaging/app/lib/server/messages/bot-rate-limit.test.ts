// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

// Synapse lets an account without an override of its own make ten rooms, and take ten members out, before it
// answers 429. The app's bot account does both for every customer of a host. The stand-in below counts the same way.

vi.mock('$lib/server/env/service-env', async () => {
  const { env } = await import('$env/dynamic/private')
  return { serviceEnv: (name: string) => (env as Record<string, string | undefined>)[name] }
})
vi.mock('$env/dynamic/private', () => ({
  env: {
    MATRIX_URL: 'http://matrix.test:8008',
    SYNAPSE_ADMIN_TOKEN: 'bot-token',
    SYNAPSE_ADMIN_BOT_USER_ID: '@bot:matrix.test',
    SYNAPSE_SERVER_NAME: 'matrix.test',
  },
}))

import { getMatrixClient, __resetMatrixCachesForTests } from './matrix-client'
import { getSynapseAdmin, __resetSynapseAdminForTests } from './synapse-admin'
import { createMatrixSubsystem } from './provisioning/matrix-subsystem'
import type { OrgUnit } from '../governance/org-units-db'

const BOT = '@bot:matrix.test'
const BURST = 10
const TENANT = { id: 'tid-limit', slug: 'limit' } as unknown as TenantContext

function synapse() {
  const state = {
    /** Accounts whose limits an admin has switched off. */
    exempt: new Set<string>(),
    used: new Map<string, number>(),
    /** The accounts an override was asked for, one entry per request. */
    asked: [] as string[],
    rooms: 0,
    kicked: 0,
    /** What the override call answers: 'ok', a refusing status, a failed connection, or nothing until it is given up. */
    override: 'ok' as 'ok' | 'unreachable' | 'silent' | number,
    /** Set: room creation answers 503 with a Retry-After, or a removal is refused with 403. */
    down: false,
    kickForbidden: false,
    /** How a 429 says when to come back. */
    wait: 'body' as 'body' | 'header' | 'none',
  }
  const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
  const limited = (kind: 'create' | 'kick') => {
    if (state.exempt.has(BOT)) return false
    const n = (state.used.get(kind) ?? 0) + 1
    state.used.set(kind, n)
    return n > BURST
  }
  const tooMany = () =>
    answer(
      429,
      // the body names the time to the millisecond, the header in whole seconds only
      { errcode: 'M_LIMIT_EXCEEDED', error: 'Too Many Requests', ...(state.wait === 'body' ? { retry_after_ms: 57_123 } : {}) },
      state.wait === 'none' ? {} : { 'Retry-After': '58' },
    )
  const fetch = async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname
    const method = init.method ?? 'GET'
    if (path === '/_matrix/client/v3/account/whoami') return answer(200, { user_id: BOT })
    const override = /^\/_synapse\/admin\/v1\/users\/([^/]+)\/override_ratelimit$/.exec(path)
    if (override && method === 'POST') {
      const account = decodeURIComponent(override[1]!)
      state.asked.push(account)
      if (state.override === 'unreachable') throw new TypeError('fetch failed')
      if (state.override === 'silent') {
        return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
      }
      if (state.override !== 'ok') return answer(state.override, { errcode: 'M_FORBIDDEN', error: 'You are not a server admin' })
      const body = JSON.parse(init.body as string) as { messages_per_second?: number; burst_count?: number }
      if (body.messages_per_second === 0 && body.burst_count === 0) state.exempt.add(account)
      return answer(200, body)
    }
    if (path === '/_matrix/client/v3/createRoom') {
      if (state.down) return answer(503, { errcode: 'M_UNKNOWN', error: 'Service Unavailable' }, { 'Retry-After': '58' })
      return limited('create') ? tooMany() : answer(200, { room_id: `!r${++state.rooms}:matrix.test` })
    }
    if (path.endsWith('/kick')) {
      if (state.kickForbidden) return answer(403, { errcode: 'M_FORBIDDEN', error: 'You cannot kick this user' })
      if (limited('kick')) return tooMany()
      state.kicked++
      return answer(200, {})
    }
    return answer(404, { errcode: 'M_NOT_FOUND', error: 'Not found' })
  }
  return { state, fetch }
}

let server: ReturnType<typeof synapse>

const makeRoom = (name: string) => runWithTenant(TENANT, () => getMatrixClient().createRoom(name, 'topic'))
const kick = (userId: string) => runWithTenant(TENANT, () => getSynapseAdmin().kickFromRoom('!r1:matrix.test', userId))
async function makeRooms(count: number): Promise<void> {
  for (let i = 1; i <= count; i++) await makeRoom(`Referat ${i}`)
}

beforeEach(() => {
  __resetMatrixCachesForTests()
  __resetSynapseAdminForTests()
  server = synapse()
  vi.stubGlobal('fetch', vi.fn(server.fetch))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the rate limit of the chat bot account', () => {
  it('a customer with more than ten committees gets all their rooms in one pass', async () => {
    await runWithTenant(TENANT, async () => {
      const subsystem = createMatrixSubsystem(
        { matrix: getMatrixClient(), synapse: getSynapseAdmin(), kc: { getUser: vi.fn() } as never, isRoomArchived: async () => false },
        'matrix.test',
      )
      for (let i = 1; i <= 12; i++) {
        const unit = { id: `u${i}`, name: `Referat ${i}` } as OrgUnit
        await subsystem.ensureResource(unit, { parentKeycloakGroupId: null }, null)
      }
    })
    expect(server.state.rooms).toBe(12)
  })

  it('more than ten members can be taken out at once', async () => {
    for (let i = 1; i <= 12; i++) await kick(`@m${i}:matrix.test`)
    expect(server.state.kicked).toBe(12)
  })

  it('is lifted for the bot account only, and asked once for all rooms and removals of the process', async () => {
    await makeRooms(3)
    await kick('@m1:matrix.test')
    await kick('@m2:matrix.test')
    expect(server.state.asked).toEqual([BOT])
  })

  it('callers that start together wait for the same request', async () => {
    await Promise.all(Array.from({ length: 12 }, (_, i) => kick(`@m${i}:matrix.test`)))
    expect(server.state.asked).toEqual([BOT])
    expect(server.state.kicked).toBe(12)
  })

  it('a refused override is logged without the token and stops nothing; the refusal of a room then says how long to wait', async () => {
    server.state.override = 403
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await makeRooms(BURST)
    await expect(makeRoom('Referat 11')).rejects.toMatchObject({
      message: 'Matrix POST /_matrix/client/v3/createRoom → 429: Too Many Requests',
      retryAfterMs: 57_123,
    })
    expect(server.state.rooms).toBe(BURST)
    expect(JSON.stringify(log.mock.calls)).toContain('403')
    expect(JSON.stringify(log.mock.calls)).not.toContain('bot-token')
  })

  it('an override call that gets no answer stops nothing and is made again at the next room', async () => {
    server.state.override = 'unreachable'
    await makeRoom('Referat 1')
    server.state.override = 'ok'
    await makeRoom('Referat 2')
    expect(server.state.rooms).toBe(2)
    expect(server.state.asked).toEqual([BOT, BOT])
    expect(server.state.exempt.has(BOT)).toBe(true)
  })

  it('an override call the server never answers is given up after five seconds, and the room is made', async () => {
    server.state.override = 'silent'
    const after = AbortSignal.timeout.bind(AbortSignal)
    // the same signal, a thousand times sooner
    const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => after(ms / 1000))
    await makeRoom('Referat 1')
    expect(limit).toHaveBeenCalledWith(5000)
    expect(server.state.rooms).toBe(1)
  }, 2000)

  it('a room refused for another reason names no wait, whatever its headers say', async () => {
    server.state.down = true
    const refused = await makeRoom('Referat 1').then(
      () => null,
      (err: unknown) => err as Error,
    )
    expect(refused?.message).toContain('503')
    expect(refused).not.toHaveProperty('retryAfterMs')
  })

  it('a removal refused for another reason does not ask for the override again', async () => {
    server.state.kickForbidden = true
    await expect(kick('@m1:matrix.test')).rejects.toThrow('You cannot kick this user')
    await expect(kick('@m2:matrix.test')).rejects.toThrow('You cannot kick this user')
    expect(server.state.asked).toEqual([BOT])
  })

  it('is asked for again after a room was refused with 429', async () => {
    await makeRoom('Referat 1')
    server.state.exempt.clear()
    server.state.used.set('create', BURST)
    await expect(makeRoom('Referat 2')).rejects.toThrow('429')
    await makeRoom('Referat 2')
    expect(server.state.asked).toEqual([BOT, BOT])
  })

  it('is asked for again after a removal was refused with 429', async () => {
    await kick('@m1:matrix.test')
    server.state.exempt.clear()
    server.state.used.set('kick', BURST)
    await expect(kick('@m2:matrix.test')).rejects.toThrow('Too Many Requests')
    await kick('@m2:matrix.test')
    expect(server.state.asked).toEqual([BOT, BOT])
  })

  it.each([
    ['only the Retry-After header', 'header', 58_000],
    ['no time at all', 'none', undefined],
  ] as const)('a refused room with %s names that wait', async (_what, wait, retryAfterMs) => {
    server.state.override = 403
    server.state.wait = wait
    await makeRooms(BURST)
    const refused = await makeRoom('Referat 11').then(
      () => null,
      (err: unknown) => err as { retryAfterMs?: number },
    )
    expect(refused).not.toBeNull()
    expect(refused?.retryAfterMs).toBe(retryAfterMs)
  })
})
