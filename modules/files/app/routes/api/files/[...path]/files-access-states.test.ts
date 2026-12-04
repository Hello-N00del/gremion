// The files API tells the browser what a failed listing means, never a raw status:
//  - a unit's folder the member cannot open is "no folder access" (typed), not an anonymous 404;
//  - a folder size Nextcloud does not report is null (a dash), never 0;
//  - the top level of a unit's folder is never deleted here (it goes with the unit);
//  - a rename onto a name that is taken is a 409 with a plain German sentence.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextcloudResponseError } from '$lib/server/files/nextcloud-client'

const h = vi.hoisted(() => ({
  propfind: vi.fn(),
  del: vi.fn(),
  move: vi.fn(),
  resolve: vi.fn(),
  isRoot: vi.fn(),
  getUnit: vi.fn(),
  isMember: vi.fn(),
}))

vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: h.getUnit,
  isMemberOf: h.isMember,
  listOrgUnits: async () => [],
  getOrgUnitIdsForUser: async () => [],
}))

vi.mock('$lib/server/files/backend/resolve', () => ({
  resolveFilesBackendOr503: () => ({
    propfind: h.propfind, download: vi.fn(), upload: vi.fn(), delete: h.del, move: h.move, copy: vi.fn(), mkcol: vi.fn(),
  }),
}))
vi.mock('$lib/server/files/unit-folders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/files/unit-folders')>()),
  resolveAddress: h.resolve,
  isUnitFolderRoot: h.isRoot,
  listAllUnitFolders: async () => [],
}))

import { GET, DELETE, PATCH } from './+server'

const UID = '3f0c9c1e-6a53-4f6e-9a3b-2f4a1c7d8e90'
const UNIT = '0192f0c4-1111-7000-8000-000000000001'
const MOUNT = 'Vorstand (80a707af7d-67ef440a)'
const unit = { unitId: UNIT, name: 'Vorstand', mountPoint: MOUNT }
const upstream = (status: number) =>
  new NextcloudResponseError({ method: 'PROPFIND', path: '/x', status, contentType: 'application/xml', bodySnippet: '' })

function event(path: string, init: { method?: string; body?: unknown; roles?: string[] } = {}) {
  return {
    params: { path },
    locals: { user: { id: UID, email: '', name: 'A', roles: init.roles ?? ['member'], groups: [], loa: 0, authTime: 0 }, accessToken: 'tok', accessTokenExpires: null },
    url: new URL(`http://localhost/api/files/${path}`),
    request: new Request(`http://localhost/api/files/${path}`, {
      method: init.method ?? 'GET',
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  } as never
}

async function outcome(run: () => Promise<Response> | Response): Promise<{ status: number; text: string }> {
  try {
    const res = await run()
    return { status: res.status, text: await res.text() }
  } catch (e) {
    const err = e as { status?: number; body?: unknown }
    return { status: err.status ?? 500, text: JSON.stringify(err.body ?? {}) }
  }
}

beforeEach(() => {
  for (const m of [h.propfind, h.del, h.move, h.resolve, h.isRoot, h.getUnit, h.isMember]) m.mockReset()
  h.resolve.mockImplementation(async (p: string) => ({ path: p, unit: null }))
  h.isRoot.mockResolvedValue(false)
  h.getUnit.mockResolvedValue({ id: UNIT, visibility: 'all_members' })
  h.isMember.mockResolvedValue(false)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => vi.restoreAllMocks())

describe('GET: a unit folder the member cannot open', () => {
  beforeEach(() => {
    h.resolve.mockImplementation(async (p: string) => ({ path: p.replace(UNIT, MOUNT), unit }))
  })

  it('the top level answers a typed 403 "no_folder_access", no raw status text', async () => {
    h.propfind.mockRejectedValue(upstream(404))
    const { status, text } = await outcome(() => GET(event(UNIT)) as Promise<Response>)
    expect(status).toBe(403)
    expect(JSON.parse(text)).toMatchObject({ success: false, error: 'no_folder_access', reason: 'no_folder_access' })
    expect(text).not.toContain('HTTP')
    expect(text).not.toContain(MOUNT)
  })

  it('a path below it asks the top level too: the member has no access when the top level is not theirs either', async () => {
    h.propfind.mockRejectedValue(upstream(404))
    const { status, text } = await outcome(() => GET(event(`${UNIT}/Protokolle`)) as Promise<Response>)
    expect(status).toBe(403)
    expect(JSON.parse(text).reason).toBe('no_folder_access')
  })

  it('a missing path below a folder the member CAN open stays a plain 404', async () => {
    h.propfind.mockRejectedValueOnce(upstream(404)).mockResolvedValueOnce([])
    const { status, text } = await outcome(() => GET(event(`${UNIT}/Gibtsnicht`)) as Promise<Response>)
    expect(status).toBe(404)
    expect(text).not.toContain('no_folder_access')
  })

  describe('a unit that is visible to its own committee only', () => {
    beforeEach(() => {
      h.getUnit.mockResolvedValue({ id: UNIT, visibility: 'committee_only' })
      h.propfind.mockRejectedValue(upstream(404))
    })

    it('tells a member of another unit nothing about it: the same plain 404 as for a folder that is not there', async () => {
      const { status, text } = await outcome(() => GET(event(UNIT)) as Promise<Response>)
      expect(status).toBe(404)
      expect(text).not.toContain('no_folder_access')
    })

    it('a member of the unit whom Nextcloud does not show the folder yet gets the typed no-access answer', async () => {
      h.isMember.mockResolvedValue(true)
      const { status, text } = await outcome(() => GET(event(UNIT)) as Promise<Response>)
      expect(status).toBe(403)
      expect(JSON.parse(text).reason).toBe('no_folder_access')
    })

    it('a council admin gets the typed answer too', async () => {
      const { status } = await outcome(() => GET(event(UNIT, { roles: ['council-admin'] })) as Promise<Response>)
      expect(status).toBe(403)
    })

    it('a unit that cannot be read is answered as not found, never as "no access"', async () => {
      h.getUnit.mockRejectedValue(new Error('database down'))
      const { status } = await outcome(() => GET(event(UNIT)) as Promise<Response>)
      expect(status).toBe(404)
    })
  })

  it('an upstream failure that is neither a 404 nor a 403 is not read as "no access"', async () => {
    h.propfind.mockRejectedValue(upstream(500))
    const { status } = await outcome(() => GET(event(UNIT)) as Promise<Response>)
    expect(status).toBe(502)
  })
})

describe('GET: sizes', () => {
  it('a folder whose size Nextcloud does not report is null, a file keeps its size', async () => {
    h.propfind.mockResolvedValue([
      { href: `/remote.php/dav/files/${UID}/Sub`, displayName: 'Sub', isCollection: true, contentLength: null, contentType: null, etag: '"a"', lastModified: 'Wed, 03 Dec 2025 10:00:00 GMT' },
      { href: `/remote.php/dav/files/${UID}/a.txt`, displayName: 'a.txt', isCollection: false, contentLength: 12, contentType: 'text/plain', etag: '"b"', lastModified: 'Wed, 03 Dec 2025 10:00:00 GMT' },
    ])
    const { text } = await outcome(() => GET(event('')) as Promise<Response>)
    const files = JSON.parse(text).files as Array<{ name: string; size: number | null }>
    expect(files.find((f) => f.name === 'Sub')?.size).toBeNull()
    expect(files.find((f) => f.name === 'a.txt')?.size).toBe(12)
  })
})

describe('DELETE: the top level of a unit folder', () => {
  it('is refused with the fixed sentence and nothing is deleted', async () => {
    h.isRoot.mockResolvedValue(true)
    const { status, text } = await outcome(() => DELETE(event(UNIT, { method: 'DELETE' })) as Promise<Response>)
    expect(status).toBe(403)
    expect(text).toContain('Gremiums')
    expect(h.del).not.toHaveBeenCalled()
  })

  it('a folder or file below it is deleted as before', async () => {
    h.del.mockResolvedValue(undefined)
    const { status } = await outcome(() => DELETE(event(`${UNIT}/Alt`, { method: 'DELETE' })) as Promise<Response>)
    expect(status).toBe(200)
    expect(h.del).toHaveBeenCalledTimes(1)
  })
})

describe('PATCH rename onto a taken name', () => {
  it('answers 409 with a plain German sentence, not the 502 "storage unreachable"', async () => {
    h.move.mockRejectedValue(upstream(412))
    const { status, text } = await outcome(
      () => PATCH(event('Ordner/a.txt', { method: 'PATCH', body: { action: 'rename', destination: 'Ordner/b.txt' } })) as Promise<Response>,
    )
    expect(status).toBe(409)
    expect(text).toContain('schon')
    expect(text).not.toContain('Dokumentenspeicher')
  })

  it('asks about the unit folders once: source, top-level question and destination share one lookup', async () => {
    h.move.mockResolvedValue(undefined)
    await outcome(
      () => PATCH(event(`${UNIT}/a.txt`, { method: 'PATCH', body: { action: 'rename', destination: `${UNIT}/b.txt` } })) as Promise<Response>,
    )
    const lookups = [...h.resolve.mock.calls.map((c) => c[3]), ...h.isRoot.mock.calls.map((c) => c[1])]
    expect(lookups).toHaveLength(3)
    expect(lookups.every((l) => l !== undefined && l === lookups[0])).toBe(true)
  })

  it('any other upstream failure of a rename is still a 502', async () => {
    h.move.mockRejectedValue(upstream(500))
    const { status } = await outcome(
      () => PATCH(event('Ordner/a.txt', { method: 'PATCH', body: { action: 'rename', destination: 'Ordner/b.txt' } })) as Promise<Response>,
    )
    expect(status).toBe(502)
  })
})
