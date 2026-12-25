/**
 * Names with %, #, ?, +, blanks and umlauts through the files routes: a name stays the name the member typed.
 *
 * The real route handlers and the real in-process Nextcloud client talk to a fake Nextcloud that decodes each
 * request URL once, as Nextcloud does. The route parameter is built from the address the way SvelteKit builds
 * it (one decode), so no test can pass by handing a route a value the router would never hand it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'

const NC_ENV: Record<string, string> = {
  NEXTCLOUD_URL: 'http://nc.test',
  NEXTCLOUD_ADMIN_USER: 'admin',
  NEXTCLOUD_ADMIN_PASSWORD: 'admin-pw',
}
vi.mock('$lib/server/env/service-env', () => ({ serviceEnv: (name: string) => NC_ENV[name] }))
const db = vi.hoisted(() => ({
  units: [] as Array<{ id: string; name: string; wants_nextcloud_folder: boolean; visibility: 'all_members' }>,
  ledger: new Map<string, string>(),
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: async () => db.units,
  getOrgUnit: async (id: string) => db.units.find((u) => u.id === id) ?? null,
  isMemberOf: async () => false,
  getOrgUnitIdsForUser: async () => [],
}))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({
  getResource: async (unitId: string) => (db.ledger.has(unitId) ? { external_id: db.ledger.get(unitId) } : null),
}))

// The storage limit has its own tests (storage-limit.test.ts, storage-limit.routes.test.ts): here it lets everything
// through. The size a copy reads is not stubbed: it goes to the fake by the literal name.
vi.mock('$lib/server/files/storage-limit', () => ({ assertRoomFor: async () => () => undefined, incomingBytes: () => 0 }))

import { GET as listOrDownload, PUT, DELETE, PATCH } from './[...path]/+server'
import { POST as uploadChunk, GET as entryGet, PUT as entryPut, PATCH as entryPatch, DELETE as entryDelete } from './upload-chunk/+server'
import { GET as editToken } from './edit-token/[...path]/+server'
import { load as editPage } from '../../files/edit/[...path]/+page.server'
import { load as filesPathPage } from '../../files/[...path]/+page.server'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'
import { tenantKey, unitMountPoint } from '$lib/server/files/namespace'

const UID = 'a1a1a1a1-0000-4000-8000-00000000000a'
const ROOT = `/remote.php/dav/files/${UID}`
const USER = { id: UID, email: '', name: 'A', roles: [Role.Member], groups: [], loa: 0, authTime: 0 } as SessionUser

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64')

/** A Nextcloud with one member's files. Keys are paths below the member's root; a folder ends in "/". */
class FakeNextcloud {
  readonly files = new Map<string, string>()
  /** every request: the method, the decoded path and the decoded Destination */
  readonly requests: Array<{ method: string; path: string; destination: string | null; rawDestination: string | null }> = []
  readonly folders: Array<{ id: number; mount_point: string; groups: Record<string, number> }> = []
  private chunks: string[] = []
  private opened = ''

  /** The files and folders there are, sorted. */
  names(): string[] {
    return [...this.files.keys()].sort()
  }

  async handle(input: string, init: RequestInit = {}): Promise<Response> {
    const u = new URL(input)
    const path = decodeURIComponent(u.pathname)
    const method = String(init.method ?? 'GET')
    const dest = new Headers(init.headers as HeadersInit).get('Destination')
    const destination = dest ? decodeURIComponent(new URL(dest).pathname) : null
    this.requests.push({ method, path, destination, rawDestination: dest })
    const body = async () => new Response(init.body as BodyInit).text()

    if (path === '/index.php/apps/groupfolders/folders') return Response.json({ ocs: { meta: { statuscode: 100 }, data: this.folders } })
    if (path === '/ocs/v2.php/apps/richdocuments/api/v1/document') return Response.json({ ocs: { data: { url: 'http://nc.test/apps/richdocuments/direct/abc' } } })
    if (path === '/apps/richdocuments/direct/abc') {
      return new Response(
        `<input type="hidden" id="initial-state-richdocuments-document" value="${b64({ token: 't', token_ttl: 1999999999, urlsrc: 'https://office.example/office/browser/x/cool.html?', fileId: '42' })}">` +
          `<input type="hidden" id="initial-state-richdocuments-wopi_callback_url" value="${b64('http://nc.test')}">`,
      )
    }
    if (path.startsWith(`/remote.php/dav/uploads/${UID}/`)) {
      if (method === 'PUT') this.chunks.push(await body())
      if (method === 'MOVE' && destination?.startsWith(`${ROOT}/`)) this.files.set(destination.slice(ROOT.length + 1), this.chunks.join(''))
      return new Response(null, { status: 201 })
    }
    if (path !== ROOT && !path.startsWith(`${ROOT}/`)) return new Response('forbidden', { status: 403 })

    const rel = path.slice(ROOT.length + 1).replace(/\/$/, '')
    const isDir = rel === '' || this.files.has(`${rel}/`)
    const under = [...this.files.keys()].filter((k) => k === rel || k.startsWith(`${rel}/`))
    if (method === 'PROPFIND') {
      if (!isDir && !this.files.has(rel)) return new Response('not found', { status: 404 })
      this.opened = rel
      const depth = new Headers(init.headers as HeadersInit).get('Depth')
      const children = depth === '0' ? [] : [...this.files.keys()].filter((k) => {
        const rest = rel === '' ? k : k.startsWith(`${rel}/`) ? k.slice(rel.length + 1) : ''
        return rest !== '' && !rest.replace(/\/$/, '').includes('/')
      })
      const row = (key: string) => {
        const dir = key === '' || key.endsWith('/')
        const href = `${ROOT}/${key}`.split('/').map(encodeURIComponent).join('/')
        const name = key.replace(/\/$/, '').split('/').pop()
        return `<d:response><d:href>${href}</d:href><d:propstat><d:prop><oc:fileid>42</oc:fileid><d:displayname>${name}</d:displayname><d:getlastmodified>Mon, 09 Nov 2026 10:00:00 GMT</d:getlastmodified><d:resourcetype>${dir ? '<d:collection/>' : ''}</d:resourcetype>${dir ? '' : `<d:getcontentlength>${this.files.get(key)?.length ?? 0}</d:getcontentlength>`}</d:prop></d:propstat></d:response>`
      }
      const rows = [row(isDir && rel !== '' ? `${rel}/` : rel), ...children.map(row)]
      return new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${rows.join('')}</d:multistatus>`, { status: 207 })
    }
    if (method === 'GET') return this.files.has(rel) ? new Response(this.files.get(rel)) : new Response('not found', { status: 404 })
    if (method === 'PUT') {
      this.files.set(rel, await body())
      return new Response(null, { status: 201 })
    }
    if (method === 'MKCOL') {
      this.files.set(`${rel}/`, '')
      return new Response(null, { status: 201 })
    }
    if (under.length === 0) return new Response('not found', { status: 404 })
    if (method === 'DELETE') {
      for (const k of under) this.files.delete(k)
      return new Response(null, { status: 204 })
    }
    if ((method === 'MOVE' || method === 'COPY') && destination?.startsWith(`${ROOT}/`)) {
      const to = destination.slice(ROOT.length + 1)
      for (const k of under) {
        this.files.set(to + k.slice(rel.length), this.files.get(k)!)
        if (method === 'MOVE') this.files.delete(k)
      }
      return new Response(null, { status: 201 })
    }
    return new Response('not implemented in the fake', { status: 501 })
  }
}

let nc: FakeNextcloud

beforeEach(() => {
  delete process.env.FILES_BACKEND
  db.units = []
  db.ledger.clear()
  nc = new FakeNextcloud()
  vi.stubGlobal('fetch', vi.fn((input: string | URL, init?: RequestInit) => nc.handle(String(input), init)))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A literal path as the browser writes it into an address. */
const address = (path: string) => path.split('/').map(encodeURIComponent).join('/')
/** What SvelteKit hands a route for that part of the address: decoded once. */
const routeParam = (encoded: string) => decodeURIComponent(encoded.split('%25').map((part) => decodeURI(part)).join('%25'))

type Handler = (e: never) => unknown
function event(path: string, opts: { method?: string; body?: string; query?: string; route?: string } = {}) {
  const encoded = address(path)
  const url = new URL(`http://localhost${opts.route ?? '/api/files/'}${encoded}${opts.query ?? ''}`)
  return {
    params: { path: routeParam(encoded) },
    locals: { user: USER, accessToken: 'tok-A', accessTokenExpires: null, auth: async () => ({ user: USER }) },
    url,
    request: new Request(url, { method: opts.method ?? 'GET', ...(opts.body !== undefined ? { body: opts.body } : {}) }),
  } as never
}
const call = <T = Response>(h: unknown, e: never) => Promise.resolve((h as Handler)(e)) as Promise<T>

const list = async (path: string) => (await (await call(listOrDownload, event(path))).json()) as { files: Array<{ name: string; path: string; is_dir: boolean }> }
const upload = (path: string, content: string) => call(PUT, event(path, { method: 'PUT', body: content }))
const remove = (path: string) => call(DELETE, event(path, { method: 'DELETE' }))
/** A rename or move as the browser sends it: `destination` as it is written into the JSON body. */
const patch = (path: string, destination: unknown, action = 'rename') =>
  call(PATCH, event(path, { method: 'PATCH', body: JSON.stringify({ action, destination }) }))
const chunk = (finalPath: string, content: string) =>
  call(uploadChunk, event('', { route: '/api/files/upload-chunk', method: 'POST', body: content, query: `?uploadId=up-1&chunkIndex=0&totalChunks=1&totalSize=${content.length}&finalPath=${encodeURIComponent(finalPath)}` }))

const FOLDER = '50% Anträge'
// The folder and the name, and the name a second decode would turn it into, where there is one.
const NAMES: Array<[folder: string, name: string, readsAs: string | null]> = [
  ['Anträge', '100%.pdf', null],
  ['Anträge', 'a%20b.pdf', 'a b.pdf'],
  ['Anträge', 'x%2541.pdf', 'xA.pdf'],
  ['Anträge', 'q#?+ ü.odt', null],
  [FOLDER, 'Plan.odt', null],
]

describe.each(NAMES)('in %j, %j keeps its name', (folder, name, readsAs) => {
  const path = `${folder}/${name}`
  const bystander = readsAs ? `${folder}/${readsAs}` : `${folder}/other.pdf`

  beforeEach(() => {
    nc.files.set(`${folder}/`, '')
    nc.files.set(bystander, 'bystander')
  })

  it('through upload, listing and download', async () => {
    await upload(path, 'content')
    expect(nc.names()).toEqual([`${folder}/`, bystander, path].sort())

    const entry = (await list(folder)).files.find((f) => f.name === name)!
    expect(entry.path).toBe(address(path))

    const res = await call(listOrDownload, event(path))
    expect(await res.text()).toBe('content')
    expect(res.headers.get('Content-Disposition')).toBe(`attachment; filename*=UTF-8''${encodeURIComponent(name)}`)
  })

  it('through the chunked upload', async () => {
    await chunk(path, 'content')
    expect(nc.files.get(path)).toBe('content')
    expect(nc.files.get(bystander)).toBe('bystander')
    // the Destination header carries the name encoded once, segment by segment
    expect(new URL(nc.requests.at(-1)!.rawDestination!).pathname).toBe(`${ROOT}/${address(path)}`)
  })

  it('through rename, move and delete', async () => {
    nc.files.set(path, 'content')
    nc.files.set('Archiv/', '')

    await patch(path, address(`${folder}/neu ${name}`))
    expect(nc.names()).toEqual([`${folder}/`, bystander, `${folder}/neu ${name}`, 'Archiv/'].sort())
    await patch(`${folder}/neu ${name}`, address(`Archiv/${name}`), 'move')
    expect(nc.names()).toEqual([`${folder}/`, bystander, `Archiv/${name}`, 'Archiv/'].sort())
    await patch(`Archiv/${name}`, address(path), 'copy')
    expect(nc.files.get(path)).toBe('content')

    await remove(path)
    expect(nc.names()).toEqual([`${folder}/`, bystander, `Archiv/${name}`, 'Archiv/'].sort())
  })

  it('through the editor: the page load and a fresh token', async () => {
    nc.files.set(path, 'content')
    const data = await call<{ fileName: string; paramPath: string; backPath: string }>(editPage, event(path, { route: '/files/edit/' }))
    expect(data.fileName).toBe(name)
    expect(data.paramPath).toBe(path)
    expect(data.backPath).toBe(`/files/${address(folder)}`)
    const res = await call(editToken, event(path, { route: '/api/files/edit-token/' }))
    expect(res.status).toBe(200)
    expect(nc.requests.filter((r) => r.method === 'PROPFIND').map((r) => r.path)).toEqual([`${ROOT}/${path}`, `${ROOT}/${path}`])
  })
})

describe('a folder with % in its name', () => {
  it('is made, opened by its page and deleted under that name', async () => {
    await call(PUT, event(FOLDER, { method: 'PUT', query: '?mkdir=true' }))
    expect(nc.names()).toEqual([`${FOLDER}/`])
    await expect(call(filesPathPage, event(FOLDER, { route: '/files/' }))).resolves.toBeTruthy()
    expect(nc.requests.at(-1)).toMatchObject({ method: 'PROPFIND', path: `${ROOT}/${FOLDER}` })
    await remove(FOLDER)
    expect(nc.names()).toEqual([])
  })

  it('is not mistaken for the folder a second decode would name', async () => {
    nc.files.set('a b/', '')
    await expect(call(filesPathPage, event('a%20b', { route: '/files/' }))).rejects.toMatchObject({ status: 404 })
  })
})

describe('the destination of a rename is decoded once', () => {
  beforeEach(() => {
    nc.files.set('Docs/', '')
    nc.files.set('Docs/a.txt', 'content')
  })

  it.each([
    ['Docs/100%25', 'Docs/100%'],
    ['Docs/a%2520b', 'Docs/a%20b'],
  ])('%j renames to %j', async (destination, expected) => {
    await patch('Docs/a.txt', destination)
    expect(nc.names()).toEqual(['Docs/', expected])
  })

  it.each([
    ['an encoded dot-dot', '%2e%2e%2F..'],
    ['a double-encoded dot-dot', 'Docs/%252e%252e/x'],
    ['a % that is not an escape', 'Docs/100%'],
    ['a number', 5],
    ['a list', ['a']],
  ])('%s is answered 400 before any request to Nextcloud', async (_what, destination) => {
    await expect(patch('Docs/a.txt', destination)).rejects.toMatchObject({ status: 400 })
    expect(nc.requests).toEqual([])
  })
})

// A unit made with % in its name has % in its folder's mount point too.
describe("a unit's folder whose mount point holds a %", () => {
  const UNIT = 'cccccccc-0000-4000-8000-00000000000c'
  const mount = unitMountPoint(tenantKey('tenant-a'), 'Rate 50%', UNIT)
  const asA = <T>(fn: () => Promise<T>) => runWithTenant({ id: 'tenant-a', slug: 'tenant-a' } as unknown as TenantContext, fn)

  beforeEach(() => {
    db.units = [{ id: UNIT, name: 'Rate 50%', wants_nextcloud_folder: true, visibility: 'all_members' }]
    db.ledger.set(UNIT, `7:ou-${UNIT}`)
    nc.folders.push({ id: 7, mount_point: mount, groups: { [`ou-${UNIT}`]: 31 } })
    nc.files.set(`${mount}/`, '')
    nc.files.set(`${mount}/Plan.txt`, 'plan')
  })

  it('is listed by the unit id, takes an upload, and renames inside', async () => {
    expect((await asA(() => list(UNIT))).files.map((f) => [f.name, f.path])).toEqual([['Plan.txt', `${UNIT}/Plan.txt`]])
    await asA(() => upload(`${UNIT}/100%.pdf`, 'content'))
    expect(nc.files.get(`${mount}/100%.pdf`)).toBe('content')
    // the destination is decoded before the unit id becomes the mount point, which is never decoded
    await asA(() => patch(`${UNIT}/Plan.txt`, `${UNIT}/100%25.txt`))
    expect(nc.files.get(`${mount}/100%.txt`)).toBe('plan')
  })

  it.each([
    ['by its address', UNIT],
    ['by its mount point', mount],
  ])('keeps its top level, asked %s', async (_what, path) => {
    await expect(asA(() => patch(path, 'Anderes'))).rejects.toMatchObject({ status: 403 })
    await expect(asA(() => remove(path))).rejects.toMatchObject({ status: 403 })
    expect(nc.requests.filter((r) => r.method === 'MOVE' || r.method === 'DELETE')).toEqual([])
  })
})

describe('a file and a folder are told apart by what Nextcloud says, not by the name', () => {
  it.each(['README', 'Protokoll 2019', 'pdf', 'Unterlagen/LICENSE'])('the file %j downloads', async (path) => {
    nc.files.set('Unterlagen/', '')
    nc.files.set(path, 'content')

    const res = await call(listOrDownload, event(path))

    expect(await res.text()).toBe('content')
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream')
    expect(res.headers.get('Content-Disposition')).toBe(`attachment; filename*=UTF-8''${encodeURIComponent(path.split('/').pop()!)}`)
  })

  it.each(['Sitzung 12.03.2024', 'Archiv', 'Vorlage.pdf'])('the folder %j opens, asked without ?list=1', async (folder) => {
    nc.files.set(`${folder}/`, '')
    nc.files.set(`${folder}/a.txt`, 'a')

    expect((await list(folder)).files.map((f) => f.name)).toEqual(['a.txt'])
  })

  it('a path that is not there is a 404, with a dot in its name or without', async () => {
    await expect(call(listOrDownload, event('fehlt'))).rejects.toMatchObject({ status: 404 })
    await expect(call(listOrDownload, event('fehlt.pdf'))).rejects.toMatchObject({ status: 404 })
  })
})

// SvelteKit gives this one address to the static chunk route, not to [...path].
describe('a top-level file or folder called "upload-chunk"', () => {
  const ENTRY = { GET: entryGet, PUT: entryPut, PATCH: entryPatch, DELETE: entryDelete }
  const at = (method: keyof typeof ENTRY, opts: { body?: string; query?: string } = {}) =>
    call(ENTRY[method], event('', { route: '/api/files/upload-chunk', method, ...opts }))

  it('as a file: uploaded, downloaded, renamed and deleted', async () => {
    await at('PUT', { body: 'content' })
    expect(nc.files.get('upload-chunk')).toBe('content')
    expect(await (await at('GET')).text()).toBe('content')

    await at('PATCH', { body: JSON.stringify({ action: 'rename', destination: 'neu' }) })
    expect(nc.names()).toEqual(['neu'])

    nc.files.set('upload-chunk', 'content')
    await at('DELETE')
    expect(nc.names()).toEqual(['neu'])
  })

  it('as a folder: created and opened', async () => {
    await at('PUT', { query: '?mkdir=true' })
    nc.files.set('upload-chunk/a.txt', 'a')

    const body = (await (await at('GET', { query: '?list=1' })).json()) as { files: Array<{ name: string }> }
    expect(body.files.map((f) => f.name)).toEqual(['a.txt'])
  })
})
