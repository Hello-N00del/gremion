// modules/files/test/webdav-client.test.ts
// F1-FIX-03 guards for the files leaf's WebDAV client and its HTTP surface:
//
//   K5#2 (DOWNGRADED) / S4#24: the chunked-upload MOVE Destination was built from
//     the DECODED path with no re-encoding: '#' / '?' cut the name (fragment /
//     query) and a non-Latin-1 character (an en dash) is not even a legal header
//     value. The same raw concatenation built the move/copy Destination and every
//     request URL.
//   K5#3 / K5#32 (kernel twins of S4#1): a browser op without x-webdav-bearer
//     silently fell back to the Nextcloud ADMIN Basic credentials, and only 1 of
//     the 8 ops validated its path; the rest forwarded any string by concatenation.
//
// Post-conditions: every path is validated (prefix /remote.php/dav/files/<user>/,
// no '..', canonical user segment) and sent with each segment encoded exactly
// once; an op without the user's bearer is a 401 and never reaches Nextcloud,
// the chunked upload included: the service holds no login of its own.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebdavClient } from '../src/nextcloud/webdav-client.ts'
import { createServer } from '../src/http/server.ts'
import { buildWebdavPath, toUpstreamDavPath } from '../src/nextcloud/webdav-path.ts'

const BASE = 'http://nc.test'

interface Call {
  url: string
  method: string
  headers: Record<string, string>
}

let calls: Call[] = []

const stubFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) headers[k] = v
  calls.push({ url, method: init?.method ?? 'GET', headers })
  if (init?.method === 'PROPFIND') {
    return new Response(
      '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"></d:multistatus>',
      { status: 207, headers: { 'content-type': 'application/xml' } },
    )
  }
  return new Response('ok', { status: 201 })
}) as typeof fetch

function client(): WebdavClient {
  return new WebdavClient({ baseUrl: BASE })
}

// The client calls the global fetch; the HTTP-surface tests below talk to the
// leaf over node:http, so stubbing the global touches only the Nextcloud side.
beforeAll(() => {
  vi.stubGlobal('fetch', stubFetch)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  calls = []
})

const WEIRD = 'a #1 ?x – y.pdf'
const WEIRD_ENC = 'a%20%231%20%3Fx%20%E2%80%93%20y.pdf'

describe('MOVE destination encoding (K5#2, S4#24)', () => {
  it('the chunked-upload assemble MOVE lands under the EXACT name (# ? space en-dash)', async () => {
    const r = await client().uploadChunk({
      bearer: 'user-tok',
      userId: 'alice',
      uploadId: 'up-1',
      chunkIndex: 0,
      totalChunks: 1,
      sanitizedPath: `Ordner/${WEIRD}`,
      totalSize: '3',
      body: new Uint8Array([1, 2, 3]),
    })
    expect(r).toEqual({ complete: true })
    const move = calls.find((c) => c.method === 'MOVE')
    expect(move).toBeDefined()
    expect(move!.headers.Destination).toBe(`${BASE}/remote.php/dav/files/alice/Ordner/${WEIRD_ENC}`)
    expect(decodeURIComponent(new URL(move!.headers.Destination).pathname)).toBe(
      `/remote.php/dav/files/alice/Ordner/${WEIRD}`,
    )
    // A legal header value: nothing outside printable ASCII.
    expect(move!.headers.Destination).toMatch(/^[\x21-\x7e]+$/)
    // as the person, like every other op, and the upload folder is made before the first chunk
    expect(calls.map((c) => [c.method, c.url.replace(BASE, '')])).toEqual([
      ['MKCOL', '/remote.php/dav/uploads/alice/up-1'],
      ['PUT', '/remote.php/dav/uploads/alice/up-1/00001'],
      ['MOVE', '/remote.php/dav/uploads/alice/up-1/.file'],
    ])
    for (const c of calls) expect(c.headers.Authorization).toBe('Bearer user-tok')
    expect(move!.headers.Overwrite).toBe('F')
  })

  it('move() and copy() send an encoded source URL and an encoded Destination', async () => {
    await client().move('/remote.php/dav/files/alice/Alt #1.pdf', `/remote.php/dav/files/alice/${WEIRD}`, 'tok')
    await client().copy('/remote.php/dav/files/alice/Alt #1.pdf', `/remote.php/dav/files/alice/${WEIRD}`, 'tok')
    expect(calls.map((c) => [c.method, c.url, c.headers.Destination])).toEqual([
      ['MOVE', `${BASE}/remote.php/dav/files/alice/Alt%20%231.pdf`, `${BASE}/remote.php/dav/files/alice/${WEIRD_ENC}`],
      ['COPY', `${BASE}/remote.php/dav/files/alice/Alt%20%231.pdf`, `${BASE}/remote.php/dav/files/alice/${WEIRD_ENC}`],
    ])
    for (const c of calls) expect(c.headers.Authorization).toBe('Bearer tok')
  })

  it('a download of a name with # and ? reaches that file, not a truncated one', async () => {
    await client().download('/remote.php/dav/files/alice/Q&A #3?.pdf', 'tok')
    expect(calls[0].url).toBe(`${BASE}/remote.php/dav/files/alice/Q%26A%20%233%3F.pdf`)
  })

  it('an encoded user segment (e.g. an e-mail style name) is kept as sent, not double-encoded', async () => {
    await client().propfind('/remote.php/dav/files/jane%40example.org/', 'tok')
    expect(calls[0].url).toBe(`${BASE}/remote.php/dav/files/jane%40example.org/`)
  })
})

// ── The HTTP surface: bearer required, every path validated ─────────────────

const SECRET = 'leaf-secret'
const GUARD = {
  'x-internal-auth': SECRET,
  'x-tenant-id': '11111111-1111-1111-1111-111111111111',
  'x-tenant-slug': 'alpha',
}

let server: http.Server
let port: number

beforeAll(async () => {
  server = createServer({ secret: SECRET, client: client() })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

/** node:http, not fetch: the leaf's client is stubbed, the transport is real. */
function post(path: string, headers: Record<string, string>, body: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method: 'POST', headers: { ...GUARD, ...headers } },
      (res) => {
        let data = ''
        res.on('data', (c: Buffer) => (data += c.toString()))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }))
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

const JSON_H = { 'content-type': 'application/json' }
const OK_PATH = '/remote.php/dav/files/alice/Bericht.pdf'

describe('browser ops require the user bearer: no admin fallback (K5#3, K5#32)', () => {
  const ops: Array<[string, Record<string, string>, string]> = [
    ['/api/v1/propfind', JSON_H, JSON.stringify({ path: '/remote.php/dav/files/alice/', user: 'alice' })],
    ['/api/v1/download', JSON_H, JSON.stringify({ path: OK_PATH, user: 'alice' })],
    ['/api/v1/mkcol', JSON_H, JSON.stringify({ path: '/remote.php/dav/files/alice/Neu', user: 'alice' })],
    ['/api/v1/delete', JSON_H, JSON.stringify({ path: OK_PATH, user: 'alice' })],
    ['/api/v1/move', JSON_H, JSON.stringify({ from: OK_PATH, to: '/remote.php/dav/files/alice/B.pdf', user: 'alice' })],
    ['/api/v1/copy', JSON_H, JSON.stringify({ from: OK_PATH, to: '/remote.php/dav/files/alice/B.pdf', user: 'alice' })],
    ['/api/v1/upload', { 'content-type': 'text/plain', 'x-webdav-path': OK_PATH }, 'hello'],
    ['/api/v1/upload-chunk', { 'x-upload-id': 'up-1', 'x-upload-user': 'alice', 'x-final-path': 'a.bin' }, 'abc'],
  ]
  for (const [op, headers, body] of ops) {
    it(`${op} without x-webdav-bearer is a 401 and never reaches Nextcloud`, async () => {
      const r = await post(op, headers, body)
      expect(r.status).toBe(401)
      expect(calls).toEqual([])
    })
    it(`${op} with the bearer reaches Nextcloud AS the user`, async () => {
      const r = await post(op, { ...headers, 'x-webdav-bearer': 'user-tok' }, body)
      expect(r.status).toBe(200)
      expect(calls.length).toBeGreaterThan(0)
      for (const c of calls) expect(c.headers.Authorization).toBe('Bearer user-tok')
    })
  }
})

describe('every path is validated before it reaches Nextcloud (K5#3, K5#32)', () => {
  const BAD_PATHS = [
    '/ocs/v2.php/cloud/users',
    '/remote.php/dav/files/alice/../bob/secret.pdf',
    '/remote.php/dav/files/alice/%2e%2e/bob/secret.pdf',
    '/remote.php/dav/files/../x',
    '/remote.php/dav/files//x',
    '/remote.php/dav/uploads/alice/up-1/.file',
    'http://evil.example/remote.php/dav/files/alice/x',
    '//evil.example/remote.php/dav/files/alice/x',
  ]
  for (const bad of BAD_PATHS) {
    it(`propfind of '${bad}' is a 400 and nothing is fetched`, async () => {
      const r = await post('/api/v1/propfind', { ...JSON_H, 'x-webdav-bearer': 'tok' }, JSON.stringify({ path: bad, user: 'alice' }))
      expect(r.status).toBe(400)
      expect(calls).toEqual([])
    })
  }

  it('propfind with depth 0 asks Nextcloud for Depth 0; any other depth is a 400 and nothing is fetched', async () => {
    const ok = await post('/api/v1/propfind', { ...JSON_H, 'x-webdav-bearer': 'tok' }, JSON.stringify({ path: '/remote.php/dav/files/alice/Ordner', user: 'alice', depth: '0' }))
    expect(ok.status).toBe(200)
    expect(calls.at(-1)?.headers.Depth).toBe('0')
    calls = []
    const bad = await post('/api/v1/propfind', { ...JSON_H, 'x-webdav-bearer': 'tok' }, JSON.stringify({ path: '/remote.php/dav/files/alice/Ordner', user: 'alice', depth: 'infinity' }))
    expect(bad.status).toBe(400)
    expect(calls).toEqual([])
  })

  it('propfind without a depth stays Depth 1', async () => {
    await post('/api/v1/propfind', { ...JSON_H, 'x-webdav-bearer': 'tok' }, JSON.stringify({ path: '/remote.php/dav/files/alice/Ordner', user: 'alice' }))
    expect(calls.at(-1)?.headers.Depth).toBe('1')
  })

  it('a move whose DESTINATION escapes the user tree is a 400 and nothing is fetched', async () => {
    const r = await post(
      '/api/v1/move',
      { ...JSON_H, 'x-webdav-bearer': 'tok' },
      JSON.stringify({ from: OK_PATH, to: '/remote.php/dav/files/alice/../../../../ocs/x', user: 'alice' }),
    )
    expect(r.status).toBe(400)
    expect(calls).toEqual([])
  })

  it('a copy whose destination is not a string is a 400', async () => {
    const r = await post(
      '/api/v1/copy',
      { ...JSON_H, 'x-webdav-bearer': 'tok' },
      JSON.stringify({ from: OK_PATH, to: 42, user: 'alice' }),
    )
    expect(r.status).toBe(400)
    expect(calls).toEqual([])
  })

  it('an upload whose x-webdav-path traverses is a 400', async () => {
    const r = await post(
      '/api/v1/upload',
      { 'content-type': 'text/plain', 'x-webdav-path': '/remote.php/dav/files/alice/../bob/x.txt', 'x-webdav-bearer': 'tok' },
      'x',
    )
    expect(r.status).toBe(400)
    expect(calls).toEqual([])
  })
})

describe('WebdavClient propfind names', () => {
  it('names an entry by the DECODED last segment of its href when the server sends no displayname', async () => {
    const xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">' +
  '<d:response><d:href>/remote.php/dav/files/u-1/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
  '<d:response><d:href>/remote.php/dav/files/u-1/Pr%C3%A4sidium%20(abc)/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
  '<d:response><d:href>/remote.php/dav/files/u-1/100%25%20sicher.txt</d:href><d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>' +
  '</d:multistatus>'
    vi.stubGlobal('fetch', (async () => new Response(xml, { status: 207 })) as unknown as typeof fetch)
    try {
      const entries = await client().propfind('/remote.php/dav/files/u-1/', 'tok')
      expect(entries.map((e) => e.displayName)).toEqual(['Pr\u00e4sidium (abc)', '100% sicher.txt'])
    } finally {
      vi.stubGlobal('fetch', stubFetch)
    }
  })
})

describe('WebdavClient propfind sizes', () => {
  const xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">' +
    '<d:response><d:href>/remote.php/dav/files/u-1/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
    '<d:response><d:href>/remote.php/dav/files/u-1/Ordner/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><oc:size>20480</oc:size></d:prop></d:propstat></d:response>' +
    '<d:response><d:href>/remote.php/dav/files/u-1/Leer/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
    '<d:response><d:href>/remote.php/dav/files/u-1/a.txt</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>12</d:getcontentlength></d:prop></d:propstat></d:response>' +
    '</d:multistatus>'

  it('asks Nextcloud for the folder size and reports it; a folder with no reported size is null, a file keeps its length', async () => {
    const bodies: string[] = []
    vi.stubGlobal('fetch', (async (_url: string, init: RequestInit) => {
      bodies.push(typeof init.body === 'string' ? init.body : '')
      return new Response(xml, { status: 207 })
    }) as unknown as typeof fetch)
    try {
      const entries = await client().propfind('/remote.php/dav/files/u-1/', 'tok')
      expect(bodies[0]).toContain('oc:size')
      const size = (name: string) => entries.find((e) => e.displayName === name)?.contentLength
      expect(size('Ordner')).toBe(20480)
      expect(size('Leer')).toBeNull()
      expect(size('a.txt')).toBe(12)
    } finally {
      vi.stubGlobal('fetch', stubFetch)
    }
  })
})

describe('names with %, # and ? reach Nextcloud as they are written', () => {
  it.each(['Ordner/100%.pdf', 'Ordner/a%20b.pdf', 'x%2541.txt', '50% Anträge/q#?+ ü.odt'])(
    'a forwarded path for %j goes upstream unchanged',
    (name) => {
      const wire = buildWebdavPath('alice', name)
      expect(toUpstreamDavPath(wire)).toBe(wire)
      expect(decodeURIComponent(toUpstreamDavPath(wire))).toBe(`/remote.php/dav/files/alice/${name}`)
    },
  )

  it('a forwarded path with a % that is no escape is refused', () => {
    expect(() => toUpstreamDavPath('/remote.php/dav/files/alice/100%.pdf')).toThrow('Invalid path encoding')
  })

  const chunk = (finalPath: string) =>
    post('/api/v1/upload-chunk', { 'x-upload-id': 'up-1', 'x-upload-user': 'alice', 'x-final-path': finalPath, 'x-webdav-bearer': 'tok' }, 'abc')

  it('upload-chunk replaces a file only with x-overwrite, and x-only-new keeps a single upload from replacing one', async () => {
    const headers = { 'x-upload-id': 'up-1', 'x-upload-user': 'alice', 'x-final-path': 'a.bin', 'x-webdav-bearer': 'tok' }
    await post('/api/v1/upload-chunk', { ...headers, 'x-overwrite': 'true' }, 'abc')
    expect(calls.find((c) => c.method === 'MOVE')!.headers.Overwrite).toBe('T')
    calls = []
    await post('/api/v1/upload', { 'content-type': 'text/plain', 'x-webdav-path': OK_PATH, 'x-webdav-bearer': 'tok', 'x-only-new': 'true' }, 'x')
    expect(calls.map((c) => c.headers['If-None-Match'])).toEqual(['*'])
  })

  const single = (extra: Record<string, string>) =>
    post('/api/v1/upload', { 'content-type': 'text/plain', 'x-webdav-path': OK_PATH, 'x-webdav-bearer': 'tok', ...extra }, 'x')
  const assembled = (extra: Record<string, string>) =>
    post('/api/v1/upload-chunk', { 'x-upload-id': 'up-1', 'x-upload-user': 'alice', 'x-final-path': 'a.bin', 'x-webdav-bearer': 'tok', ...extra }, 'abc')
  /** Every request to Nextcloud with the file date it named. */
  const dates = () => calls.map((c) => [c.method, c.headers['X-OC-Mtime']])

  it('x-mtime dates the file of a single upload, and of a chunked one on the assembly only', async () => {
    await single({ 'x-mtime': '1262304000' })
    expect(dates()).toEqual([['PUT', '1262304000']])
    calls = []
    await assembled({ 'x-mtime': '1262304000' })
    expect(dates()).toEqual([['MKCOL', undefined], ['PUT', undefined], ['MOVE', '1262304000']])
  })

  it.each(['abc', '-5', '1262304000.5', '86400', '9999999999'])('stores the file without a date for x-mtime %j', async (mtime) => {
    expect((await single({ 'x-mtime': mtime })).status).toBe(200)
    expect((await assembled({ 'x-mtime': mtime })).status).toBe(200)
    expect(dates().map(([, date]) => date)).toEqual([undefined, undefined, undefined, undefined])
  })

  it('takes a date just over one day after 1970, and one a little ahead of the clock', async () => {
    const ahead = String(Math.floor(Date.now() / 1000) + 240)
    await single({ 'x-mtime': '86401' })
    await single({ 'x-mtime': ahead })
    expect(dates().map(([, date]) => date)).toEqual(['86401', ahead])
  })

  it('upload-chunk reads x-final-path as percent-encoded and decodes it once', async () => {
    const r = await chunk('Antr%C3%A4ge/100%25%20a%2520b%20%E2%82%AC.pdf')
    expect(r.status).toBe(200)
    expect(calls.find((c) => c.method === 'MOVE')!.headers.Destination).toBe(
      `${BASE}/remote.php/dav/files/alice/Antr%C3%A4ge/100%25%20a%2520b%20%E2%82%AC.pdf`,
    )
  })

  it.each(['100%.pdf', '%2e%2e/bob/x', '..%2Fbob/x'])('upload-chunk answers 400 to x-final-path %j and fetches nothing', async (finalPath) => {
    const r = await chunk(finalPath)
    expect(r.status).toBe(400)
    expect(calls).toEqual([])
  })
})

describe('WebdavClient propfind of depth 0', () => {
  it.each([
    ['a file', '/remote.php/dav/files/u-1/README', '', false],
    ['a folder', '/remote.php/dav/files/u-1/Sitzung%2012.03', '<d:collection/>', true],
  ])('answers with the entry that was asked about: %s', async (_what, href, type, isCollection) => {
    const xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">' +
      `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype>${type}</d:resourcetype></d:prop></d:propstat></d:response>` +
      '</d:multistatus>'
    vi.stubGlobal('fetch', (async () => new Response(xml, { status: 207 })) as unknown as typeof fetch)
    try {
      const entries = await client().propfind(href, 'tok', '0')
      expect(entries.map((e) => e.isCollection)).toEqual([isCollection])
    } finally {
      vi.stubGlobal('fetch', stubFetch)
    }
  })
})
