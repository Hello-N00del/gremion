// What an import needs from the single-file route: a PUT that may not replace anything, and a listing of a folder
// whose name ends like a file name.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ propfind: vi.fn(), download: vi.fn(), upload: vi.fn(), mkcol: vi.fn() }))

vi.mock('$lib/server/files/backend/resolve', () => ({
  resolveFilesBackendOr503: () => ({ propfind: h.propfind, download: h.download, upload: h.upload, mkcol: h.mkcol }),
}))
vi.mock('$lib/server/files/unit-folders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/files/unit-folders')>()),
  resolveAddress: async (p: string) => ({ path: p, unit: null }),
}))
vi.mock('$lib/server/files/storage-limit', () => ({ assertRoomFor: async () => () => undefined, incomingBytes: () => 0 }))

import { GET, PUT } from './+server'

const UID = '3f0c9c1e-6a53-4f6e-9a3b-2f4a1c7d8e90'

function event(path: string, query = '', method = 'GET') {
  const url = new URL(`http://localhost/api/files/${path.split('/').map(encodeURIComponent).join('/')}${query}`)
  return {
    params: { path },
    locals: { user: { id: UID, email: '', name: 'A', roles: ['member'], groups: [], loa: 0, authTime: 0 }, accessToken: 'tok', accessTokenExpires: null },
    url,
    request: new Request(url, method === 'PUT' ? { method, body: 'x', headers: { 'Content-Type': 'text/plain' } } : { method }),
  } as never
}

beforeEach(() => {
  h.propfind.mockReset().mockResolvedValue([])
  h.download.mockReset().mockResolvedValue(new Response('file'))
  h.upload.mockReset().mockResolvedValue(undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('PUT ?overwrite=false', () => {
  it('asks Nextcloud to store the file only if nothing has the name', async () => {
    await PUT(event('Docs/a.txt', '?overwrite=false', 'PUT'))
    expect(h.upload.mock.calls[0][4]).toEqual({ onlyNew: true })
  })

  it('answers 409 when something has the name', async () => {
    h.upload.mockRejectedValue(Object.assign(new Error('taken'), { name: 'NextcloudResponseError', status: 412 }))
    await expect(PUT(event('Docs/a.txt', '?overwrite=false', 'PUT'))).rejects.toMatchObject({ status: 409 })
  })

  it('without the parameter the PUT is as before', async () => {
    await PUT(event('Docs/a.txt', '', 'PUT'))
    expect(h.upload.mock.calls[0]).toHaveLength(4)
  })
})

describe('PUT ?mtime', () => {
  const inSeconds = (ahead: number) => String(Math.floor(Date.now() / 1000) + ahead)
  const put = (mtime: string) => PUT(event('Docs/a.txt', `?mtime=${encodeURIComponent(mtime)}`, 'PUT')) as Promise<Response>

  it.each(['86401', '1262304000'])('hands the date %s to the storage', async (mtime) => {
    await put(mtime)
    expect(h.upload.mock.calls[0][4]).toEqual({ mtime: Number(mtime) })
  })

  it('takes the date of a device whose clock is a little ahead', async () => {
    const mtime = inSeconds(240)
    await put(mtime)
    expect(h.upload.mock.calls[0][4]).toEqual({ mtime: Number(mtime) })
  })

  it.each([
    '', 'abc', '0', '86400', '-1262304000', '+1262304000', ' 1262304000', '1262304000.5', '1e9', '0x4B3D3B00',
    '1262304000000',
  ])('stores the file without a date for %j, and refuses nothing', async (mtime) => {
    expect((await put(mtime)).status).toBe(200)
    expect(h.upload.mock.calls[0]).toHaveLength(4)
  })

  it('stores the file without a date for one an hour ahead of the clock', async () => {
    expect((await put(inSeconds(3600))).status).toBe(200)
    expect(h.upload.mock.calls[0]).toHaveLength(4)
  })
})

describe('GET ?list=1', () => {
  it('lists a folder whose name ends like a file name', async () => {
    const res = (await GET(event('Sitzung 12.03.2024', '?list=1'))) as Response
    expect(await res.json()).toEqual({ success: true, files: [] })
    expect(h.download).not.toHaveBeenCalled()
  })

  it('without it Nextcloud is asked about the path itself, and a file is downloaded', async () => {
    h.propfind.mockResolvedValue([{ isCollection: false }])
    await GET(event('Docs/a.txt'))
    expect(h.propfind.mock.calls.map((c) => c[2])).toEqual(['0'])
    expect(h.download).toHaveBeenCalled()
  })

  it('a path the backend does not call a folder is downloaded, never answered as an empty listing', async () => {
    await GET(event('Docs/a.txt'))
    expect(h.download).toHaveBeenCalled()
  })
})

// The adapter gives a route no body where a request names no Content-Type, whatever length it declares.
describe('PUT without a body', () => {
  const bare = (headers: Record<string, string>, query = '') => {
    const url = new URL(`http://localhost/api/files/Docs/a.txt${query}`)
    return { ...(event('Docs/a.txt', query, 'PUT') as object), request: new Request(url, { method: 'PUT', headers }) } as never
  }

  it.each([
    ['a declared length above 0', { 'content-length': '5' }],
    ['a body announced in chunks', { 'transfer-encoding': 'chunked' }],
  ] as Array<[string, Record<string, string>]>)('is refused and nothing is stored: %s', async (_what, headers) => {
    await expect(PUT(bare(headers))).rejects.toMatchObject({ status: 400 })
    expect(h.upload).not.toHaveBeenCalled()
  })

  it.each([
    ['a declared length of 0', { 'content-length': '0' }],
    ['no declared length', {}],
  ] as Array<[string, Record<string, string>]>)('stores an empty file: %s', async (_what, headers) => {
    await PUT(bare(headers))
    expect(h.upload).toHaveBeenCalledTimes(1)
  })

  it('still creates a folder', async () => {
    await PUT(bare({ 'content-length': '5' }, '?mkdir=true'))
    expect(h.mkcol).toHaveBeenCalledTimes(1)
  })
})
