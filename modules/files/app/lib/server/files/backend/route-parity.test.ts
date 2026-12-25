// gremion-ui/src/lib/server/files/backend/route-parity.test.ts
// TDD seam test (mirrors calendar/content backend/route-parity intent for the
// files subsystem). With FILES_BACKEND unset the factory returns the INPROCESS
// client and every WebDAV op delegates to the existing kernel
// `createNextcloudClient` path UNCHANGED (byte-identical to the pre-seam route),
// and the chunked-upload assembly runs its own fetches with the same token.
//
// This is the RED test: it fails until port + inprocess-client + index + resolve
// exist. It pins the delegation contract so the flag-OFF default can never drift
// away from byte-identical monolith behavior.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// The inprocess client wraps createNextcloudClient() — mock it so we can observe
// pass-through delegation of every browser WebDAV op. NextcloudResponseError is
// re-exported through the seam, so the mock must also provide the class.
const { mkClient, ncMethods } = vi.hoisted(() => {
  const ncMethods = {
    propfind: vi.fn(),
    download: vi.fn(),
    upload: vi.fn(),
    mkcol: vi.fn(),
    delete: vi.fn(),
    move: vi.fn(),
    copy: vi.fn(),
  }
  return { ncMethods, mkClient: vi.fn(() => ncMethods) }
})

vi.mock('$lib/server/files/nextcloud-client', () => ({
  createNextcloudClient: mkClient,
  NextcloudResponseError: class NextcloudResponseError extends Error {},
}))

// The chunked-upload assembly resolves NC env via serviceEnv and uses the global fetch. Mock both
// (mirrors upload-chunk.test.ts).
const envState: { values: Record<string, string | undefined> } = {
  values: {
    NEXTCLOUD_URL: 'https://cloud.example.com',
    NEXTCLOUD_ADMIN_USER: 'admin',
    NEXTCLOUD_ADMIN_PASSWORD: 'admin-secret',
  },
}
// TASK-205a: the Nextcloud endpoint comes through the serviceEnv seam, so the test drives the seam.
vi.mock('$lib/server/env/service-env', () => ({
  serviceEnv: (name: string) => envState.values[name],
}))

const fetchMock = vi.fn()

beforeEach(() => {
  delete process.env.FILES_BACKEND
  for (const fn of Object.values(ncMethods)) fn.mockReset()
  mkClient.mockClear()
  envState.values = {
    NEXTCLOUD_URL: 'https://cloud.example.com',
    NEXTCLOUD_ADMIN_USER: 'admin',
    NEXTCLOUD_ADMIN_PASSWORD: 'admin-secret',
  }
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('files backend seam — FILES_BACKEND unset → inprocess delegation', () => {
  it('getFilesBackend() returns the inprocess client', async () => {
    const { getFilesBackend } = await import('./index')
    expect(getFilesBackend().kind).toBe('inprocess')
  })

  it('resolveFilesBackendOr503() returns the inprocess client (not a Response)', async () => {
    const { resolveFilesBackendOr503 } = await import('./resolve')
    const resolved = resolveFilesBackendOr503()
    expect(resolved).not.toBeInstanceOf(Response)
    expect((resolved as { kind: string }).kind).toBe('inprocess')
  })

  it('constructs createNextcloudClient with the per-request webdavBearer on first op', async () => {
    ncMethods.propfind.mockResolvedValue([])
    const { getFilesBackend } = await import('./index')
    // NC is built lazily on the first WebDAV op (byte-identical to the route's
    // single per-request `const nc = createNextcloudClient({...})`).
    await getFilesBackend({ webdavBearer: 'kc-access-token' }).propfind('/remote.php/dav/files/u/', 'u')
    expect(mkClient).toHaveBeenCalledWith({ webdavBearer: 'kc-access-token' })
  })

  it('propfind delegates to createNextcloudClient().propfind unchanged', async () => {
    ncMethods.propfind.mockResolvedValue([{ href: '/remote.php/dav/files/u/A' }])
    const { getFilesBackend } = await import('./index')
    const out = await getFilesBackend({ webdavBearer: 't' }).propfind(
      '/remote.php/dav/files/u/Docs',
      'u',
    )
    expect(ncMethods.propfind).toHaveBeenCalledWith('/remote.php/dav/files/u/Docs', 'u')
    expect(out).toEqual([{ href: '/remote.php/dav/files/u/A' }])
  })

  it('propfind passes a depth on when one is asked for (the existence probe reads nothing below the path)', async () => {
    ncMethods.propfind.mockResolvedValue([])
    const { getFilesBackend } = await import('./index')
    await getFilesBackend({ webdavBearer: 't' }).propfind('/remote.php/dav/files/u/Docs', 'u', '0')
    expect(ncMethods.propfind).toHaveBeenCalledWith('/remote.php/dav/files/u/Docs', 'u', '0')
  })

  it('download delegates to createNextcloudClient().download unchanged', async () => {
    const resp = new Response('bytes')
    ncMethods.download.mockResolvedValue(resp)
    const { getFilesBackend } = await import('./index')
    const out = await getFilesBackend().download('/remote.php/dav/files/u/f.pdf', 'u')
    expect(ncMethods.download).toHaveBeenCalledWith('/remote.php/dav/files/u/f.pdf', 'u')
    expect(out).toBe(resp)
  })

  it('upload delegates to createNextcloudClient().upload unchanged', async () => {
    ncMethods.upload.mockResolvedValue(undefined)
    const { getFilesBackend } = await import('./index')
    const body = new ReadableStream()
    await getFilesBackend().upload('/remote.php/dav/files/u/f.txt', 'u', body, 'text/plain')
    expect(ncMethods.upload).toHaveBeenCalledWith('/remote.php/dav/files/u/f.txt', 'u', body, 'text/plain')
  })

  it('mkcol delegates to createNextcloudClient().mkcol unchanged', async () => {
    ncMethods.mkcol.mockResolvedValue(undefined)
    const { getFilesBackend } = await import('./index')
    await getFilesBackend().mkcol('/remote.php/dav/files/u/NewDir', 'u')
    expect(ncMethods.mkcol).toHaveBeenCalledWith('/remote.php/dav/files/u/NewDir', 'u')
  })

  it('delete delegates to createNextcloudClient().delete unchanged', async () => {
    ncMethods.delete.mockResolvedValue(undefined)
    const { getFilesBackend } = await import('./index')
    await getFilesBackend().delete('/remote.php/dav/files/u/f.txt', 'u')
    expect(ncMethods.delete).toHaveBeenCalledWith('/remote.php/dav/files/u/f.txt', 'u')
  })

  it('move delegates to createNextcloudClient().move unchanged', async () => {
    ncMethods.move.mockResolvedValue(undefined)
    const { getFilesBackend } = await import('./index')
    await getFilesBackend().move(
      '/remote.php/dav/files/u/old.txt',
      '/remote.php/dav/files/u/new.txt',
      'u',
    )
    expect(ncMethods.move).toHaveBeenCalledWith(
      '/remote.php/dav/files/u/old.txt',
      '/remote.php/dav/files/u/new.txt',
      'u',
    )
  })

  it('copy delegates to createNextcloudClient().copy unchanged', async () => {
    ncMethods.copy.mockResolvedValue(undefined)
    const { getFilesBackend } = await import('./index')
    await getFilesBackend().copy(
      '/remote.php/dav/files/u/a.txt',
      '/remote.php/dav/files/u/b.txt',
      'u',
    )
    expect(ncMethods.copy).toHaveBeenCalledWith(
      '/remote.php/dav/files/u/a.txt',
      '/remote.php/dav/files/u/b.txt',
      'u',
    )
  })

  it('uploadChunk assembles with the person\'s token (PUT then MOVE on last chunk)', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('', { status: 201 })) // PUT chunk
      .mockResolvedValueOnce(new Response('', { status: 201 })) // MOVE assemble
    const { getFilesBackend } = await import('./index')
    const res = await getFilesBackend({ webdavBearer: 'tok-alice' }).uploadChunk({
      userId: 'kc-sub-alice',
      uploadId: 'abc123',
      chunkIndex: 2,
      totalChunks: 3,
      sanitizedPath: 'Docs/big.zip',
      totalSize: '12345',
      body: null,
    })
    expect(res).toEqual({ complete: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [putUrl, putInit] = fetchMock.mock.calls[0]
    expect(putUrl).toBe(
      'https://cloud.example.com/remote.php/dav/uploads/kc-sub-alice/abc123/00003',
    )
    expect(putInit.method).toBe('PUT')
    expect(putInit.headers.Authorization).toBe('Bearer tok-alice')
    const [moveUrl, moveInit] = fetchMock.mock.calls[1]
    expect(moveUrl).toBe(
      'https://cloud.example.com/remote.php/dav/uploads/kc-sub-alice/abc123/.file',
    )
    expect(moveInit.method).toBe('MOVE')
    expect(moveInit.headers.Destination).toBe(
      'https://cloud.example.com/remote.php/dav/files/kc-sub-alice/Docs/big.zip',
    )
    // NC path is NOT touched by createNextcloudClient — the chunk sequence is the client's own fetches.
    expect(mkClient).not.toHaveBeenCalled()
  })

  // A header holds no character outside printable ASCII, and a raw # or ? would end the URL path.
  const SPECIAL = 'Anträge #2/100% Wer? Wie? a%20b €.pdf'
  const SPECIAL_ENCODED = 'Antr%C3%A4ge%20%232/100%25%20Wer%3F%20Wie%3F%20a%2520b%20%E2%82%AC.pdf'

  it('uploadChunk sends the Destination of the assembled file encoded once, segment by segment', async () => {
    fetchMock.mockImplementation(async () => new Response('', { status: 201 }))
    const { getFilesBackend } = await import('./index')
    await getFilesBackend({ webdavBearer: 'tok' }).uploadChunk({
      userId: 'u', uploadId: 'abc123', chunkIndex: 0, totalChunks: 1, sanitizedPath: SPECIAL, totalSize: null, body: null,
    })
    expect(fetchMock.mock.calls.at(-1)![1].headers.Destination).toBe(
      `https://cloud.example.com/remote.php/dav/files/u/${SPECIAL_ENCODED}`,
    )
  })

  it('the service client sends the final path in its header encoded once, segment by segment', async () => {
    vi.stubEnv('FILES_SERVICE_URL', 'http://files.test')
    vi.stubEnv('INTERNAL_FILES_SECRET', 'leaf-secret')
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({ complete: true }))
    const { ServiceFilesClient } = await import('./service-client')
    const { runWithTenant } = await import('$lib/server/tenant/context')
    const client = new ServiceFilesClient({ fetchImpl: fetchImpl as typeof fetch })
    await runWithTenant({ id: 'tenant-a', slug: 'tenant-a' } as never, () =>
      client.uploadChunk({ userId: 'u', uploadId: 'abc123', chunkIndex: 0, totalChunks: 1, sanitizedPath: SPECIAL, totalSize: null, body: null }),
    )
    expect((fetchImpl.mock.calls[0][1]!.headers as Record<string, string>)['x-final-path']).toBe(SPECIAL_ENCODED)
    vi.unstubAllEnvs()
  })

  it('uploadChunk throws a 500 when NC env is missing (before any fetch)', async () => {
    envState.values = {}
    const { getFilesBackend } = await import('./index')
    await expect(
      getFilesBackend().uploadChunk({
        userId: 'u',
        uploadId: 'abc123',
        chunkIndex: 0,
        totalChunks: 1,
        sanitizedPath: 'f.bin',
        totalSize: null,
        body: null,
      }),
    ).rejects.toMatchObject({ status: 500 })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
