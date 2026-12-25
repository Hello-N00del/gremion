import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

// TRD-196: SynapseAdminClient.eraseUser — an erasure removes the name and the picture of the chat account and
// keeps what was written. The account is switched off WITHOUT the erase flag of the chat server, which would
// hide its messages from everybody who joins a room later.
vi.mock('$lib/server/env/service-env', async () => {
  const { env } = await import('$env/dynamic/private')
  return { serviceEnv: (name: string) => (env as Record<string, string | undefined>)[name] }
})
vi.mock('$env/dynamic/private', () => ({
  env: { MATRIX_URL: 'http://matrix.test:8008', SYNAPSE_ADMIN_TOKEN: 'admin-token', SYNAPSE_SERVER_NAME: 'matrix.test' },
}))

import { getSynapseAdmin, __resetSynapseAdminForTests } from './synapse-admin'

const CTX = { id: 'tid-erase', slug: 'erase' } as unknown as TenantContext
const USER = '@jdoe:matrix.test'
const PICTURE = 'mxc://matrix.test/picture1'

/** A chat server with one account, as far as an erasure reads and writes it. */
function chatServer() {
  return {
    deactivated: false,
    displayname: 'Jo Doe' as string | null,
    avatar: PICTURE as string | null,
    uploader: USER,
    files: new Set(['picture1']),
    /** How often the list of rooms still answers one room after the account was switched off. */
    partingSteps: 1,
    /** The request that fails, as "METHOD path part". */
    failing: null as string | null,
    calls: [] as { method: string; path: string; body: unknown; auth: string }[],
  }
}

describe('SynapseAdminClient.eraseUser', () => {
  let server: ReturnType<typeof chatServer>

  const answer = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  beforeEach(() => {
    server = chatServer()
    __resetSynapseAdminForTests()
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const method = String(init.method)
      const path = decodeURIComponent(new URL(String(url)).pathname)
      const body = init.body ? (JSON.parse(init.body as string) as Record<string, string>) : undefined
      server.calls.push({ method, path, body, auth: (init.headers as Record<string, string>).Authorization! })
      if (server.failing && `${method} ${path}`.includes(server.failing)) return answer(500, { error: 'broken' })
      if (path === `/_synapse/admin/v1/deactivate/${USER}`) {
        server.deactivated = true
        return answer(200, { id_server_unbind_result: 'success' })
      }
      if (path === `/_synapse/admin/v1/users/${USER}/joined_rooms`) {
        const rooms = server.partingSteps > 0 ? ['!a:matrix.test'] : []
        server.partingSteps--
        return answer(200, { joined_rooms: rooms, total: rooms.length })
      }
      if (path === `/_synapse/admin/v2/users/${USER}`) {
        if (method === 'PUT') {
          server.displayname = body!.displayname || null
          server.avatar = body!.avatar_url || null
        }
        return answer(200, { name: USER, deactivated: server.deactivated, displayname: server.displayname, avatar_url: server.avatar })
      }
      if (path === '/_synapse/admin/v1/media/matrix.test/picture1') {
        if (!server.files.has('picture1')) return answer(404, { errcode: 'M_NOT_FOUND' })
        if (method === 'DELETE') {
          server.files.delete('picture1')
          return answer(200, { total: 1 })
        }
        return answer(200, { media_info: { user_id: server.uploader } })
      }
      return answer(404, { errcode: 'M_NOT_FOUND', error: 'User not found' })
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  const erase = (localpart = 'jdoe') => runWithTenant(CTX, () => getSynapseAdmin().eraseUser(localpart, { pauseMs: 0 }))
  const requests = () => server.calls.map((c) => `${c.method} ${c.path}`)
  const ENDED = { deactivated: true, displayname: null, avatar: null }
  const state = () => ({ deactivated: server.deactivated, displayname: server.displayname, avatar: server.avatar })

  it('switches the account off without the erase flag, then removes picture and name once it has left its rooms', async () => {
    expect(await erase()).toBe(true)

    expect(requests()).toEqual([
      `POST /_synapse/admin/v1/deactivate/${USER}`,
      `GET /_synapse/admin/v1/users/${USER}/joined_rooms`,
      `GET /_synapse/admin/v1/users/${USER}/joined_rooms`,
      `GET /_synapse/admin/v2/users/${USER}`,
      'GET /_synapse/admin/v1/media/matrix.test/picture1',
      'DELETE /_synapse/admin/v1/media/matrix.test/picture1',
      `PUT /_synapse/admin/v2/users/${USER}`,
    ])
    expect(server.calls[0]!.body).toEqual({ erase: false })
    expect(server.calls.at(-1)!.body).toEqual({ displayname: '', avatar_url: '' })
    expect(server.calls.every((c) => c.auth === 'Bearer admin-token')).toBe(true)
    expect(state()).toEqual(ENDED)
    expect(server.files.size).toBe(0)
  })

  it('leaves a picture that somebody else uploaded, and takes it off the profile', async () => {
    server.uploader = '@other:matrix.test'

    await erase()

    expect(server.files.has('picture1')).toBe(true)
    expect(state()).toEqual(ENDED)
  })

  it.each([
    ['switching the account off', 'POST /_synapse/admin/v1/deactivate'],
    ['reading its rooms', 'joined_rooms'],
    ['removing its picture', 'DELETE /_synapse/admin/v1/media'],
    ['clearing its profile', 'PUT /_synapse/admin/v2/users'],
  ])('ends the same when a run that stopped at %s is repeated', async (_step, failing) => {
    server.failing = failing
    await expect(erase()).rejects.toThrow(/broken|could not be removed/)

    server.failing = null
    expect(await erase()).toBe(true)

    expect(state()).toEqual(ENDED)
    expect(server.files.size).toBe(0)
  })

  it('ends the same when it is repeated after it went through', async () => {
    await erase()

    expect(await erase()).toBe(true)
    expect(state()).toEqual(ENDED)
  })

  it('fails while the account is still in a room, and leaves the profile for the repeat', async () => {
    server.partingSteps = 1000

    await expect(erase()).rejects.toThrow(/has not left its rooms/)

    expect(requests().filter((r) => r.startsWith('PUT'))).toEqual([])
  })

  it('an unknown user (404) is false, not an error, and nothing else is asked', async () => {
    expect(await erase('nobody')).toBe(false)

    expect(server.calls).toHaveLength(1)
  })

  it('refuses an empty localpart and a localpart that already carries a server part', async () => {
    await expect(erase(' ')).rejects.toThrow(/localpart/)
    await expect(erase('@a:b')).rejects.toThrow(/localpart/)
    expect(server.calls).toHaveLength(0)
  })
})
