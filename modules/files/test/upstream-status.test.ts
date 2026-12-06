// A Nextcloud refusal reaches the kernel as the leaf's own 502. The kernel has to tell a 404 ("not there") from a
// 412 ("that name is taken") from a real outage, and it used to read the status out of the error TEXT, which the
// kernel client cuts short: a long path pushed "-> 412:" out of it. The leaf therefore states the status in a field
// of its 502 body, next to the text.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createServer } from '../src/http/server.ts'
import { NextcloudUpstreamError, type WebdavClient } from '../src/nextcloud/webdav-client.ts'

const SECRET = 'leaf-secret'
const GUARD = {
  'x-internal-auth': SECRET,
  'x-tenant-id': '11111111-1111-1111-1111-111111111111',
  'x-tenant-slug': 'alpha',
  'x-webdav-bearer': 'user-tok',
  'content-type': 'application/json',
}
const LONG = '/remote.php/dav/files/alice/' + 'Unterordner-mit-langem-Namen/'.repeat(12) + 'Bericht.pdf'

let refuse = 404
const client = {
  mkcol: async () => {
    throw new NextcloudUpstreamError('MKCOL', LONG, refuse, 'refused')
  },
  move: async () => {
    throw new NextcloudUpstreamError('MOVE', LONG, refuse, '')
  },
  propfind: async () => {
    throw new NextcloudUpstreamError('PROPFIND', LONG, refuse, '')
  },
} as unknown as WebdavClient

let server: http.Server
let port: number
beforeAll(async () => {
  server = createServer({ secret: SECRET, client })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

function post(path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: GUARD }, (res) => {
      let data = ''
      res.on('data', (c: Buffer) => (data += c.toString()))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) as Record<string, unknown> }))
    })
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}

describe('the 502 of the leaf names the status Nextcloud answered with', () => {
  for (const status of [404, 412, 403, 500]) {
    it(`a Nextcloud ${status} is relayed as upstreamStatus ${status} in the body of the 502`, async () => {
      refuse = status
      const r = await post('/api/v1/move', { from: LONG, to: LONG + '2', user: 'alice' })
      expect(r.status).toBe(502)
      expect(r.body.success).toBe(false)
      expect(r.body.upstreamStatus).toBe(status)
    })
  }

  it('does so for every op that can be refused, not only the move', async () => {
    refuse = 404
    expect((await post('/api/v1/propfind', { path: LONG, user: 'alice' })).body.upstreamStatus).toBe(404)
    expect((await post('/api/v1/mkcol', { path: LONG, user: 'alice' })).body.upstreamStatus).toBe(404)
  })
})
