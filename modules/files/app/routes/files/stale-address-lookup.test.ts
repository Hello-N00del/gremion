// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

// An address from before a rename carries the old mount point; both page loaders look up the current address
// and redirect. The lookup is best effort: when it cannot be answered the page loads as it is. That must not
// be silent: the log says that the lookup failed, for which address, and why.
const h = vi.hoisted(() => ({
  lookup: vi.fn(),
  getFileId: vi.fn(),
  editorUrl: vi.fn(),
}))

vi.mock('$lib/server/files/unit-folders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/files/unit-folders')>()),
  currentAddress: h.lookup,
  resolveAddress: async (p: string) => ({ path: p, unit: null }),
}))
vi.mock('$lib/server/files/nextcloud-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/files/nextcloud-client')>()),
  createNextcloudClient: () => ({ getFileId: h.getFileId, getCollaboraEditorUrl: h.editorUrl }),
}))
// the folder page also asks Nextcloud whether the path is there: it is, for these tests
vi.mock('$lib/server/files/backend/resolve', () => ({ resolveFilesBackendOr503: () => ({ propfind: async () => [] }) }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))

import { load as loadFolder } from './[...path]/+page.server'
import { load as loadEditor } from './edit/[...path]/+page.server'

const STALE = 'Vorstand (80a707af7d-67ef440a)'
const down = new Error('nextcloud down')

describe('the lookup of the current address of a stale path', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    h.lookup.mockReset()
    h.getFileId.mockResolvedValue(42)
    h.editorUrl.mockResolvedValue({ editorUrl: 'http://collabora/edit', tokenTtl: 60 })
  })

  it('folder page: a failing lookup leaves the page as it is and is logged with the path and the cause', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    h.lookup.mockRejectedValue(down)
    // @ts-expect-error partial event mock
    const out = await loadFolder({ locals: { auth: async () => ({ user: { id: 'u1' } }) }, params: { path: `${STALE}/Protokolle` }, url: new URL('http://localhost/files/x') })
    expect(out).toMatchObject({ user: { id: 'u1' } })
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls[0])).toContain('could not be looked up')
    expect(log.mock.calls[0]).toContain(down)
  })

  it('folder page: a lookup that finds the folder still redirects, and logs nothing', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    h.lookup.mockResolvedValue('0192f0c4-1111-7000-8000-000000000001/Protokolle')
    // @ts-expect-error partial event mock
    await expect(loadFolder({ locals: {}, params: { path: `${STALE}/Protokolle` }, url: new URL('http://localhost/files/x?a=1') })).rejects.toMatchObject({ status: 302 })
    expect(log).not.toHaveBeenCalled()
  })

  it('editor page: a failing lookup leaves the page as it is and is logged with the path and the cause', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    h.lookup.mockRejectedValue(down)
    // @ts-expect-error partial event mock
    const out = await loadEditor({ locals: { user: { id: 'u1', roles: [], groups: [] } }, params: { path: `${STALE}/Plan.odt` }, url: new URL('http://localhost/files/edit/x') })
    expect(out).toMatchObject({ editorUrl: 'http://collabora/edit' })
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls[0])).toContain('could not be looked up')
    expect(log.mock.calls[0]).toContain(down)
  })
})
