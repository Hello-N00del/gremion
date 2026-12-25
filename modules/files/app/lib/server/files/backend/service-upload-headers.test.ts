// @vitest-environment node
// What the files service is told about an upload travels as headers: whether a file that has the name may be
// replaced, and how long the body is.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('$lib/server/tenant/context', () => ({ getTenant: () => ({ id: 't1', slug: 'demo' }) }))

import { ServiceFilesClient } from './service-client'

const sent: Array<Record<string, string>> = []
const client = new ServiceFilesClient({
  webdavBearer: 'tok',
  fetchImpl: (async (_url: unknown, init: { headers: Record<string, string> }) => {
    sent.push(init.headers)
    return new Response(JSON.stringify({ complete: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch,
})

const stream = () => new Blob(['abc']).stream()
const chunk = (over: Record<string, unknown> = {}) => ({
  userId: 'u', uploadId: 'up1', chunkIndex: 0, totalChunks: 1, sanitizedPath: 'Docs/a.bin', totalSize: '3', body: stream(), ...over,
})

beforeEach(() => {
  sent.length = 0
  vi.stubEnv('FILES_SERVICE_URL', 'http://files-service:8080')
  vi.stubEnv('INTERNAL_FILES_SECRET', 's')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('ServiceFilesClient uploads', () => {
  it('asks to keep a file that has the name, only when told to', async () => {
    await client.upload('/p', 'u', stream(), 'text/plain', { onlyNew: true })
    await client.upload('/p', 'u', stream(), 'text/plain')
    expect(sent.map((h) => h['x-only-new'])).toEqual(['true', undefined])
  })

  it('asks to replace a file with a chunked upload, only when told to', async () => {
    await client.uploadChunk(chunk({ overwrite: true }))
    await client.uploadChunk(chunk())
    expect(sent.map((h) => h['x-overwrite'])).toEqual(['true', undefined])
  })

  it('names the date of a file, only when given one', async () => {
    await client.upload('/p', 'u', stream(), 'text/plain', { mtime: 1262304000 })
    await client.upload('/p', 'u', stream(), 'text/plain')
    await client.uploadChunk(chunk({ mtime: 1262304000 }))
    await client.uploadChunk(chunk())
    expect(sent.map((h) => h['x-mtime'])).toEqual(['1262304000', undefined, '1262304000', undefined])
  })

  it('names the length of a body', async () => {
    await client.upload('/p', 'u', stream(), 'text/plain', { length: 3 })
    await client.uploadChunk(chunk({ length: 3 }))
    expect(sent.map((h) => h['content-length'])).toEqual(['3', '3'])
  })
})
