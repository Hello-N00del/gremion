// @vitest-environment node
// What the two upload routes answer when an upload is refused or does not get through. The page acts on the status:
// 403 and 507 are final for the file, 502 is sent again. Real routes and real in-process client against a stand-in
// for Nextcloud on loopback; the files service is stood in for at the backend seam.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'

const h = vi.hoisted(() => ({ url: '', service: null as null | Record<string, unknown> }))

vi.mock('$lib/server/env/service-env', () => ({
  serviceEnv: (name: string) =>
    ({ NEXTCLOUD_URL: h.url, NEXTCLOUD_ADMIN_USER: 'admin', NEXTCLOUD_ADMIN_PASSWORD: 'pw' })[name],
}))
vi.mock('$lib/server/files/storage-limit', () => ({ assertRoomFor: async () => () => undefined, incomingBytes: () => 0 }))
vi.mock('$lib/server/files/unit-folders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/files/unit-folders')>()),
  resolveAddress: async (p: string) => ({ path: p, unit: null }),
}))
vi.mock('$lib/server/files/backend/resolve', async (importOriginal) => {
  const real = await importOriginal<typeof import('$lib/server/files/backend/resolve')>()
  return {
    resolveFilesBackendOr503: (opts: { webdavBearer?: string }) => h.service ?? real.resolveFilesBackendOr503(opts),
  }
})

import { PUT } from '../[...path]/+server'
import { POST } from './+server'

/** What the stand-in answers, by method; everything else succeeds. */
let answers: Record<string, number> = {}

const server = createServer((req, res) => {
  req.resume()
  req.on('end', () => res.writeHead(answers[req.method!] ?? 201).end())
})

let standIn = ''
/** An address nothing listens at. */
let nobody = ''

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
  standIn = `http://localhost:${(server.address() as AddressInfo).port}`
  const gone = createServer()
  await new Promise<void>((resolve) => gone.listen(0, 'localhost', resolve))
  nobody = `http://localhost:${(gone.address() as AddressInfo).port}`
  await new Promise((resolve) => gone.close(resolve))
})
afterAll(() => {
  server.close()
})
beforeEach(() => {
  h.url = standIn
  h.service = null
  answers = {}
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

const locals = { user: { id: 'kc-sub-alice', roles: [Role.Member] }, accessToken: 'tok' }

async function answered(run: () => unknown): Promise<{ status: number; text: string }> {
  try {
    const res = (await run()) as Response
    return { status: res.status, text: await res.text() }
  } catch (err) {
    const failure = err as { status?: number; body?: unknown }
    if (!failure.status) throw err
    return { status: failure.status, text: JSON.stringify(failure.body) }
  }
}

function put(query = '') {
  const url = new URL(`http://localhost/api/files/Docs/a.pdf${query}`)
  const request = new Request(url, { method: 'PUT', body: query === '?mkdir=true' ? undefined : 'x' })
  return answered(() => PUT({ params: { path: 'Docs/a.pdf' }, locals, url, request } as never))
}

function part(index: number, of: number) {
  const url = new URL(`http://localhost/api/files/upload-chunk?uploadId=up-1&finalPath=Docs%2Fa.pdf&chunkIndex=${index}&totalChunks=${of}&totalSize=1`)
  const request = new Request(url, { method: 'POST', body: 'x' })
  return answered(() => POST({ locals, url, request } as never))
}

/** Nothing of the Nextcloud address or the person's id reaches the caller. */
function expectClean(text: string) {
  expect(text).not.toContain('remote.php')
  expect(text).not.toContain('kc-sub-alice')
}

describe('an upload Nextcloud refuses', () => {
  it.each([
    [403, 403],
    [507, 507],
    // never 401: the page would take that for the end of the person's own sign-in
    [401, 502],
    [423, 502],
  ])('a file answered %i is answered %i', async (from, to) => {
    answers = { PUT: from }
    const out = await put('?overwrite=false')
    expect(out.status).toBe(to)
    expectClean(out.text)
  })

  it('a folder that may not be made is a 403', async () => {
    answers = { MKCOL: 403 }
    expect((await put('?mkdir=true')).status).toBe(403)
  })

  it('no room is said in the storage limit’s sentence', async () => {
    answers = { PUT: 507 }
    expect((await put()).text).toContain('reicht der Speicherplatz')
  })

  it.each([
    ['PUT', 507, 507, 0],
    ['MOVE', 403, 403, 1],
    ['MOVE', 507, 507, 1],
    ['MOVE', 401, 502, 1],
  ])('a part: %s answered %i is answered %i', async (method, from, to, index) => {
    answers = { [method]: from }
    const out = await part(index, 2)
    expect(out.status).toBe(to)
    expectClean(out.text)
  })
})

describe('an upload that does not get through', () => {
  it('a part is a 502 while Nextcloud is away, as a whole file is', async () => {
    h.url = nobody
    expect((await put()).status).toBe(502)
    const out = await part(1, 3)
    expect(out.status).toBe(502)
    expectClean(out.text)
  })

  const throwing = (failure: Error) => ({
    upload: async () => {
      throw failure
    },
    uploadChunk: async () => {
      throw failure
    },
  })
  const serviceError = (upstreamStatus: number | null) =>
    Object.assign(new Error('Leaf returned 502'), { name: 'FilesServiceError', status: 502, upstreamStatus })

  it.each([
    ['a refusal the files service relays', serviceError(403), 403],
    ['a full storage the files service relays', serviceError(507), 507],
    ['a files service that answers with an error of its own', serviceError(null), 502],
    ['a files service that cannot be reached', new TypeError('fetch failed'), 502],
  ])('%s', async (_name, failure, status) => {
    h.service = throwing(failure)
    expect((await put()).status).toBe(status)
    expect((await part(1, 3)).status).toBe(status)
  })
})
