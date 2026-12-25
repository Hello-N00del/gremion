// @vitest-environment node
// Every route that brings new bytes into a customer's files asks the storage limit first: the upload, the copy
// and the chunked upload. The limit is the real one; Nextcloud, the units and the realm are stubbed, and the
// files backend records what would have reached Nextcloud.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  held: 0,
  folderList: vi.fn(),
  sizeOf: vi.fn(),
  clientOptions: [] as unknown[],
  backend: { upload: vi.fn(), mkcol: vi.fn(), copy: vi.fn(), move: vi.fn(), uploadChunk: vi.fn() },
}))

vi.mock('$lib/server/files/nextcloud-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/files/nextcloud-client')>()),
  createNextcloudClient: (opts?: unknown) => {
    h.clientOptions.push(opts)
    return { listGroupFolders: h.folderList, userUsage: async () => new Map(), sizeOf: h.sizeOf }
  },
}))
vi.mock('$lib/server/files/backend/resolve', () => ({ resolveFilesBackendOr503: () => h.backend }))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnits: async () => [], getOrgUnit: async () => null }))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({ getResource: async () => null }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: () => ({ listUsers: async () => [] }) }))

import { PUT, PATCH } from './[...path]/+server'
import { POST } from './upload-chunk/+server'
import { NextcloudResponseError } from '$lib/server/files/nextcloud-client'
import { __resetStorageLimitCache, STORAGE_LIMIT_BYTES, storageOverview } from '$lib/server/files/storage-limit'
import { tenantKey, unitMountPoint } from '$lib/server/files/namespace'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

const TENANT = 'tenant-a'
const user = { id: 'u-1', email: '', name: 'A', roles: ['member'], groups: [], loa: 0, authTime: 0 }
const inTenant = <T>(fn: () => T | Promise<T>): Promise<T> => runWithTenant({ id: TENANT } as TenantContext, async () => await fn())
const used = async () => (await inTenant(storageOverview)).usedBytes

/** The customer has `bytes` of its limit left. */
const left = (bytes: number) => {
  h.held = STORAGE_LIMIT_BYTES - bytes
}

function event(path: string, init: { method: string; body?: string; length?: number; query?: string }) {
  const url = new URL(`http://localhost/api/files/${path}${init.query ?? ''}`)
  const headers = init.length === undefined ? undefined : { 'Content-Length': String(init.length) }
  return {
    params: { path },
    locals: { user, accessToken: 'tok', accessTokenExpires: null },
    url,
    request: new Request(url, { method: init.method, body: init.body, headers }),
  } as never
}
const put = (length: number | undefined, query = '') => inTenant(() => PUT(event('Docs/a.bin', { method: 'PUT', body: 'x', length, query })))
const patch = (action: string, destination = 'Docs/b.bin') =>
  inTenant(() => PATCH(event('Docs/a.bin', { method: 'PATCH', body: JSON.stringify({ action, destination }) })))
const chunk = (o: Record<string, string>, length = 3) => {
  const query = `?${new URLSearchParams({ uploadId: 'up-1', finalPath: 'Docs/big.bin', chunkIndex: '0', totalChunks: '1', ...o })}`
  return inTenant(() => POST(event('upload-chunk', { method: 'POST', body: 'abc', length, query })))
}
const nextcloud = (status: number) =>
  new NextcloudResponseError({ method: 'PROPFIND', path: '/x', status, contentType: 'application/xml', bodySnippet: '' })
const statusOf = (run: Promise<unknown>) => run.then(() => 200, (e: { status: number }) => e.status)

beforeEach(() => {
  __resetStorageLimitCache()
  h.clientOptions = []
  h.folderList.mockReset().mockImplementation(async () => [
    { id: 1, mountPoint: unitMountPoint(tenantKey(TENANT), 'Vorstand', 'u1'), groups: [], size: h.held },
  ])
  h.sizeOf.mockReset().mockResolvedValue(6)
  for (const fn of Object.values(h.backend)) fn.mockReset().mockResolvedValue({ complete: true })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  left(1024 ** 3)
})

describe('PUT /api/files/[...path]', () => {
  it('refuses with 507 before anything reaches Nextcloud when the upload does not fit', async () => {
    left(5)
    await expect(put(6)).rejects.toMatchObject({ status: 507 })
    expect(h.backend.upload).not.toHaveBeenCalled()
  })

  it('uploads what fits, and counts it', async () => {
    left(10)
    await put(6)
    expect(h.backend.upload).toHaveBeenCalledTimes(1)
    expect(await used()).toBe(STORAGE_LIMIT_BYTES - 4)
    await expect(put(6)).rejects.toMatchObject({ status: 507 })
    expect(h.backend.upload).toHaveBeenCalledTimes(1)
  })

  it('takes an upload without a length as the largest one the app accepts', async () => {
    left(100 * 1024 ** 2 - 1)
    await expect(put(undefined)).rejects.toMatchObject({ status: 507 })
    expect(h.backend.upload).not.toHaveBeenCalled()
  })

  it('still creates a folder when the storage is full', async () => {
    left(0)
    await put(undefined, '?mkdir=true')
    expect(h.backend.mkcol).toHaveBeenCalledTimes(1)
  })

  it('answers 503, not an upstream failure, while the use cannot be measured', async () => {
    h.folderList.mockRejectedValue(new Error('down'))
    await expect(put(6)).rejects.toMatchObject({ status: 503, body: { code: 'storage_unchecked' } })
    expect(h.backend.upload).not.toHaveBeenCalled()
  })
})

describe('PATCH /api/files/[...path]', () => {
  it('refuses a copy that does not fit: the size of the source is read with the caller bearer, nothing is copied', async () => {
    left(5)
    await expect(patch('copy')).rejects.toMatchObject({ status: 507 })
    expect(h.sizeOf).toHaveBeenCalledWith('/remote.php/dav/files/u-1/Docs/a.bin', 'u-1')
    expect(h.clientOptions).toContainEqual({ webdavBearer: 'tok' })
    expect(h.backend.copy).not.toHaveBeenCalled()
  })

  it('copies what fits, and counts it', async () => {
    left(10)
    await patch('copy')
    expect(h.backend.copy).toHaveBeenCalledTimes(1)
    expect(await used()).toBe(STORAGE_LIMIT_BYTES - 4)
  })

  it('does not check a move or a rename: they bring no new bytes', async () => {
    left(0)
    await patch('move')
    await patch('rename')
    expect(h.backend.move).toHaveBeenCalledTimes(2)
    expect(h.sizeOf).not.toHaveBeenCalled()
  })

  for (const status of [404, 403]) {
    it(`answers a source Nextcloud refuses with ${status} as the copy itself does`, async () => {
      h.backend.copy.mockRejectedValueOnce(nextcloud(status))
      const fromCopy = await statusOf(patch('copy'))
      h.sizeOf.mockRejectedValueOnce(nextcloud(status))
      expect(await statusOf(patch('copy'))).toBe(fromCopy)
      expect(h.backend.copy).toHaveBeenCalledTimes(1)
    })
  }

  it('reads no size for a destination that is refused', async () => {
    await expect(patch('copy', '../b.bin')).rejects.toMatchObject({ status: 400 })
    expect(h.sizeOf).not.toHaveBeenCalled()
  })
})

describe('the bytes of a write stay with the write', () => {
  const failures = [
    ['an upload', () => h.backend.upload.mockRejectedValueOnce(new Error('down')), () => put(6), 502],
    ['a copy', () => h.backend.copy.mockRejectedValueOnce(new Error('down')), () => patch('copy'), 502],
    ['a copy onto a name that is taken', () => h.backend.copy.mockRejectedValueOnce(nextcloud(412)), () => patch('copy'), 409],
    ['a last chunk', () => h.backend.uploadChunk.mockRejectedValueOnce(Object.assign(new Error('down'), { status: 502 })), () => chunk({ totalSize: '6' }), 502],
  ] as const

  for (const [name, fail, run, status] of failures) {
    it(`gives them back when ${name} fails`, async () => {
      left(10)
      fail()
      expect(await statusOf(run())).toBe(status)
      expect(await used()).toBe(STORAGE_LIMIT_BYTES - 10)
    })
  }

  it('holds no more than one request may bring while an upload runs, whatever length it declares', async () => {
    let fail: (err: Error) => void = () => undefined
    h.backend.upload.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => (fail = reject)))
    const upload = statusOf(put(500 * 1024 ** 2))
    await vi.waitFor(() => expect(h.backend.upload).toHaveBeenCalledTimes(1))
    expect(await used()).toBe(STORAGE_LIMIT_BYTES - 1024 ** 3 + 100 * 1024 ** 2)
    fail(new Error('down'))
    expect(await upload).toBe(502)
    expect(await used()).toBe(STORAGE_LIMIT_BYTES - 1024 ** 3)
  })

  it('counts a copy for as long as it runs, also over a new measurement', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      left(10)
      let finish: () => void = () => undefined
      h.backend.copy.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
      const first = patch('copy')
      await vi.waitFor(() => expect(h.backend.copy).toHaveBeenCalledTimes(1))
      vi.setSystemTime(Date.now() + 31_000)
      await expect(patch('copy')).rejects.toMatchObject({ status: 507 })
      finish()
      await first
      expect(h.backend.copy).toHaveBeenCalledTimes(1)
      expect(await used()).toBe(STORAGE_LIMIT_BYTES - 4)
    } finally {
      vi.useRealTimers()
    }
  })
})

// SvelteKit hands a route no body for a request without a Content-Type, whatever length it declares
describe('a request that brings no body', () => {
  const declared = 500 * 1024 ** 2
  const writes = [
    ['an upload, which is refused', () => inTenant(() => PUT(event('Docs/a.bin', { method: 'PUT', length: declared }))), 400],
    [
      'a last chunk, which is refused',
      () => {
        const query = `?${new URLSearchParams({ uploadId: 'up-1', finalPath: 'Docs/big.bin', chunkIndex: '0', totalChunks: '1', totalSize: '0' })}`
        return inTenant(() => POST(event('upload-chunk', { method: 'POST', length: declared, query })))
      },
      400,
    ],
  ] as const

  for (const [name, run, status] of writes) {
    it(`counts nothing for ${name}, whatever length it declares`, async () => {
      expect(await statusOf(run())).toBe(status)
      expect(await used()).toBe(STORAGE_LIMIT_BYTES - 1024 ** 3)
    })
  }
})

describe('the total a chunked upload names', () => {
  const total = 500 * 1024 ** 2

  it('counts as one request at most while the file is assembled, and in full once it succeeded', async () => {
    let finish: (v: { complete: boolean }) => void = () => undefined
    h.backend.uploadChunk.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    const upload = chunk({ totalSize: String(total) })
    await vi.waitFor(() => expect(h.backend.uploadChunk).toHaveBeenCalledTimes(1))
    expect(await used()).toBe(STORAGE_LIMIT_BYTES - 1024 ** 3 + 100 * 1024 ** 2)
    finish({ complete: true })
    await upload
    expect(await used()).toBe(STORAGE_LIMIT_BYTES - 1024 ** 3 + total)
  })

  it('leaves nothing counted when the assembly fails', async () => {
    h.backend.uploadChunk.mockRejectedValueOnce(new Error('down'))
    await expect(chunk({ totalSize: String(total) })).rejects.toMatchObject({ status: 502 })
    expect(await used()).toBe(STORAGE_LIMIT_BYTES - 1024 ** 3)
  })
})

describe('POST /api/files/upload-chunk', () => {
  it('refuses every chunk of a file that does not fit, by its total size', async () => {
    left(100)
    for (const chunkIndex of ['0', '1', '2']) {
      await expect(chunk({ chunkIndex, totalChunks: '3', totalSize: '101' })).rejects.toMatchObject({ status: 507 })
    }
    expect(h.backend.uploadChunk).not.toHaveBeenCalled()
  })

  it('refuses a chunk that brings more than is left, whatever total it names', async () => {
    left(2)
    await expect(chunk({ totalSize: '1' }, 3)).rejects.toMatchObject({ status: 507 })
    expect(h.backend.uploadChunk).not.toHaveBeenCalled()
  })

  it('counts the file once, with its last chunk', async () => {
    left(1000)
    await chunk({ chunkIndex: '0', totalChunks: '2', totalSize: '600' })
    expect(await used()).toBe(STORAGE_LIMIT_BYTES - 1000)
    await chunk({ chunkIndex: '1', totalChunks: '2', totalSize: '600' })
    expect(await used()).toBe(STORAGE_LIMIT_BYTES - 400)
    expect(h.backend.uploadChunk).toHaveBeenCalledTimes(2)
  })

  it('refuses a last chunk that names no total size', async () => {
    const without: Array<Record<string, string>> = [{}, { totalSize: '' }, { totalSize: '-1' }, { totalSize: '1.5' }, { totalSize: 'abc' }]
    for (const o of without) await expect(chunk(o)).rejects.toMatchObject({ status: 400 })
    expect(h.backend.uploadChunk).not.toHaveBeenCalled()
  })

  it('takes an earlier chunk without a total size by its own length', async () => {
    left(10)
    await chunk({ chunkIndex: '0', totalChunks: '2' })
    expect(h.backend.uploadChunk).toHaveBeenCalledTimes(1)
  })
})
