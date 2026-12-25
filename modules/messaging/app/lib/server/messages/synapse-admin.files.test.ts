// Files in the chat server: who uploaded one, removing it, and the removal of every file of a room before the room
// is purged. The chat server is a stubbed fetch that knows these four paths of its admin interface.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

vi.mock('$lib/server/env/service-env', async () => {
  const { env } = await import('$env/dynamic/private')
  return { serviceEnv: (name: string) => (env as Record<string, string | undefined>)[name] }
})
vi.mock('$env/dynamic/private', () => ({
  env: { MATRIX_URL: 'http://matrix.test:8008', SYNAPSE_ADMIN_TOKEN: 'admin-token', SYNAPSE_SERVER_NAME: 'matrix.test' },
}))

import { getSynapseAdmin, __resetSynapseAdminForTests } from './synapse-admin'

const CTX = { id: 'tid-files', slug: 'files' } as unknown as TenantContext
const ROOM = '!room1:matrix.test'
const ANNA = '@anna:matrix.test'
const BEN = '@ben:matrix.test'
const own = (id: string) => `mxc://matrix.test/${id}`

const admin = <T>(run: (client: ReturnType<typeof getSynapseAdmin>) => Promise<T>) =>
  runWithTenant(CTX, () => run(getSynapseAdmin()))

interface Page {
  chunk?: unknown[]
  end?: string
}

/** The chat server: the uploader of each file it knows, the pages of the messages of the room by their `from`,
 *  and what fails. `log` holds one line per request, in order. */
const server = {
  uploaders: new Map<string, string | null>(),
  pages: new Map<string, Page>(),
  log: [] as string[],
  queries: [] as URLSearchParams[],
  bodies: [] as unknown[],
  listStatus: 200,
  failRead: new Set<string>(),
  failDelete: new Set<string>(),
  /** The status a failing file is answered with, where it is not 500. */
  failStatus: new Map<string, number>(),
  /** Files that stay on the disk of the chat server: it answers their removal with 200 and a count of nothing. */
  stuck: new Set<string>(),
  running: 0,
  most: 0,
}

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function chatServer(input: string, init: RequestInit): Promise<Response> {
  const url = new URL(input)
  const method = String(init.method)
  let m: RegExpExecArray | null
  if ((m = /^\/_synapse\/admin\/v1\/media\/([^/]+)\/([^/]+)$/.exec(url.pathname))) {
    const id = m[2]!
    server.log.push(`${method} ${m[1]}/${id}`)
    server.most = Math.max(server.most, ++server.running)
    await new Promise((done) => setTimeout(done, 1))
    server.running--
    if ((method === 'GET' ? server.failRead : server.failDelete).has(id)) return answer({ error: 'broken' }, server.failStatus.get(id) ?? 500)
    if (!server.uploaders.has(id)) return answer({ errcode: 'M_NOT_FOUND' }, 404)
    if (method === 'GET') return answer({ media_info: { media_id: id, user_id: server.uploaders.get(id) } })
    if (server.stuck.has(id)) return answer({ deleted_media: [], total: 0 })
    server.uploaders.delete(id)
    return answer({ deleted_media: [id], total: 1 })
  }
  if (url.pathname === `/_synapse/admin/v1/rooms/${encodeURIComponent(ROOM)}/messages` && method === 'GET') {
    server.log.push('list')
    server.queries.push(url.searchParams)
    if (server.listStatus !== 200) return answer({ error: 'no list' }, server.listStatus)
    return answer(server.pages.get(url.searchParams.get('from') ?? '') ?? { chunk: [] })
  }
  if (url.pathname === `/_synapse/admin/v1/rooms/${encodeURIComponent(ROOM)}` && method === 'DELETE') {
    server.log.push('delete room')
    server.bodies.push(JSON.parse(init.body as string))
    return answer({ delete_id: 'd' })
  }
  return answer({ error: `no such path ${url.pathname}` }, 500)
}

beforeEach(() => {
  server.uploaders = new Map()
  server.pages = new Map()
  server.log = []
  server.queries = []
  server.bodies = []
  server.listStatus = 200
  server.failRead = new Set()
  server.failDelete = new Set()
  server.failStatus = new Map()
  server.stuck = new Set()
  server.running = 0
  server.most = 0
  __resetSynapseAdminForTests()
  vi.stubGlobal('fetch', vi.fn(chatServer))
})
afterEach(() => vi.unstubAllGlobals())

/** An m.room.message with one file. */
const message = (sender: string, url: string, extra: Record<string, unknown> = {}) => ({
  type: 'm.room.message',
  sender,
  content: { msgtype: 'm.image', body: 'a.png', url, info: { mimetype: 'image/png' } },
  ...extra,
})

/** An m.room.message with several files, as this product sends it: the first also in the standard fields. */
const group = (sender: string, urls: string[]) => ({
  type: 'm.room.message',
  sender,
  content: {
    msgtype: 'm.image',
    body: 'photos',
    url: urls[0],
    'org.gremion.message.files': {
      text: '',
      items: urls.map((url) => ({ msgtype: 'm.image', url, filename: 'a.png', info: { mimetype: 'image/png' } })),
    },
  },
})

const inRoom = (...chunk: unknown[]) => server.pages.set('', { chunk })

describe('getFileUploader', () => {
  it('reads who uploaded a file of this server', async () => {
    server.uploaders.set('abc_-1', ANNA)

    expect(await admin((a) => a.getFileUploader(own('abc_-1')))).toBe(ANNA)
    expect(server.log).toEqual(['GET matrix.test/abc_-1'])
  })

  it.each([
    ['the chat server does not know the file', () => {}],
    ['the file has no uploader', () => server.uploaders.set('abc', null)],
  ])('is null when %s', async (_name, arrange) => {
    arrange()

    expect(await admin((a) => a.getFileUploader(own('abc')))).toBeNull()
  })

  it('throws when the chat server fails', async () => {
    server.failRead.add('abc')

    await expect(admin((a) => a.getFileUploader(own('abc')))).rejects.toThrow('broken')
  })
})

describe('deleteFile', () => {
  it('removes a file of this server', async () => {
    server.uploaders.set('abc', ANNA)

    await admin((a) => a.deleteFile(own('abc')))

    expect(server.log).toEqual(['DELETE matrix.test/abc'])
    expect(server.uploaders.has('abc')).toBe(false)
  })

  it('counts a file that is gone as removed', async () => {
    await expect(admin((a) => a.deleteFile(own('abc')))).resolves.toBeUndefined()
  })

  it('throws when the chat server fails', async () => {
    server.failDelete.add('abc')

    await expect(admin((a) => a.deleteFile(own('abc')))).rejects.toThrow('broken')
  })

  it('throws when the chat server answers that it removed nothing', async () => {
    server.uploaders.set('abc', ANNA)
    server.stuck.add('abc')

    await expect(admin((a) => a.deleteFile(own('abc')))).rejects.toThrow('was not removed')
    expect(server.uploaders.has('abc')).toBe(true)
  })
})

describe('a file of another server, or no address at all', () => {
  it.each(['mxc://elsewhere.test/abc', 'mxc://matrix.test/../abc', 'mxc://matrix.test/', 'http://matrix.test/abc'])(
    'is refused before any request (%s)',
    async (mxc) => {
      await expect(admin((a) => a.getFileUploader(mxc))).rejects.toThrow('not the address')
      await expect(admin((a) => a.deleteFile(mxc))).rejects.toThrow('not the address')
      expect(server.log).toEqual([])
    },
  )
})

describe('removeFilesOf', () => {
  it('removes a file the sender uploaded', async () => {
    server.uploaders.set('abc', ANNA)

    expect(await admin((a) => a.removeFilesOf(ANNA, [own('abc')]))).toBe(0)
    expect(server.log).toEqual(['GET matrix.test/abc', 'DELETE matrix.test/abc'])
  })

  it.each([
    ['somebody else uploaded it', () => server.uploaders.set('abc', BEN)],
    ['it has no uploader', () => server.uploaders.set('abc', null)],
    ['the chat server does not know it', () => {}],
  ])('leaves a file alone and counts nothing when %s', async (_name, arrange) => {
    arrange()

    expect(await admin((a) => a.removeFilesOf(ANNA, [own('abc')]))).toBe(0)
    expect(server.log).toEqual(['GET matrix.test/abc'])
  })

  it('skips without a request what can be no file of this server', async () => {
    const skipped = [null, 'mxc://elsewhere.test/abc', 'http://matrix.test/abc', 'mxc://matrix.test/a.b', own('x'.repeat(129))]

    expect(await admin((a) => a.removeFilesOf(ANNA, skipped))).toBe(0)
    expect(server.log).toEqual([])
  })

  it('reads a media id of 128 characters', async () => {
    const id = 'x'.repeat(128)
    server.uploaders.set(id, ANNA)

    expect(await admin((a) => a.removeFilesOf(ANNA, [own(id)]))).toBe(0)
    expect(server.uploaders.has(id)).toBe(false)
  })

  it('counts a failed read and a failed removal, beside files that are removed and skipped', async () => {
    for (const id of ['a', 'b', 'c', 'd']) server.uploaders.set(id, ANNA)
    server.uploaders.set('other', BEN)
    server.failRead.add('a')
    server.failDelete.add('b')

    const mxcs = [own('a'), own('b'), own('c'), own('d'), own('other'), null, 'mxc://elsewhere.test/e']

    const told: string[] = []
    expect(await admin((a) => a.removeFilesOf(ANNA, mxcs, (_error, mxc) => told.push(mxc)))).toBe(2)
    expect([...server.uploaders.keys()]).toEqual(['a', 'b', 'other'])
    expect(told.sort()).toEqual([own('a'), own('b')])
  })

  it('counts a file the chat server answers it did not remove', async () => {
    for (const id of ['abc', 'fine']) server.uploaders.set(id, ANNA)
    server.stuck.add('abc')

    expect(await admin((a) => a.removeFilesOf(ANNA, [own('abc'), own('fine')]))).toBe(1)
    expect([...server.uploaders.keys()]).toEqual(['abc'])
  })

  it('asks for at most five files at once', async () => {
    const ids = Array.from({ length: 23 }, (_, at) => `f${at}`)
    for (const id of ids) server.uploaders.set(id, ANNA)

    expect(await admin((a) => a.removeFilesOf(ANNA, ids.map(own)))).toBe(0)
    expect(server.most).toBe(5)
    expect(server.uploaders.size).toBe(0)
  })

  it('handles an address that is named twice once', async () => {
    server.uploaders.set('abc', ANNA)

    expect(await admin((a) => a.removeFilesOf(ANNA, [own('abc'), own('abc')]))).toBe(0)
    expect(server.log).toEqual(['GET matrix.test/abc', 'DELETE matrix.test/abc'])
  })
})

describe('deleteRoom: the files of the room go first', () => {
  it('reads the messages with a file, newest first, and purges a room without files', async () => {
    await admin((a) => a.deleteRoom(ROOM))

    expect(server.log).toEqual(['list', 'delete room'])
    expect(server.queries[0]!.get('dir')).toBe('b')
    expect(server.queries[0]!.get('limit')).toBe('100')
    expect(server.queries[0]!.get('from')).toBeNull()
    expect(JSON.parse(server.queries[0]!.get('filter')!)).toEqual({ types: ['m.room.message'], contains_url: true })
    expect(server.bodies).toEqual([{ block: true, purge: true }])
  })

  it('removes a single file and every file of a group, each for its sender, before the room', async () => {
    for (const id of ['one', 'g1', 'g2', 'g3']) server.uploaders.set(id, id === 'one' ? BEN : ANNA)
    inRoom(message(BEN, own('one')), group(ANNA, [own('g1'), own('g2'), own('g3')]))

    await admin((a) => a.deleteRoom(ROOM))

    expect(server.uploaders.size).toBe(0)
    // Once, and after the last file.
    expect(server.log.indexOf('delete room')).toBe(server.log.length - 1)
  })

  it('follows end over an empty page until it is missing', async () => {
    for (const id of ['new', 'old']) server.uploaders.set(id, ANNA)
    server.pages.set('', { chunk: [message(ANNA, own('new'))], end: 't1' })
    server.pages.set('t1', { chunk: [], end: 't2' })
    server.pages.set('t2', { chunk: [message(ANNA, own('old'))] })

    await admin((a) => a.deleteRoom(ROOM))

    expect(server.queries.map((q) => q.get('from'))).toEqual([null, 't1', 't2'])
    expect(server.uploaders.size).toBe(0)
  })

  it('takes files only from messages with a sender', async () => {
    server.uploaders.set('abc', ANNA)
    inRoom(
      message(ANNA, own('abc'), { type: 'm.room.avatar' }),
      message(ANNA, own('abc'), { sender: undefined }),
      { type: 'm.room.message', sender: ANNA, content: {} },
    )

    await admin((a) => a.deleteRoom(ROOM))

    expect(server.log).toEqual(['list', 'delete room'])
  })

  it('asks for at most five files at once over several senders', async () => {
    const senders = [ANNA, BEN, '@cora:matrix.test']
    const events = senders.flatMap((sender, s) =>
      Array.from({ length: 8 }, (_, at) => {
        server.uploaders.set(`s${s}f${at}`, sender)
        return message(sender, own(`s${s}f${at}`))
      }),
    )
    inRoom(...events)

    await admin((a) => a.deleteRoom(ROOM))

    expect(server.most).toBe(5)
    expect(server.uploaders.size).toBe(0)
  })

  it('keeps the room when end does not move on', async () => {
    server.pages.set('', { chunk: [], end: 't1' })
    server.pages.set('t1', { chunk: [], end: 't1' })

    await expect(admin((a) => a.deleteRoom(ROOM))).rejects.toThrow('does not move on')
    expect(server.log).toEqual(['list', 'list'])
  })

  it('keeps the room when the list cannot be read, with the error of the chat server', async () => {
    server.listStatus = 503

    await expect(admin((a) => a.deleteRoom(ROOM))).rejects.toMatchObject({ message: 'no list', status: 503 })
    expect(server.log).toEqual(['list'])
  })

  it('goes on to the purge for a room the chat server does not know', async () => {
    server.listStatus = 404

    await admin((a) => a.deleteRoom(ROOM))

    expect(server.log).toEqual(['list', 'delete room'])
  })

  it.each([
    ['the uploader cannot be read', () => server.failRead.add('abc')],
    ['the removal fails', () => server.failDelete.add('abc')],
    ['the chat server removes nothing and answers 200', () => server.stuck.add('abc')],
  ])('keeps the room when %s; the error names no file', async (_name, arrange) => {
    server.uploaders.set('abc', ANNA)
    server.uploaders.set('fine', BEN)
    inRoom(message(ANNA, own('abc')), message(BEN, own('fine')))
    arrange()

    const failure = await admin((a) => a.deleteRoom(ROOM)).then(
      () => null,
      (err: Error) => err.message,
    )

    expect(failure).toMatch(/file/)
    expect(failure).not.toMatch(/abc|mxc|anna|\d/)
    expect(server.log).not.toContain('delete room')
    expect(server.uploaders.has('fine')).toBe(false)
  })

  it('keeps the first error of a removal as the cause', async () => {
    // Two senders, who are taken one after the other: which error comes first is certain.
    server.uploaders.set('abc', ANNA)
    server.uploaders.set('def', BEN)
    inRoom(message(ANNA, own('abc')), message(BEN, own('def')))
    server.failRead.add('abc')
    server.failDelete.add('def')
    server.failStatus.set('def', 503)

    await expect(admin((a) => a.deleteRoom(ROOM))).rejects.toMatchObject({ cause: { message: 'broken', status: 500 } })
    expect(server.log).toEqual(['list', 'GET matrix.test/abc', 'GET matrix.test/def', 'DELETE matrix.test/def'])
  })

  it.each([
    ['a file of another server', 'mxc://elsewhere.test/abc'],
    ['a malformed address', 'http://matrix.test/abc'],
    ['a media id of 5000 characters', own('x'.repeat(5000))],
  ])('purges a room with a message that names %s, without a request about a file', async (_name, url) => {
    inRoom(message(ANNA, url))

    await admin((a) => a.deleteRoom(ROOM))

    expect(server.log).toEqual(['list', 'delete room'])
  })

  it.each([
    ['a file the chat server does not know', () => {}],
    ['the file of somebody else', () => server.uploaders.set('abc', BEN)],
  ])('purges a room with a message that names %s, and leaves that file', async (_name, arrange) => {
    inRoom(message(ANNA, own('abc')))
    arrange()

    await admin((a) => a.deleteRoom(ROOM))

    expect(server.log).toEqual(['list', 'GET matrix.test/abc', 'delete room'])
  })
})
