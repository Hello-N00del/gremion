// @vitest-environment node
// The body of a chunk is the request's stream. Node's fetch takes a stream only with `duplex: 'half'`, so this test
// uses the real fetch against a server on loopback: a stubbed one accepts any init and sees no body.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({ url: '' }))

vi.mock('../nextcloud-client', () => ({ createNextcloudClient: () => ({}) }))
vi.mock('$lib/server/env/service-env', () => ({
  serviceEnv: (name: string) =>
    ({ NEXTCLOUD_URL: h.url, NEXTCLOUD_ADMIN_USER: 'admin', NEXTCLOUD_ADMIN_PASSWORD: 'pw' })[name],
}))

import { InprocessFilesClient } from './inprocess-client'

const received: Array<{ method?: string; body: string }> = []
const server = createServer((req, res) => {
  const parts: Buffer[] = []
  req.on('data', (part: Buffer) => parts.push(part))
  req.on('end', () => {
    received.push({ method: req.method, body: Buffer.concat(parts).toString() })
    res.writeHead(201).end()
  })
})

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
  h.url = `http://localhost:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.close()
})

test('a chunk that arrives as a stream reaches Nextcloud, and the file is assembled', async () => {
  const body = new Blob(['chunk bytes']).stream()
  const result = await new InprocessFilesClient({ webdavBearer: 'tok' }).uploadChunk({
    userId: 'u', uploadId: 'up1', chunkIndex: 0, totalChunks: 1, sanitizedPath: 'Docs/a.bin', totalSize: '11', body,
  })
  expect(result).toEqual({ complete: true })
  expect(received).toEqual([{ method: 'MKCOL', body: '' }, { method: 'PUT', body: 'chunk bytes' }, { method: 'MOVE', body: '' }])
})
