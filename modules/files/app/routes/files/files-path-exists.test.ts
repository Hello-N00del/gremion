// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextcloudResponseError } from '$lib/server/files/nextcloud-client'

// /files/<path> used to answer 200 with an empty folder (and upload actions) for a path that is not there. The
// page loader now asks Nextcloud, as the member, whether the path exists and answers 404 when it does not.
const h = vi.hoisted(() => ({
  propfind: vi.fn(),
  backend: undefined as unknown,
  resolve: vi.fn(),
  lookup: vi.fn(),
}))

vi.mock('$lib/server/files/backend/resolve', () => ({
  resolveFilesBackendOr503: () => h.backend,
}))
vi.mock('$lib/server/files/stale-address', () => ({ lookupCurrentAddress: h.lookup }))
// the visibility of the unit decides whether the member may be told it exists (folder-access.ts mayLearnOfUnit)
const visible = vi.hoisted(() => ({ visibility: 'all_members' as 'all_members' | 'committee_only', member: false }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: async (id: string) => ({ id, visibility: visible.visibility }),
  isMemberOf: async () => visible.member,
}))
vi.mock('$lib/server/files/unit-folders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/files/unit-folders')>()),
  resolveAddress: h.resolve,
}))

import { load } from './[...path]/+page.server'
import { FOLDER_GONE } from '$lib/files/folder-gone'

const UID = '3f0c9c1e-6a53-4f6e-9a3b-2f4a1c7d8e90'
const UNIT = '0192f0c4-1111-7000-8000-000000000001'
const MOUNT = 'Vorstand (80a707af7d-67ef440a)'
const upstream = (status: number) =>
  new NextcloudResponseError({ method: 'PROPFIND', path: '/x', status, contentType: 'application/xml', bodySnippet: '' })

function run(path: string, user: { id: string; roles: string[] } | null = { id: UID, roles: ['member'] }) {
  const event = {
    locals: { auth: async () => (user ? { user } : null), accessToken: 'tok' },
    params: { path },
    url: new URL(`http://localhost/files/${path}`),
  }
  return (load as unknown as (e: typeof event) => Promise<{ user?: unknown }>)(event)
}

async function failure(p: Promise<unknown>): Promise<{ status?: number; body?: { message?: string } }> {
  try {
    await p
  } catch (e) {
    return e as { status?: number; body?: { message?: string } }
  }
  return {}
}

let logged: unknown[][]
beforeEach(() => {
  h.propfind.mockReset()
  h.resolve.mockReset()
  h.lookup.mockReset()
  h.lookup.mockResolvedValue(null)
  h.resolve.mockImplementation(async (p: string) => ({ path: p, unit: null }))
  h.backend = { propfind: h.propfind }
  logged = []
  vi.spyOn(console, 'error').mockImplementation((...a) => {
    logged.push(a)
  })
})

describe('the folder page asks whether the path is there', () => {
  it('a path that does not exist answers 404 with the folder-gone marker (the page words it in the language of the person)', async () => {
    h.propfind.mockRejectedValue(upstream(404))
    const err = await failure(run('Gibt/es/nicht'))
    expect(err.status).toBe(404)
    expect(err.body?.message).toBe(FOLDER_GONE)
  })

  it('an upstream 403 is "no access", not "gone": the page loads and the browser says so (only a 404 is the 404 page)', async () => {
    h.propfind.mockRejectedValue(upstream(403))
    expect(await run('Fremd/Ordner')).toMatchObject({ user: { id: UID } })
  })

  it('asks as the member, about the path itself, without reading the folder (Depth 0)', async () => {
    h.propfind.mockResolvedValue([])
    await run('Ordner')
    expect(h.propfind).toHaveBeenCalledTimes(1)
    expect(h.propfind.mock.calls[0][0]).toBe(`/remote.php/dav/files/${UID}/Ordner`)
    expect(h.propfind.mock.calls[0][1]).toBe(UID)
    expect(h.propfind.mock.calls[0][2]).toBe('0')
  })

  it('a path that exists loads the page', async () => {
    h.propfind.mockResolvedValue([])
    expect(await run('Ordner')).toMatchObject({ user: { id: UID } })
  })

  it('a stale address still redirects first, and asks Nextcloud nothing', async () => {
    h.lookup.mockResolvedValue(`${UNIT}/Protokolle`)
    const err = await failure(run(`${MOUNT}/Protokolle`))
    expect((err as { status?: number }).status).toBe(302)
    expect(h.propfind).not.toHaveBeenCalled()
  })

  it('a failure that is not "not there" (Nextcloud down) loads the page as before and is logged once', async () => {
    h.propfind.mockRejectedValue(upstream(500))
    expect(await run('Ordner')).toMatchObject({ user: { id: UID } })
    expect(logged).toHaveLength(1)
    expect(JSON.stringify(logged[0])).not.toContain(UID)
  })

  it('a failure of our own (a TypeError) is logged as its name, with the status when there is one, and no person id', async () => {
    h.propfind.mockRejectedValue(new TypeError('backend.propfind is not a function'))
    expect(await run('Ordner')).toMatchObject({ user: { id: UID } })
    expect(logged).toHaveLength(1)
    const line = JSON.stringify(logged[0])
    expect(line).toContain('folder-page')
    expect(line).toContain('TypeError')
    expect(line).not.toContain(UID)
    logged.length = 0
    h.propfind.mockRejectedValue(upstream(500))
    await run('Ordner')
    expect(JSON.stringify(logged[0])).toContain('500')
    expect(JSON.stringify(logged[0])).toContain('NextcloudResponseError')
  })

  it("an address that carries a customer's key is not put to Nextcloud from the page: it loads, and the files API answers it", async () => {
    expect(await run(`${MOUNT}/Protokolle`)).toMatchObject({ user: { id: UID } })
    expect(await run(MOUNT)).toMatchObject({ user: { id: UID } })
    expect(h.propfind).not.toHaveBeenCalled()
  })

  it('a name that looks percent-encoded is asked of Nextcloud as it is written', async () => {
    h.propfind.mockRejectedValue(upstream(404))
    expect((await failure(run(encodeURIComponent(MOUNT)))).status).toBe(404)
    expect(h.propfind.mock.calls[0][0]).toBe(`/remote.php/dav/files/${UID}/${encodeURIComponent(encodeURIComponent(MOUNT))}`)
  })

  it('a guest has no Nextcloud account: nothing is asked, the page loads as before', async () => {
    expect(await run('Ordner', { id: UID, roles: ['guest'] })).toMatchObject({ user: { id: UID } })
    expect(h.propfind).not.toHaveBeenCalled()
  })

  it('without a session nothing is asked (the guard answers sign-in)', async () => {
    expect(await run('Ordner', null)).toMatchObject({})
    expect(h.propfind).not.toHaveBeenCalled()
  })

  it('a files backend that is not configured (503) loads the page as before', async () => {
    h.backend = new Response(null, { status: 503 })
    expect(await run('Ordner')).toMatchObject({ user: { id: UID } })
    expect(h.propfind).not.toHaveBeenCalled()
  })
})

describe('below the folder of a unit', () => {
  beforeEach(() => {
    visible.visibility = 'all_members'
    visible.member = false
    h.resolve.mockImplementation(async (p: string) => ({ path: p.replace(UNIT, MOUNT), unit: { unitId: UNIT, name: 'Vorstand', mountPoint: MOUNT } }))
  })

  it('a unit that is visible to its own committee only answers a non-member 404, like a folder that is not there', async () => {
    visible.visibility = 'committee_only'
    h.propfind.mockRejectedValue(upstream(404))
    expect((await failure(run(UNIT))).status).toBe(404)
    expect((await failure(run(`${UNIT}/Protokolle`))).status).toBe(404)
  })

  it('... and a refused (403) top level of such a unit answers the same, so the two statuses cannot tell them apart', async () => {
    visible.visibility = 'committee_only'
    h.propfind.mockRejectedValue(upstream(403))
    expect((await failure(run(UNIT))).status).toBe(404)
  })

  it('a member of such a unit who has no folder rights keeps the no-access state: the page loads', async () => {
    visible.visibility = 'committee_only'
    visible.member = true
    h.propfind.mockRejectedValue(upstream(404))
    expect(await run(UNIT)).toMatchObject({ user: { id: UID } })
  })

  it('a folder of a unit the member cannot open loads the page: the browser then shows the no-access state, not a 404 page', async () => {
    h.propfind.mockRejectedValue(upstream(404))
    expect(await run(UNIT)).toMatchObject({ user: { id: UID } })
    expect(await run(`${UNIT}/Protokolle`)).toMatchObject({ user: { id: UID } })
  })

  it('a missing path below a unit folder the member CAN open is a 404', async () => {
    h.propfind.mockRejectedValueOnce(upstream(404)).mockResolvedValueOnce([])
    const err = await failure(run(`${UNIT}/Gibtsnicht`))
    expect(err.status).toBe(404)
  })
})
