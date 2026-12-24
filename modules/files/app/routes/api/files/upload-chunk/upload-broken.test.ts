// @vitest-environment node
// An upload that breaks off halfway, through the real routes and the real in-process client, against a stand-in
// for Nextcloud on loopback. The stand-in does what Nextcloud does with a body: where the request declares a length
// it refuses one that is not reached, and without a declared length it keeps whatever arrived.
// It is a model of Nextcloud, not Nextcloud.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'

const h = vi.hoisted(() => ({ url: '' }))

vi.mock('$lib/server/env/service-env', () => ({
  serviceEnv: (name: string) =>
    ({ NEXTCLOUD_URL: h.url, NEXTCLOUD_ADMIN_USER: 'admin', NEXTCLOUD_ADMIN_PASSWORD: 'pw' })[name],
}))
vi.mock('$lib/server/files/storage-limit', () => ({ assertRoomFor: async () => () => undefined, incomingBytes: () => 0 }))
vi.mock('$lib/server/files/unit-folders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/files/unit-folders')>()),
  resolveAddress: async (p: string) => ({ path: p, unit: null }),
}))

import { PUT } from '../[...path]/+server'
import { POST } from './+server'

/** Request path -> bytes of what was kept. */
const kept = new Map<string, number>()
const seen: Array<{ method: string; length: string | undefined; chunked: boolean }> = []
let handled: Array<Promise<void>> = []
let arrived: () => void = () => undefined

const server = createServer((req, res) => {
  handled.push(
    (async () => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
      const length = req.headers['content-length']
      seen.push({ method: req.method!, length, chunked: req.headers['transfer-encoding'] !== undefined })
      let bytes = 0
      try {
        for await (const part of req) {
          bytes += (part as Buffer).length
          arrived()
        }
      } catch {
        // the connection broke
      }
      if (req.method !== 'PUT') return void res.writeHead(201).end()
      if (length !== undefined && Number(length) !== bytes) return void res.writeHead(400).end()
      if (kept.has(path) && req.headers['if-none-match'] === '*') return void res.writeHead(412).end()
      kept.set(path, bytes)
      res.writeHead(201).end()
    })(),
  )
})

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
  h.url = `http://localhost:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.closeAllConnections()
  server.close()
})
beforeEach(() => {
  kept.clear()
  seen.length = 0
  handled = []
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

const user = { id: 'kc-sub-alice', roles: [Role.Member] }

/** `bytes` bytes, then the connection is gone: the second read fails once the first bytes are at the other end. */
function breaksAfter(bytes: number): ReadableStream<Uint8Array> {
  const first = new Promise<void>((resolve) => (arrived = resolve))
  let sent = false
  return new ReadableStream({
    async pull(controller) {
      if (!sent) {
        sent = true
        controller.enqueue(new Uint8Array(bytes))
        return
      }
      await first
      controller.error(new Error('aborted'))
    },
  })
}

function request(url: URL, method: string, body: ReadableStream<Uint8Array> | null, length: number): Request {
  return new Request(url, {
    method,
    body,
    duplex: 'half',
    headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(length) },
  } as RequestInit)
}

function put(body: ReadableStream<Uint8Array> | null, length: number) {
  const url = new URL('http://localhost/api/files/Docs/report.pdf?overwrite=false')
  return PUT({ params: { path: 'Docs/report.pdf' }, locals: { user, accessToken: 'tok' }, url, request: request(url, 'PUT', body, length) } as never)
}

const whole = (bytes: number) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes))
      controller.close()
    },
  })

const AT = '/remote.php/dav/files/kc-sub-alice/Docs/report.pdf'

describe('an upload that breaks off', () => {
  it('leaves no file behind, and the same name can be sent again', async () => {
    await expect(put(breaksAfter(3000), 10_000) as Promise<unknown>).rejects.toMatchObject({ status: 502 })
    await Promise.all(handled)
    expect(seen).toEqual([{ method: 'PUT', length: '10000', chunked: false }])
    expect(kept.size).toBe(0)

    const res = (await put(whole(10_000), 10_000)) as Response
    expect(res.status).toBe(200)
    expect(kept.get(AT)).toBe(10_000)
  })

  it('keeps a file that has the name, when the request asks for that', async () => {
    kept.set(AT, 7)
    await expect(put(whole(10_000), 10_000) as Promise<unknown>).rejects.toMatchObject({ status: 409 })
    expect(kept.get(AT)).toBe(7)
  })

  it('an empty file goes up as an empty file', async () => {
    const res = (await put(null, 0)) as Response
    expect(res.status).toBe(200)
    expect(seen).toEqual([{ method: 'PUT', length: '0', chunked: false }])
    expect(kept.get(AT)).toBe(0)
  })

  it('leaves no cut-off part behind either', async () => {
    const url = new URL('http://localhost/api/files/upload-chunk?uploadId=up-1&finalPath=Docs%2Fbig.bin&chunkIndex=1&totalChunks=3')
    const post = POST({ locals: { user, accessToken: 'tok' }, url, request: request(url, 'POST', breaksAfter(3000), 10_000) } as never)
    await expect(post as Promise<unknown>).rejects.toBeTruthy()
    await Promise.all(handled)
    expect(seen).toEqual([{ method: 'PUT', length: '10000', chunked: false }])
    expect(kept.size).toBe(0)
  })
})
