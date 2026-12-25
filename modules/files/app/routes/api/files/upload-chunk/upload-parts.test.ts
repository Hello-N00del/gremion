// @vitest-environment node
// A file that goes up in parts, through the real route and the real in-process client, against a stand-in for
// Nextcloud on loopback. The stand-in holds the rules of Nextcloud's chunked upload that the route depends on:
// a person reaches their own folders only, parts go into an upload folder that has to be made first, parts are
// numbered and assembled in that order, OC-Total-Length is compared with what arrived, and `Overwrite: F` refuses
// a name that is taken. It is a model of Nextcloud, not Nextcloud.
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'

const h = vi.hoisted(() => ({ url: '' }))

vi.mock('$lib/server/env/service-env', () => ({
  serviceEnv: (name: string) =>
    ({ NEXTCLOUD_URL: h.url, NEXTCLOUD_ADMIN_USER: 'admin', NEXTCLOUD_ADMIN_PASSWORD: 'pw' })[name],
}))
vi.mock('$lib/server/files/storage-limit', () => ({ assertRoomFor: async () => () => undefined, incomingBytes: () => 0 }))

import { POST } from './+server'

const USER = 'kc-sub-alice'
const TOKEN = 'token-of-alice'

/** Upload folder -> part name -> bytes; file path -> bytes. Paths are the decoded ones. */
const uploads = new Map<string, Map<string, Buffer>>()
const files = new Map<string, Buffer>()
const seen: string[] = []
/** Every request with the file date it named, "-" for none. */
const dates: string[] = []

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = []
  for await (const part of req) parts.push(part as Buffer)
  return Buffer.concat(parts)
}

const server = createServer((req, res) => {
  void (async () => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
    const body = await bodyOf(req)
    seen.push(`${req.method} ${path}`)
    dates.push(`${req.method} ${String(req.headers['x-oc-mtime'] ?? '-')}`)
    const answer = (status: number) => res.writeHead(status).end()
    const own = new RegExp(`^/remote\\.php/dav/(?:uploads|files)/${USER}/`)
    if (req.headers.authorization !== `Bearer ${TOKEN}` || !own.test(path)) return answer(403)

    const upload = /^\/remote\.php\/dav\/uploads\/[^/]+\/([^/]+)(?:\/([^/]+))?$/.exec(path)
    if (!upload) return answer(404)
    const [, id, part] = upload
    if (req.method === 'MKCOL') {
      if (uploads.has(id)) return answer(405)
      uploads.set(id, new Map())
      return answer(201)
    }
    const parts = uploads.get(id)
    if (!parts) return answer(409)
    if (req.method === 'PUT') {
      const n = Number(part)
      if (!/^\d+$/.test(part ?? '') || n < 1 || n > 10000) return answer(400)
      parts.set(part, body)
      return answer(201)
    }
    if (req.method === 'MOVE' && part === '.file') {
      const destination = decodeURIComponent(new URL(String(req.headers.destination)).pathname)
      if (!own.test(destination)) return answer(403)
      const whole = Buffer.concat([...parts.keys()].sort().map((name) => parts.get(name)!))
      const expected = req.headers['oc-total-length']
      if (expected !== undefined && Number(expected) !== whole.length) return answer(400)
      if (files.has(destination) && req.headers.overwrite === 'F') return answer(412)
      files.set(destination, whole)
      uploads.delete(id)
      return answer(201)
    }
    return answer(405)
  })()
})

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
  h.url = `http://localhost:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.close()
})
beforeEach(() => {
  uploads.clear()
  files.clear()
  seen.length = 0
  dates.length = 0
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

const AT = `/remote.php/dav/files/${USER}/Docs/big.bin`

interface Part {
  index: number
  of: number
  data: string
  total?: number
  id?: string
  overwrite?: boolean
  token?: string | null
  mtime?: string
}

async function send({ index, of, data, total, id = 'up-1', overwrite, token = TOKEN, mtime }: Part): Promise<{ status: number; body: unknown }> {
  const query = new URLSearchParams({ uploadId: id, finalPath: 'Docs/big.bin', chunkIndex: String(index), totalChunks: String(of) })
  if (total !== undefined) query.set('totalSize', String(total))
  if (overwrite !== undefined) query.set('overwrite', String(overwrite))
  if (mtime !== undefined) query.set('mtime', mtime)
  const url = new URL(`http://localhost/api/files/upload-chunk?${query}`)
  const user = { id: USER, roles: [Role.Member] }
  const request = new Request(url, { method: 'POST', body: data, headers: { 'Content-Type': 'application/octet-stream' } })
  try {
    const res = await POST({ locals: { user, accessToken: token }, url, request } as never)
    return { status: res.status, body: await res.json() }
  } catch (err) {
    const failure = err as { status?: number; body?: unknown }
    if (!failure.status) throw err
    return { status: failure.status, body: failure.body }
  }
}

describe('a file sent in parts', () => {
  it('goes into an upload folder made with the first part, and is assembled in the order of the parts', async () => {
    expect(await send({ index: 0, of: 3, data: 'aaaa', total: 10 })).toEqual({ status: 200, body: { success: true, complete: false } })
    expect(await send({ index: 1, of: 3, data: 'bbbb', total: 10 })).toEqual({ status: 200, body: { success: true, complete: false } })
    expect(await send({ index: 2, of: 3, data: 'cc', total: 10 })).toEqual({ status: 200, body: { success: true, complete: true } })
    expect(files.get(AT)?.toString()).toBe('aaaabbbbcc')
    expect(seen[0]).toBe(`MKCOL /remote.php/dav/uploads/${USER}/up-1`)
  })

  it('names the date of the file to Nextcloud on the assembly, and on no other step', async () => {
    await send({ index: 0, of: 2, data: 'aaaa', total: 6, mtime: '1262304000' })
    await send({ index: 1, of: 2, data: 'bb', total: 6, mtime: '1262304000' })
    expect(dates).toEqual(['MKCOL -', 'PUT -', 'PUT -', 'MOVE 1262304000'])
  })

  it.each(['abc', '86400', '9999999999'])('is stored without a date where the request names %j', async (mtime) => {
    expect((await send({ index: 0, of: 1, data: 'new!', total: 4, mtime })).status).toBe(200)
    expect(files.get(AT)?.toString()).toBe('new!')
    expect(dates).toEqual(['MKCOL -', 'PUT -', 'MOVE -'])
  })

  it('takes a first part that is sent again, and keeps one copy of it', async () => {
    await send({ index: 0, of: 2, data: 'aa', total: 6 })
    expect((await send({ index: 0, of: 2, data: 'aaaa', total: 6 })).status).toBe(200)
    expect((await send({ index: 1, of: 2, data: 'bb', total: 6 })).status).toBe(200)
    expect(files.get(AT)?.toString()).toBe('aaaabb')
  })

  it('is not stored when a part is missing: what arrived does not add up to the total', async () => {
    await send({ index: 0, of: 3, data: 'aaaa', total: 10 })
    expect((await send({ index: 2, of: 3, data: 'cc', total: 10 })).status).toBe(502)
    expect(files.has(AT)).toBe(false)
  })

  it('is not stored when the last part does not name the total size', async () => {
    await send({ index: 0, of: 2, data: 'aaaa', total: 6 })
    expect((await send({ index: 1, of: 2, data: 'bb' })).status).toBe(400)
    expect(files.has(AT)).toBe(false)
  })

  it('keeps a file that has the name, and says so with 409', async () => {
    files.set(AT, Buffer.from('old'))
    expect((await send({ index: 0, of: 1, data: 'new!', total: 4 })).status).toBe(409)
    expect(files.get(AT)?.toString()).toBe('old')
  })

  it('replaces the file only when the request says so', async () => {
    files.set(AT, Buffer.from('old'))
    expect((await send({ index: 0, of: 1, data: 'new!', total: 4, overwrite: true })).status).toBe(200)
    expect(files.get(AT)?.toString()).toBe('new!')
  })

  it('is written as the signed-in person: without their token nothing reaches Nextcloud', async () => {
    expect((await send({ index: 0, of: 1, data: 'x', total: 1, token: null })).status).toBe(401)
    expect(seen).toEqual([])
  })

  it.each([
    [-1, 3],
    [3, 3],
    [0, 0],
    [0, 10001],
  ])('refuses part %i of %i before anything reaches Nextcloud', async (index, of) => {
    expect((await send({ index, of, data: 'x', total: 1 })).status).toBe(400)
    expect(seen).toEqual([])
  })
})
