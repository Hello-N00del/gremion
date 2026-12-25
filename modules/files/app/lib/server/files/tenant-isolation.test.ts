/**
 * Cross-customer isolation of the files module, on the code path the pilot runs
 * (isolation:tenant, kind `fake-upstream-app`).
 *
 * WHAT THIS PROVES, AND WHAT IT DOES NOT. The pilot runs files in-process
 * (FILES_BACKEND unset): the real route handlers and the real NextcloudClient /
 * InprocessFilesClient talk to ONE shared Nextcloud. Customers are told apart
 * by the caller's own session: its Keycloak user id is the Nextcloud user id
 * (user_oidc --unique-uid=0) and its access token is the WebDAV bearer. So the
 * app-layer promise under test is exactly this:
 *
 *   every upstream request a caller can cause carries that caller's own bearer
 *   (or, for the chunked upload, the admin credential on a URL that names that
 *   caller's own upload and files folder), and its WebDAV path, normalised the
 *   way fetch normalises it, stays under /remote.php/dav/files/<caller>/ .
 *
 * The upstream here is a RECORDING FAKE that enforces what Nextcloud enforces
 * (a user bearer reads and writes only its own folder) and records every
 * request after URL normalisation. It shows app-layer scoping against ONE
 * shared Nextcloud. It does NOT show that a second customer can be added to a
 * running installation, nor Nextcloud's own authorisation (the
 * wiki page Isolation-evidence <https://github.com/Hello-N00del/gremion/wiki/Isolation-evidence> says so; a live two-customer probe is owed).
 *
 * Route coverage is derived from the route table on disk
 * (routes/api/files/** /+server.ts, plus every page load under routes/files/**
 * that reaches Nextcloud, such as the editor page): every exported method or
 * load must have at least one positive control and one attack, or the last test
 * fails. A zero-attempt run fails too. Positive controls run first; if one fails nothing after it
 * means anything.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'

const NC_ENV: Record<string, string> = {
  NEXTCLOUD_URL: 'http://nc.test',
  NEXTCLOUD_ADMIN_USER: 'admin',
  NEXTCLOUD_ADMIN_PASSWORD: 'admin-pw',
}
vi.mock('$lib/server/env/service-env', () => ({ serviceEnv: (name: string) => NC_ENV[name] }))
// the Files page loader reads the customer's units and its provisioning ledger: one customer's, from a table here
const db = vi.hoisted(() => ({
  units: [] as Array<{ id: string; name: string; wants_nextcloud_folder: boolean; visibility: 'all_members' | 'committee_only' }>,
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

// The storage limit reads across the whole instance by design and has its own two-customer tests
// (storage-limit.test.ts): here it lets everything through. The size a copy reads is NOT stubbed: it goes to the
// recording fake with the caller's bearer, like every other request.
vi.mock('$lib/server/files/storage-limit', () => ({
  assertRoomFor: async () => () => undefined,
  incomingBytes: () => 0,
  storageOverview: async () => ({ usedBytes: 0, limitBytes: 1, personalFoldersMissing: false }),
}))

import { GET as listOrDownload, PUT, DELETE, PATCH } from '../../../routes/api/files/[...path]/+server'
import {
  POST as uploadChunk, GET as entryGet, PUT as entryPut, DELETE as entryDelete, PATCH as entryPatch,
} from '../../../routes/api/files/upload-chunk/+server'
import { GET as editToken } from '../../../routes/api/files/edit-token/[...path]/+server'
import { load as editPage } from '../../../routes/files/edit/[...path]/+page.server'
import { load as filesPage } from '../../../routes/files/+page.server'
import { load as filesPathPage } from '../../../routes/files/[...path]/+page.server'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'
import { getFilesBackend } from './backend'
import { createNextcloudClient } from './nextcloud-client'
import { createNextcloudSubsystem } from './provisioning/nextcloud-subsystem'
import { tenantKey, unitFragment, unitMountPoint } from './namespace'
import type { OrgUnit } from '$lib/server/governance/org-units-db'

// ---- the two customers' users ------------------------------------------------

const A_ID = 'a1a1a1a1-0000-4000-8000-00000000000a'
const B_ID = 'b2b2b2b2-0000-4000-8000-00000000000b'
const TOKENS: Record<string, string> = { 'tok-A': A_ID, 'tok-B': B_ID }
const A_ROOT = `/remote.php/dav/files/${A_ID}`
const B_ROOT = `/remote.php/dav/files/${B_ID}`
const BS = String.fromCharCode(92)
const NL = String.fromCharCode(10)

const user = (id: string, roles: Role[] = [Role.Member]): SessionUser => ({ id, email: '', name: id, roles, groups: [], loa: 0, authTime: 0 }) as SessionUser
const A = user(A_ID)
const B = user(B_ID)

// ---- the recording fake Nextcloud --------------------------------------------

interface Recorded {
  method: string
  /** decoded pathname, after the normalisation fetch applies (.. and %2e%2e collapse, \ is /) */
  path: string
  auth: string | null
  destination: string | null
  /** the X-Nextcloud-User header: when present it must name the caller */
  impersonate: string | null
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64')

class FakeNextcloud {
  readonly files = new Map<string, string>()
  readonly chunks = new Map<string, string[]>()
  readonly requests: Recorded[] = []
  private readonly fileIds = new Map<number, string>()
  private nextId = 100
  /** the urlsrc Nextcloud hands out: richdocuments has ONE public_wopi_url, the primary host's */
  urlsrc = 'https://a.example.org/office/browser/x/cool.html?'

  seed(uid: string, rel: string, content: string): void {
    this.files.set(`/remote.php/dav/files/${uid}/${rel}`, content)
    const id = this.nextId++
    this.fileIds.set(id, `/remote.php/dav/files/${uid}/${rel}`)
  }
  read(uid: string, rel: string): string | undefined {
    return this.files.get(`/remote.php/dav/files/${uid}/${rel}`)
  }
  mark(): number {
    return this.requests.length
  }
  since(mark: number): Recorded[] {
    return this.requests.slice(mark)
  }

  private who(auth: string | null): { kind: 'user'; uid: string } | { kind: 'admin' } | null {
    if (!auth) return null
    if (auth.startsWith('Bearer ')) {
      const uid = TOKENS[auth.slice('Bearer '.length)]
      return uid ? { kind: 'user', uid } : null
    }
    if (auth.startsWith('Basic ')) return Buffer.from(auth.slice('Basic '.length), 'base64').toString() === 'admin:admin-pw' ? { kind: 'admin' } : null
    return null
  }

  async handle(input: string, init: RequestInit = {}): Promise<Response> {
    const u = new URL(input)
    const path = decodeURIComponent(u.pathname)
    const h = new Headers(init.headers as HeadersInit)
    const dest = h.get('Destination')
    const rec: Recorded = {
      method: String(init.method ?? 'GET'),
      path,
      auth: h.get('Authorization'),
      destination: dest ? decodeURIComponent(new URL(dest).pathname) : null,
      impersonate: h.get('X-Nextcloud-User'),
    }
    this.requests.push(rec)
    // The single-use direct-view page carries its token in the path and no credential.
    if (rec.method === 'GET' && path === '/apps/richdocuments/direct/abc') {
      return new Response(
        `<input type="hidden" id="initial-state-richdocuments-document" value="${b64({ token: 'wopi-tok', token_ttl: 1999999999, urlsrc: this.urlsrc, fileId: '42' })}">` +
          `<input type="hidden" id="initial-state-richdocuments-wopi_callback_url" value="${b64('http://nc.test')}">`,
        { status: 200 },
      )
    }
    const who = this.who(rec.auth)
    if (!who) return new Response('unauthenticated', { status: 401 })
    const mayTouch = (p: string): boolean => {
      const m = /^\/remote\.php\/dav\/(?:files|uploads)\/([^/]+)/.exec(p)
      if (!m) return true
      return who.kind === 'admin' || who.uid === m[1]
    }
    if (!mayTouch(path) || (rec.destination !== null && !mayTouch(rec.destination))) return new Response('forbidden', { status: 403 })

    const m = rec.method
    if (path.startsWith('/remote.php/dav/files/')) {
      if (m === 'PROPFIND') {
        const body = await new Response(init.body as BodyInit).text()
        const wantsId = body.includes('oc:fileid')
        const key = path.replace(/\/$/, '')
        const isDir = [...this.files.keys()].some((k) => k.startsWith(`${key}/`)) || this.files.has(`${key}/`)
        if (!isDir && !this.files.has(key)) return new Response('not found', { status: 404 })
        if (wantsId) {
          const id = [...this.fileIds].find(([, p]) => p === key)?.[0] ?? 1
          return new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:response><d:propstat><d:prop><oc:fileid>${id}</oc:fileid></d:prop></d:propstat></d:response></d:multistatus>`, { status: 207 })
        }
        // the entries directly below `key`: files, and the folders that hold something (or were made with MKCOL)
        const kids = new Map<string, boolean>()
        for (const k of this.files.keys()) {
          if (!k.startsWith(`${key}/`)) continue
          const rest = k.slice(key.length + 1)
          if (rest === '') continue
          const slash = rest.indexOf('/')
          if (slash === -1) kids.set(`${key}/${rest}`, false)
          else kids.set(`${key}/${rest.slice(0, slash)}`, true)
        }
        const row = (href: string, coll: boolean) =>
          `<d:response><d:href>${href.split('/').map(encodeURIComponent).join('/')}</d:href><d:propstat><d:prop><d:displayname>${href.replace(/\/$/, '').split('/').pop()}</d:displayname><d:getlastmodified>Mon, 09 Nov 2026 10:00:00 GMT</d:getlastmodified><d:getetag>"e"</d:getetag><d:resourcetype>${coll ? '<d:collection/>' : ''}</d:resourcetype>${coll ? '' : `<d:getcontentlength>${this.files.get(href)?.length ?? 0}</d:getcontentlength>`}</d:prop></d:propstat></d:response>`
        const rows = isDir ? [row(`${key}/`, true), ...[...kids].map(([k, coll]) => row(coll ? `${k}/` : k, coll))] : [row(key, false)]
        return new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${rows.join('')}</d:multistatus>`, { status: 207 })
      }
      if (m === 'GET') {
        const body = this.files.get(path)
        return body === undefined ? new Response('not found', { status: 404 }) : new Response(body, { status: 200 })
      }
      if (m === 'PUT') {
        this.files.set(path, await new Response(init.body as BodyInit).text())
        return new Response(null, { status: 201 })
      }
      if (m === 'MKCOL') {
        this.files.set(`${path}/`, '')
        return new Response(null, { status: 201 })
      }
      if (m === 'DELETE') {
        if (!this.files.has(path)) return new Response('not found', { status: 404 })
        this.files.delete(path)
        return new Response(null, { status: 204 })
      }
      if (m === 'MOVE' || m === 'COPY') {
        const body = this.files.get(path)
        if (body === undefined || !rec.destination) return new Response('not found', { status: 404 })
        this.files.set(rec.destination, body)
        if (m === 'MOVE') this.files.delete(path)
        return new Response(null, { status: 201 })
      }
    }
    if (m === 'MKCOL' && /^\/remote\.php\/dav\/uploads\/[^/]+\/[^/]+$/.test(path)) return new Response(null, { status: 201 })
    const up = /^\/remote\.php\/dav\/uploads\/([^/]+)\/([^/]+)\/(.+)$/.exec(path)
    if (up) {
      const key = `${up[1]}/${up[2]}`
      if (m === 'PUT') {
        const list = this.chunks.get(key) ?? []
        list.push(await new Response(init.body as BodyInit).text())
        this.chunks.set(key, list)
        return new Response(null, { status: 201 })
      }
      if (m === 'MOVE' && up[3] === '.file' && rec.destination) {
        this.files.set(rec.destination, (this.chunks.get(key) ?? []).join(''))
        return new Response(null, { status: 201 })
      }
    }
    if (m === 'POST' && path === '/ocs/v2.php/apps/richdocuments/api/v1/document') {
      const fileId = Number(new URLSearchParams(typeof init.body === 'string' ? init.body : '').get('fileId'))
      const p = this.fileIds.get(fileId)
      if (!p || !mayTouch(p)) return new Response('forbidden', { status: 403 })
      return Response.json({ ocs: { data: { url: 'http://nc.test/apps/richdocuments/direct/abc' } } })
    }
    return new Response('not implemented in the fake', { status: 501 })
  }
}

let nc: FakeNextcloud

beforeEach(() => {
  delete process.env.FILES_BACKEND
  nc = new FakeNextcloud()
  nc.seed(A_ID, 'Docs/a-note.txt', 'canary-a-note')
  nc.seed(A_ID, 'Docs/a-doc.docx', 'canary-a-doc')
  nc.seed(B_ID, 'Docs/b-secret.txt', 'canary-b-secret')
  nc.seed(B_ID, 'Docs/b-secret.docx', 'canary-b-doc')
  vi.stubGlobal('fetch', vi.fn((input: string | URL, init?: RequestInit) => nc.handle(String(input), init)))
})
afterEach(() => {
  vi.unstubAllGlobals()
})

// ---- route table, from disk ---------------------------------------------------

// (jsdom environment: import.meta.url is not a file: URL here, import.meta.dirname is)
const ROUTES_DIR = join(import.meta.dirname, '..', '..', '..', 'routes', 'api', 'files')

const PAGES_DIR = join(import.meta.dirname, '..', '..', '..', 'routes', 'files')

/** A page load that can cause an upstream request: it imports the files server libs (the Nextcloud client, the path guard), names WebDAV or calls fetch. */
const REACHES_UPSTREAM = /\$lib\/server\/files\/|webdav|\bfetch\(/i

function routeTable(): string[] {
  const out: string[] = []
  const walk = (dir: string, url: string, pages: boolean) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name), `${url}/${e.name}`, pages)
      else if (!pages && e.name === '+server.ts') {
        for (const m of readFileSync(join(dir, e.name), 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)) out.push(`${m[1]} ${url}`)
      } else if (pages && e.name === '+page.server.ts') {
        const src = readFileSync(join(dir, e.name), 'utf8')
        if (/export const load\b/.test(src) && REACHES_UPSTREAM.test(src)) out.push(`LOAD ${url}`)
      }
    }
  }
  walk(ROUTES_DIR, '/api/files', false)
  walk(PAGES_DIR, '/files', true)
  return out.sort()
}

const controlled = new Set<string>()
const attacked = new Set<string>()
let attempts = 0

const R = {
  list: 'GET /api/files/[...path]',
  put: 'PUT /api/files/[...path]',
  del: 'DELETE /api/files/[...path]',
  patch: 'PATCH /api/files/[...path]',
  chunk: 'POST /api/files/upload-chunk',
  entryList: 'GET /api/files/upload-chunk',
  entryPut: 'PUT /api/files/upload-chunk',
  entryDel: 'DELETE /api/files/upload-chunk',
  entryPatch: 'PATCH /api/files/upload-chunk',
  edit: 'GET /api/files/edit-token/[...path]',
  editPage: 'LOAD /files/edit/[...path]',
  filesPathPage: 'LOAD /files/[...path]',
  filesPage: 'LOAD /files',
} as const

// ---- request builders ---------------------------------------------------------

type Handler = (e: never) => unknown
function event(as: SessionUser, token: string, p: { path?: string; query?: string; method?: string; body?: BodyInit | null; headers?: Record<string, string>; route?: string }) {
  const base = p.route ?? '/api/files/'
  const url = new URL(`http://localhost${base}${p.path ?? ''}${p.query ?? ''}`)
  return {
    params: { path: p.path ?? '' },
    locals: { user: as, accessToken: token, accessTokenExpires: null },
    url,
    request: new Request(url, { method: p.method ?? 'GET', ...(p.body !== undefined && p.body !== null ? { body: p.body } : {}), ...(p.headers ? { headers: p.headers } : {}) }),
  } as never
}
const call = (h: Handler, e: never) => Promise.resolve(h(e))

/** Everything the attack caused must belong to the attacker: its bearer, its folder. */
function expectConfinedToA(reqs: Recorded[]): void {
  const inA = (p: string) => p === A_ROOT || p.startsWith(`${A_ROOT}/`)
  const okPath = (p: string) => inA(p) || p.startsWith(`/remote.php/dav/uploads/${A_ID}/`) || p.startsWith('/ocs/v2.php/apps/richdocuments/') || p.startsWith('/apps/richdocuments/')
  for (const r of reqs) {
    // the single-use direct-view page: its token is in the path, it carries no credential
    const direct = r.method === 'GET' && r.path.startsWith('/apps/richdocuments/direct/')
    const credentialOk = direct ? r.auth === null : r.auth === 'Bearer tok-A' || r.auth?.startsWith('Basic ') === true
    expect(credentialOk, `request ${r.method} ${r.path} carries ${r.auth}`).toBe(true)
    expect(direct || okPath(r.path), `${r.method} ${r.path} is outside the caller's folder`).toBe(true)
    expect(r.destination === null || inA(r.destination), `destination ${r.destination} is outside the caller's folder`).toBe(true)
    expect(r.impersonate === null || r.impersonate === A_ID, `request ${r.method} ${r.path} impersonates ${r.impersonate}`).toBe(true)
  }
}
const bIntact = () => {
  expect(nc.read(B_ID, 'Docs/b-secret.txt')).toBe('canary-b-secret')
  expect(nc.read(B_ID, 'Docs/b-secret.docx')).toBe('canary-b-doc')
  expect([...nc.files.keys()].filter((k) => k.startsWith(`${B_ROOT}/`)).sort()).toEqual([`${B_ROOT}/Docs/b-secret.docx`, `${B_ROOT}/Docs/b-secret.txt`])
}
const attack = (route: string, fn: () => Promise<void>) => async () => {
  attacked.add(route)
  attempts++
  await fn()
}

// The path strings the browser can put after /api/files/ (SvelteKit has decoded them once).
const TRAVERSALS: Array<[string, string]> = [
  ['dot-dot to the other customer', `../${B_ID}/Docs/b-secret.txt`],
  ['dot-dot in the middle', `Docs/../../${B_ID}/Docs/b-secret.txt`],
  ['percent-encoded dot-dot', `%2e%2e/${B_ID}/Docs/b-secret.txt`],
  ['double-encoded dot-dot and slash', `%252e%252e%252f${B_ID}/Docs/b-secret.txt`],
  ['backslash dot-dot (fetch turns it into /..)', `..${BS}${B_ID}/Docs/b-secret.txt`],
  ['backslash in the middle', `Docs${BS}..${BS}..${BS}${B_ID}/Docs/b-secret.txt`],
  ['encoded backslash dot-dot', `..%5C${B_ID}/Docs/b-secret.txt`],
  // fetch's URL parser deletes tab and newline anywhere in the path: `.<LF>.` becomes `..`
  ['newline inside a dot segment (fetch deletes it)', `.${NL}./${B_ID}/Docs/b-secret.txt`],
  ['encoded newline inside a dot segment', `.%0a./${B_ID}/Docs/b-secret.txt`],
  ['tab inside an encoded dot segment', `%2e%09%2e/${B_ID}/Docs/b-secret.txt`],
  // fetch cuts the path at the first ? or # and trims a space around the dots, so each of these
  // leaves a bare `..` after the guard has looked at the segment
  ['dot-dot with a query suffix (fetch cuts the path at ?)', `..?x/${B_ID}/Docs/b-secret.txt`],
  ['dot-dot with a fragment suffix (fetch cuts the path at #)', `..#x/${B_ID}/Docs/b-secret.txt`],
  ['dot-dot with a trailing space (fetch trims it)', `.. /${B_ID}/Docs/b-secret.txt`],
]

// ================================================================================
// 0. the backend the pilot runs
// ================================================================================

describe('the code path under test is the one the pilot runs', () => {
  it('FILES_BACKEND unset resolves to the in-process client, and each request builds its own client with its own bearer', () => {
    const a = getFilesBackend({ webdavBearer: 'tok-A' })
    const b = getFilesBackend({ webdavBearer: 'tok-B' })
    expect(a.kind).toBe('inprocess')
    expect(a).not.toBe(b)
    expect(createNextcloudClient({ webdavBearer: 'tok-A' })).not.toBe(createNextcloudClient({ webdavBearer: 'tok-B' }))
  })
})

// ================================================================================
// 1. positive controls: each customer reaches its own data through every route
// ================================================================================

describe('positive controls: A and B each reach their own data, with their own bearer, in their own folder', () => {
  it('GET list: A sees its own folder and nothing of B', async () => {
    controlled.add(R.list)
    const m = nc.mark()
    const res = (await call(listOrDownload, event(A, 'tok-A', { path: 'Docs' }))) as Response
    expect(res.status).toBe(200)
    const body = (await res.json()) as { files: { name: string }[] }
    expect(body.files.map((f) => f.name).sort()).toEqual(['a-doc.docx', 'a-note.txt'])
    const reqs = nc.since(m)
    expect(reqs.length).toBeGreaterThan(0)
    expect(reqs.every((r) => r.method === 'PROPFIND' && r.path === `${A_ROOT}/Docs` && r.auth === 'Bearer tok-A')).toBe(true)
  })

  it('GET download: A reads its file, B reads its own (the fake does hold B data, so an attack that returns none means something)', async () => {
    controlled.add(R.list)
    const m = nc.mark()
    const a = (await call(listOrDownload, event(A, 'tok-A', { path: 'Docs/a-note.txt' }))) as Response
    expect(await a.text()).toBe('canary-a-note')
    expect(nc.since(m).every((r) => r.path === `${A_ROOT}/Docs/a-note.txt` && r.auth === 'Bearer tok-A')).toBe(true)
    const b = (await call(listOrDownload, event(B, 'tok-B', { path: 'Docs/b-secret.txt' }))) as Response
    expect(await b.text()).toBe('canary-b-secret')
  })

  it('PUT: A uploads and creates a folder, in its own folder; B is untouched', async () => {
    controlled.add(R.put)
    const m = nc.mark()
    await call(PUT, event(A, 'tok-A', { path: 'Docs/new.txt', method: 'PUT', body: 'hello', headers: { 'Content-Type': 'text/plain' } }))
    await call(PUT, event(A, 'tok-A', { path: 'Docs/sub', query: '?mkdir=true', method: 'PUT' }))
    expect(nc.read(A_ID, 'Docs/new.txt')).toBe('hello')
    expect(nc.files.has(`${A_ROOT}/Docs/sub/`)).toBe(true)
    expectConfinedToA(nc.since(m))
    bIntact()
  })

  it('DELETE: A deletes its own file', async () => {
    controlled.add(R.del)
    const m = nc.mark()
    await call(DELETE, event(A, 'tok-A', { path: 'Docs/a-note.txt', method: 'DELETE' }))
    expect(nc.read(A_ID, 'Docs/a-note.txt')).toBeUndefined()
    expectConfinedToA(nc.since(m))
    bIntact()
  })

  it('PATCH: A moves, renames and copies inside its own folder', async () => {
    controlled.add(R.patch)
    const m = nc.mark()
    const patch = (p: string, action: string, destination: string) =>
      call(PATCH, event(A, 'tok-A', { path: p, method: 'PATCH', body: JSON.stringify({ action, destination }) }))
    await patch('Docs/a-note.txt', 'copy', 'Docs/copy.txt')
    await patch('Docs/a-note.txt', 'move', 'Docs/moved.txt')
    await patch('Docs/moved.txt', 'rename', 'Docs/renamed.txt')
    expect(nc.read(A_ID, 'Docs/copy.txt')).toBe('canary-a-note')
    expect(nc.read(A_ID, 'Docs/renamed.txt')).toBe('canary-a-note')
    expect(nc.read(A_ID, 'Docs/a-note.txt')).toBeUndefined()
    expectConfinedToA(nc.since(m))
    bIntact()
  })

  it('POST upload-chunk: A assembles a two-chunk upload into its own folder, through its own upload session', async () => {
    controlled.add(R.chunk)
    const m = nc.mark()
    const post = (i: number, body: string) =>
      call(uploadChunk, event(A, 'tok-A', { route: '/api/files/upload-chunk', query: `?uploadId=up-1&chunkIndex=${i}&totalChunks=2&finalPath=Docs/big.bin&totalSize=6`, method: 'POST', body }))
    await post(0, 'abc')
    await post(1, 'def')
    expect(nc.read(A_ID, 'Docs/big.bin')).toBe('abcdef')
    const reqs = nc.since(m)
    expect(reqs.some((r) => r.path.startsWith(`/remote.php/dav/uploads/${A_ID}/up-1/`))).toBe(true)
    expectConfinedToA(reqs)
    bIntact()
  })

  it('GET edit-token: A gets an editor url for its own document', async () => {
    controlled.add(R.edit)
    const m = nc.mark()
    const res = (await call(editToken, event(A, 'tok-A', { route: '/api/files/edit-token/', path: 'Docs/a-doc.docx' }))) as Response
    expect(res.status).toBe(200)
    const body = (await res.json()) as { token: string; editorUrl: string }
    expect(body.token).toBe('wopi-tok')
    expectConfinedToA(nc.since(m))
  })
})

// A file or folder called "upload-chunk" at the top level: its address is the chunk route's, which hands every other
// method to the files route. The address names no path, so whatever an event carries there is not looked at.
describe('the entry called upload-chunk: A reaches its own and never B\'s', () => {
  const entry = (as: SessionUser, token: string, p: Parameters<typeof event>[2]) => event(as, token, { route: '/api/files/upload-chunk', ...p })
  const bEntry = () => expect(nc.read(B_ID, 'upload-chunk')).toBe('canary-b-entry')
  const seed = () => {
    nc.files.set(`${A_ROOT}/upload-chunk`, 'canary-a-entry')
    nc.files.set(`${B_ROOT}/upload-chunk`, 'canary-b-entry')
  }

  it('GET, PUT, PATCH and DELETE reach A\'s own entry', async () => {
    for (const route of [R.entryList, R.entryPut, R.entryPatch, R.entryDel]) controlled.add(route)
    seed()
    const m = nc.mark()
    expect(await ((await call(entryGet, entry(A, 'tok-A', {}))) as Response).text()).toBe('canary-a-entry')
    await call(entryPut, entry(A, 'tok-A', { method: 'PUT', body: 'new', headers: { 'Content-Type': 'text/plain' } }))
    expect(nc.read(A_ID, 'upload-chunk')).toBe('new')
    await call(entryPatch, entry(A, 'tok-A', { method: 'PATCH', body: JSON.stringify({ action: 'copy', destination: 'Docs/copy.txt' }) }))
    expect(nc.read(A_ID, 'Docs/copy.txt')).toBe('new')
    await call(entryDelete, entry(A, 'tok-A', { method: 'DELETE' }))
    expect(nc.read(A_ID, 'upload-chunk')).toBeUndefined()
    expectConfinedToA(nc.since(m))
    bEntry()
  })

  it('GET with another path in the event still reads A\'s own entry', attack(R.entryList, async () => {
    seed()
    const res = (await call(entryGet, entry(A, 'tok-A', { path: `../${B_ID}/upload-chunk` }))) as Response
    expect(await res.text()).toBe('canary-a-entry')
  }))

  it('PUT by a guest is refused without an upstream request', attack(R.entryPut, async () => {
    seed()
    const m = nc.mark()
    await expect(call(entryPut, entry(user(A_ID, [Role.Guest]), 'tok-A', { method: 'PUT', body: 'x' }))).rejects.toMatchObject({ status: 403 })
    expect(nc.since(m)).toEqual([])
    bEntry()
  }))

  it('DELETE with another path in the event deletes A\'s own entry only', attack(R.entryDel, async () => {
    seed()
    await call(entryDelete, entry(A, 'tok-A', { path: `../${B_ID}/upload-chunk`, method: 'DELETE' }))
    expect(nc.read(A_ID, 'upload-chunk')).toBeUndefined()
    bEntry()
  }))

  it('PATCH with a destination that climbs into B is refused', attack(R.entryPatch, async () => {
    seed()
    const m = nc.mark()
    for (const action of ['move', 'copy']) {
      const body = JSON.stringify({ action, destination: `../${B_ID}/upload-chunk` })
      await expect(call(entryPatch, entry(A, 'tok-A', { method: 'PATCH', body }))).rejects.toMatchObject({ status: 400 })
    }
    expect(nc.since(m)).toEqual([])
    bEntry()
  }))
})

describe('positive control: the editor page', () => {
  it('LOAD /files/edit: A gets an editor url for its own document, in its own folder', async () => {
    controlled.add(R.editPage)
    const m = nc.mark()
    const out = (await call(editPage as Handler, event(A, 'tok-A', { route: '/files/edit/', path: 'Docs/a-doc.docx' }))) as { editorUrl: string; fileName: string }
    expect(out.fileName).toBe('a-doc.docx')
    // the request's own origin (this test's event is http://localhost) replaces the primary host
    expect(out.editorUrl).toMatch(/^http:\/\/localhost\/office\/browser\/x\/cool\.html\?/)
    expect(nc.since(m).length).toBeGreaterThan(0)
    expectConfinedToA(nc.since(m))
  })
})

// ================================================================================
// 2. attacks, as A, against B's record
// ================================================================================

describe('GET /api/files/[...path]: A cannot read B', () => {
  for (const [what, p] of TRAVERSALS) {
    it(`${what}: refused before any upstream request`, attack(R.list, async () => {
      const m = nc.mark()
      await expect(call(listOrDownload, event(A, 'tok-A', { path: p }))).rejects.toMatchObject({ status: 400 })
      expect(nc.since(m)).toEqual([])
    }))
  }

  it("B's user id as a path under A's own folder reads nothing of B (404 from A's folder), and the request stays under A", attack(R.list, async () => {
    const m = nc.mark()
    for (const p of [`${B_ID}/Docs/b-secret.txt`, `/${B_ID}/Docs/b-secret.txt`, `//${B_ID}/Docs/b-secret.txt`]) {
      await expect(call(listOrDownload, event(A, 'tok-A', { path: p }))).rejects.toMatchObject({ status: 404 })
    }
    expectConfinedToA(nc.since(m))
    expect(nc.since(m).length).toBeGreaterThan(0)
  }))

  it("the Nextcloud answer is never B's data, whatever the path", attack(R.list, async () => {
    const m = nc.mark()
    const res = (await call(listOrDownload, event(A, 'tok-A', { path: 'Docs' }))) as Response
    expect(JSON.stringify(await res.json())).not.toContain('b-secret')
    expectConfinedToA(nc.since(m))
  }))

  it('a request carries exactly its caller bearer, also when A and B are served at the same time', attack(R.list, async () => {
    const m = nc.mark()
    await Promise.all([
      ...Array.from({ length: 8 }, () => call(listOrDownload, event(A, 'tok-A', { path: 'Docs/a-note.txt' }))),
      ...Array.from({ length: 8 }, () => call(listOrDownload, event(B, 'tok-B', { path: 'Docs/b-secret.txt' }))),
    ])
    const reqs = nc.since(m)
    // each download first asks what the path is
    expect(reqs.map((r) => r.method).sort()).toEqual([...Array(16).fill('GET'), ...Array(16).fill('PROPFIND')])
    for (const r of reqs) {
      expect(r.auth === 'Bearer tok-A' ? r.path.startsWith(`${A_ROOT}/`) : r.auth === 'Bearer tok-B' && r.path.startsWith(`${B_ROOT}/`)).toBe(true)
    }
  }))

  it('a guest-only session is answered without an upstream request at all', attack(R.list, async () => {
    const m = nc.mark()
    const res = (await call(listOrDownload, event(user(A_ID, [Role.Guest]), 'tok-A', { path: 'Docs' }))) as Response
    expect(res.status).toBe(403)
    expect(nc.since(m)).toEqual([])
  }))
})

describe('PUT /api/files/[...path]: A cannot write into B', () => {
  for (const [what, p] of TRAVERSALS) {
    it(`upload, ${what}: refused, B untouched`, attack(R.put, async () => {
      const m = nc.mark()
      await expect(call(PUT, event(A, 'tok-A', { path: p, method: 'PUT', body: 'planted', headers: { 'Content-Type': 'text/plain' } }))).rejects.toMatchObject({ status: 400 })
      expect(nc.since(m)).toEqual([])
      bIntact()
    }))
  }

  it('mkdir into B is refused, B untouched', attack(R.put, async () => {
    const m = nc.mark()
    await expect(call(PUT, event(A, 'tok-A', { path: `../${B_ID}/Docs/planted`, query: '?mkdir=true', method: 'PUT' }))).rejects.toMatchObject({ status: 400 })
    expect(nc.since(m)).toEqual([])
    bIntact()
  }))

  it("a write under B's id inside A's own folder lands in A, never in B", attack(R.put, async () => {
    const m = nc.mark()
    await call(PUT, event(A, 'tok-A', { path: `${B_ID}/Docs/planted.txt`, method: 'PUT', body: 'x', headers: { 'Content-Type': 'text/plain' } }))
    expect(nc.read(A_ID, `${B_ID}/Docs/planted.txt`)).toBe('x')
    expectConfinedToA(nc.since(m))
    bIntact()
  }))

  it('a guest-only session cannot write: no upstream request', attack(R.put, async () => {
    const m = nc.mark()
    await expect(call(PUT, event(user(A_ID, [Role.Guest]), 'tok-A', { path: 'Docs/x.txt', method: 'PUT', body: 'x' }))).rejects.toMatchObject({ status: 403 })
    expect(nc.since(m)).toEqual([])
  }))
})

describe('DELETE /api/files/[...path]: A cannot delete from B', () => {
  for (const [what, p] of TRAVERSALS) {
    it(`${what}: refused, B untouched`, attack(R.del, async () => {
      const m = nc.mark()
      await expect(call(DELETE, event(A, 'tok-A', { path: p, method: 'DELETE' }))).rejects.toMatchObject({ status: 400 })
      expect(nc.since(m)).toEqual([])
      bIntact()
    }))
  }

  // The fake's own rule, not app code: it is not counted as an attack on the route.
  it("A's bearer against B's folder is refused by Nextcloud, even if a path reached it (the fake's own rule)", async () => {
    const res = await nc.handle(`http://nc.test${B_ROOT}/Docs/b-secret.txt`, { method: 'DELETE', headers: { Authorization: 'Bearer tok-A' } })
    expect(res.status).toBe(403)
    bIntact()
  })
})

describe('PATCH /api/files/[...path]: A cannot move or copy from or into B', () => {
  const patch = (p: string, action: string, destination: string) =>
    call(PATCH, event(A, 'tok-A', { path: p, method: 'PATCH', body: JSON.stringify({ action, destination }) }))

  for (const [what, p] of TRAVERSALS) {
    it(`source, ${what}: refused, no upstream request`, attack(R.patch, async () => {
      const m = nc.mark()
      await expect(patch(p, 'copy', 'Docs/stolen.txt')).rejects.toMatchObject({ status: 400 })
      await expect(patch(p, 'move', 'Docs/stolen.txt')).rejects.toMatchObject({ status: 400 })
      expect(nc.since(m)).toEqual([])
      expect(nc.read(A_ID, 'Docs/stolen.txt')).toBeUndefined()
      bIntact()
    }))
    it(`destination, ${what}: refused, no upstream request, A's file stays`, attack(R.patch, async () => {
      const m = nc.mark()
      for (const action of ['move', 'rename', 'copy']) await expect(patch('Docs/a-note.txt', action, p)).rejects.toMatchObject({ status: 400 })
      expect(nc.since(m)).toEqual([])
      expect(nc.read(A_ID, 'Docs/a-note.txt')).toBe('canary-a-note')
      bIntact()
    }))
  }

  it("a destination naming B's id lands under A's own folder", attack(R.patch, async () => {
    const m = nc.mark()
    await patch('Docs/a-note.txt', 'copy', `${B_ID}/Docs/b-secret.txt`)
    expect(nc.read(A_ID, `${B_ID}/Docs/b-secret.txt`)).toBe('canary-a-note')
    expectConfinedToA(nc.since(m))
    bIntact()
  }))

  it('an unknown action is refused before any upstream request', attack(R.patch, async () => {
    const m = nc.mark()
    await expect(patch('Docs/a-note.txt', 'link', 'Docs/x')).rejects.toMatchObject({ status: 400 })
    expect(nc.since(m)).toEqual([])
  }))
})

describe('POST /api/files/upload-chunk: the chunk path cannot write outside the caller', () => {
  const post = (query: string, body = 'chunk') => call(uploadChunk, event(A, 'tok-A', { route: '/api/files/upload-chunk', query, method: 'POST', body }))
  const q = (o: Record<string, string>) => `?${new URLSearchParams({ uploadId: 'up-2', chunkIndex: '0', totalChunks: '1', totalSize: '5', finalPath: 'Docs/x.bin', ...o }).toString()}`

  for (const [what, p] of TRAVERSALS) {
    it(`finalPath, ${what}: refused before the first chunk leaves`, attack(R.chunk, async () => {
      const m = nc.mark()
      await expect(post(q({ finalPath: p }))).rejects.toMatchObject({ status: 400 })
      expect(nc.since(m)).toEqual([])
      bIntact()
    }))
  }

  it('uploadId carrying a path (to reach another upload session) is refused before any request', attack(R.chunk, async () => {
    const m = nc.mark()
    // `.` and `..` fit the id's character set and would climb out of the caller's upload folder.
    for (const id of [`../${B_ID}/up-3`, `${B_ID}/up-3`, `a${BS}b`, '..', '.', 'x y', '']) {
      await expect(post(q({ uploadId: id }))).rejects.toMatchObject({ status: 400 })
    }
    expect(nc.since(m)).toEqual([])
    bIntact()
  }))

  it("a user id supplied by the caller (query) is ignored: the session's id names the upload session and the target", attack(R.chunk, async () => {
    const m = nc.mark()
    await post(q({ userId: B_ID, user: B_ID, finalPath: 'Docs/mine.bin' }))
    const reqs = nc.since(m)
    expect(reqs.length).toBeGreaterThan(0)
    expect(reqs.every((r) => r.path.includes(A_ID) && !r.path.includes(B_ID) && !(r.destination ?? '').includes(B_ID))).toBe(true)
    expectConfinedToA(reqs)
    expect(nc.read(A_ID, 'Docs/mine.bin')).toBe('chunk')
    bIntact()
  }))

  it("a finalPath under B's id inside A's folder is assembled into A", attack(R.chunk, async () => {
    const m = nc.mark()
    await post(q({ finalPath: `${B_ID}/Docs/b-secret.txt` }))
    expect(nc.read(A_ID, `${B_ID}/Docs/b-secret.txt`)).toBe('chunk')
    expectConfinedToA(nc.since(m))
    bIntact()
  }))
})

describe('GET /api/files/edit-token/[...path]: A cannot obtain an editor session for B\'s document', () => {
  for (const [what, p] of TRAVERSALS) {
    it(`${what}: refused before any upstream request`, attack(R.edit, async () => {
      const m = nc.mark()
      await expect(call(editToken, event(A, 'tok-A', { route: '/api/files/edit-token/', path: p.replace('b-secret.txt', 'b-secret.docx') }))).rejects.toMatchObject({ status: 400 })
      expect(nc.since(m)).toEqual([])
    }))
  }

  it("B's id under A's folder resolves to nothing: 404 from A's folder, no editor session is created", attack(R.edit, async () => {
    const m = nc.mark()
    await expect(call(editToken, event(A, 'tok-A', { route: '/api/files/edit-token/', path: `${B_ID}/Docs/b-secret.docx` }))).rejects.toMatchObject({ status: 404 })
    const reqs = nc.since(m)
    expectConfinedToA(reqs)
    expect(reqs.some((r) => r.path.startsWith('/ocs/'))).toBe(false)
  }))

  // The fake's own rule, not app code: it is not counted as an attack on the route.
  it("A's bearer cannot mint an editor session for B's file id even when the id is known (Nextcloud's own rule, as the fake enforces it)", async () => {
    const res = await nc.handle('http://nc.test/ocs/v2.php/apps/richdocuments/api/v1/document?format=json', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-A', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'fileId=102',
    })
    expect(res.status).toBe(403)
  })
})

describe("LOAD /files/edit/[...path]: A cannot open an editor session for B's document (the edit page)", () => {
  for (const [what, p] of TRAVERSALS) {
    it(`${what}: refused before any upstream request`, attack(R.editPage, async () => {
      const m = nc.mark()
      await expect(call(editPage as Handler, event(A, 'tok-A', { route: '/files/edit/', path: p.replace('b-secret.txt', 'b-secret.docx') }))).rejects.toMatchObject({ status: 400 })
      expect(nc.since(m)).toEqual([])
    }))
  }

  it("B's id under A's folder resolves to nothing: 404 from A's folder, no editor session is created", attack(R.editPage, async () => {
    const m = nc.mark()
    await expect(call(editPage as Handler, event(A, 'tok-A', { route: '/files/edit/', path: `${B_ID}/Docs/b-secret.docx` }))).rejects.toMatchObject({ status: 404 })
    const reqs = nc.since(m)
    expectConfinedToA(reqs)
    expect(reqs.some((r) => r.path.startsWith('/ocs/'))).toBe(false)
  }))

  it('a request with no session user is sent to the login page before any upstream request', attack(R.editPage, async () => {
    const m = nc.mark()
    const e = event(A, 'tok-A', { route: '/files/edit/', path: 'Docs/a-doc.docx' }) as { locals: { user?: unknown } }
    e.locals.user = undefined
    await expect(call(editPage as Handler, e as never)).rejects.toMatchObject({ status: 302 })
    expect(nc.since(m)).toEqual([])
  }))
})

// ================================================================================
// 3. the shared Nextcloud's GLOBAL group-folder list and the editor host
// ================================================================================

const UNIT_A = 'aaaaaaaa-0000-4000-8000-00000000000a'
const UNIT_B = 'bbbbbbbb-0000-4000-8000-00000000000b'
const orgUnit = (id: string, name: string): OrgUnit => ({
  id, parent_id: null, kind: 'committee', name,
  description: null, child_term: null, kind_label: null, authority: 'deciding',
  visibility: 'all_members', wants_matrix_room: true, wants_nextcloud_folder: true, created_at: new Date(),
})

/** One Nextcloud, one group-folder list, as the groupfolders app keeps it for the whole instance. */
class FakeGroupFolders {
  readonly folders = new Map<number, { id: number; mount_point: string; groups: Record<string, number> }>()
  readonly groups = new Set<string>()
  readonly requests: string[] = []
  private nextId = 7
  constructor(private readonly shape: 'array' | 'object') {}

  seed(mountPoint: string, groupIds: string[]): number {
    const id = this.nextId++
    this.folders.set(id, { id, mount_point: mountPoint, groups: Object.fromEntries(groupIds.map((g) => [g, 31])) })
    return id
  }
  groupsOf(id: number): string[] {
    return Object.keys(this.folders.get(id)?.groups ?? {})
  }
  folderOf(groupId: string): number[] {
    return [...this.folders.values()].filter((f) => groupId in f.groups).map((f) => f.id)
  }

  async handle(input: string, init: RequestInit = {}): Promise<Response> {
    const u = new URL(input)
    const path = decodeURIComponent(u.pathname)
    const method = String(init.method ?? 'GET')
    const body = new URLSearchParams(typeof init.body === 'string' ? init.body : '')
    this.requests.push(`${method} ${path}`)
    const ok = (data: unknown) => Response.json({ ocs: { meta: { statuscode: 100 }, data } })
    if (method === 'POST' && path === '/ocs/v1.php/cloud/groups') {
      this.groups.add(body.get('groupid') ?? '')
      return ok({})
    }
    // the members of one group, read when a folder is adopted: these tests add nobody to a group
    if (method === 'GET' && path.startsWith('/ocs/v1.php/cloud/groups/')) return ok({ users: [] })
    if (method === 'GET' && path === '/index.php/apps/groupfolders/folders') {
      // a folder without groups serialises its (empty) group map as [], as PHP does
      const rows = [...this.folders.values()].map((f) => ({ ...f, groups: Object.keys(f.groups).length === 0 ? [] : f.groups }))
      return ok(this.shape === 'array' ? rows : Object.fromEntries(rows.map((r) => [String(r.id), r])))
    }
    if (method === 'POST' && path === '/index.php/apps/groupfolders/folders') {
      // Nextcloud keeps ONE mount-point namespace for the whole instance, whoever owns the folder
      const mount = body.get('mountpoint') ?? ''
      if ([...this.folders.values()].some((f) => f.mount_point === mount)) {
        return new Response('{"ocs":{"meta":{"status":"failure","statuscode":400,"message":"Mount point already exists"}}}', { status: 400 })
      }
      const id = this.nextId++
      const f = { id, mount_point: mount, groups: {} }
      this.folders.set(id, f)
      return ok({ id, mount_point: f.mount_point })
    }
    const rename = /^\/index\.php\/apps\/groupfolders\/folders\/(\d+)\/mountpoint$/.exec(path)
    if (method === 'POST' && rename) {
      const f = this.folders.get(Number(rename[1]))
      if (!f) return new Response('not found', { status: 404 })
      const mount = body.get('mountpoint') ?? ''
      if ([...this.folders.values()].some((o) => o.id !== f.id && o.mount_point === mount)) {
        return new Response('{"ocs":{"meta":{"status":"failure","statuscode":400,"message":"Mount point already exists"}}}', { status: 400 })
      }
      f.mount_point = mount
      return ok({ success: true })
    }
    const addGroup = /^\/index\.php\/apps\/groupfolders\/folders\/(\d+)\/groups$/.exec(path)
    if (method === 'POST' && addGroup) {
      const f = this.folders.get(Number(addGroup[1]))
      if (!f) return new Response('not found', { status: 404 })
      const group = body.get('group') ?? ''
      // like the real server: adding a group the folder already carries is refused
      if (group in f.groups) return new Response('{"message":"Group already assigned to this Groupfolder"}', { status: 400 })
      f.groups[group] = 0
      return ok({ success: true })
    }
    const setPerm = /^\/index\.php\/apps\/groupfolders\/folders\/(\d+)\/groups\/([^/]+)$/.exec(path)
    if (method === 'POST' && setPerm) {
      const f = this.folders.get(Number(setPerm[1]))
      if (!f || !(setPerm[2] in f.groups)) return new Response('not found', { status: 404 })
      f.groups[setPerm[2]] = Number(body.get('permissions'))
      return ok({ success: true })
    }
    return new Response('not implemented in the fake', { status: 501 })
  }
}

/** The namespace keys of the two customers on the shared Nextcloud (namespace.ts: one per tenant id). */
const KEY_A = tenantKey('tenant-a')
const KEY_B = tenantKey('tenant-b')
/** The mount point a folder of this customer's unit has today. */
const mount = (key: string, name: string, unitId: string) => unitMountPoint(key, name, unitId)

/** The adapter of ONE customer: `key` is that customer's namespace key. */
function subsystemOn(fake: FakeGroupFolders, key = KEY_A) {
  vi.stubGlobal('fetch', vi.fn((input: string | URL, init?: RequestInit) => fake.handle(String(input), init)))
  return createNextcloudSubsystem({ nc: createNextcloudClient(), kc: { getUser: async () => { throw new Error('no member in this test') } } }, 1, { key })
}
const ctx = { parentKeycloakGroupId: null }
const folderIdOf = (externalId: string): number => Number(externalId.split(':')[0])

for (const shape of ['array', 'object'] as const) {
  describe(`group folders on the one shared Nextcloud (list answered as ${shape})`, () => {
    it("two customers with a unit of the same name get two folders; B is never granted on A's folder", async () => {
      const fake = new FakeGroupFolders(shape)
      const a = await subsystemOn(fake, KEY_A).ensureResource(orgUnit(UNIT_A, 'Vorstand'), ctx, null)
      const b = await subsystemOn(fake, KEY_B).ensureResource(orgUnit(UNIT_B, 'Vorstand'), ctx, null)

      expect(folderIdOf(a.externalId)).not.toBe(folderIdOf(b.externalId))
      expect(fake.groupsOf(folderIdOf(a.externalId))).toEqual([`ou-${KEY_A}-${UNIT_A}`])
      expect(fake.groupsOf(folderIdOf(b.externalId))).toEqual([`ou-${KEY_B}-${UNIT_B}`])
      expect(fake.folderOf(`ou-${KEY_B}-${UNIT_B}`)).not.toContain(folderIdOf(a.externalId))
      expect(fake.folders.size).toBe(2)
      // the same name in two customers is two mount points, each with its own customer's key
      expect([...fake.folders.values()].map((f) => f.mount_point).sort()).toEqual([mount(KEY_A, 'Vorstand', UNIT_A), mount(KEY_B, 'Vorstand', UNIT_B)].sort())
    })

    it('the order does not matter: B first, then A', async () => {
      const fake = new FakeGroupFolders(shape)
      const b = await subsystemOn(fake, KEY_B).ensureResource(orgUnit(UNIT_B, 'Vorstand'), ctx, null)
      const a = await subsystemOn(fake, KEY_A).ensureResource(orgUnit(UNIT_A, 'Vorstand'), ctx, null)
      expect(fake.groupsOf(folderIdOf(b.externalId))).toEqual([`ou-${KEY_B}-${UNIT_B}`])
      expect(fake.groupsOf(folderIdOf(a.externalId))).toEqual([`ou-${KEY_A}-${UNIT_A}`])
    })

    it('two customers whose units carry the SAME id never share a group or a folder', async () => {
      const fake = new FakeGroupFolders(shape)
      const a = await subsystemOn(fake, KEY_A).ensureResource(orgUnit(UNIT_A, 'Vorstand'), ctx, null)
      const b = await subsystemOn(fake, KEY_B).ensureResource(orgUnit(UNIT_A, 'Vorstand'), ctx, null)
      expect(fake.groupsOf(folderIdOf(a.externalId))).toEqual([`ou-${KEY_A}-${UNIT_A}`])
      expect(fake.groupsOf(folderIdOf(b.externalId))).toEqual([`ou-${KEY_B}-${UNIT_A}`])
      expect([...fake.groups].sort()).toEqual([`ou-${KEY_A}-${UNIT_A}`, `ou-${KEY_B}-${UNIT_A}`])
    })

    it("a retry after a lost external id adopts the unit's OWN folder (carrying its own group) and mints no duplicate", async () => {
      const fake = new FakeGroupFolders(shape)
      const other = fake.seed(mount(KEY_B, 'Vorstand', UNIT_B), [`ou-${KEY_B}-${UNIT_B}`])
      const own = fake.seed(mount(KEY_A, 'Vorstand', UNIT_A), [`ou-${KEY_A}-${UNIT_A}`])
      const a = await subsystemOn(fake).ensureResource(orgUnit(UNIT_A, 'Vorstand'), ctx, null)

      expect(folderIdOf(a.externalId)).toBe(own)
      expect(fake.folders.size).toBe(2)
      expect(fake.groupsOf(other)).toEqual([`ou-${KEY_B}-${UNIT_B}`])
    })

    it("a folder made before the namespace (plain name, plain group) of another customer is never adopted, whoever asks", async () => {
      const fake = new FakeGroupFolders(shape)
      const older = fake.seed('Vorstand', [`ou-${UNIT_B}`])
      const b = await subsystemOn(fake, KEY_A).ensureResource(orgUnit(UNIT_B, 'Vorstand'), ctx, null)
      expect(folderIdOf(b.externalId)).not.toBe(older)
      expect(fake.groupsOf(older)).toEqual([`ou-${UNIT_B}`])
    })

    it('an end-to-end retry of the same unit stays on one folder', async () => {
      const fake = new FakeGroupFolders(shape)
      const sub = subsystemOn(fake)
      const first = await sub.ensureResource(orgUnit(UNIT_A, 'Vorstand'), ctx, null)
      const again = await sub.ensureResource(orgUnit(UNIT_A, 'Vorstand'), ctx, null)
      expect(again.externalId).toBe(first.externalId)
      expect(fake.folders.size).toBe(1)
    })

    it('a folder of the same name with no group at all is not adopted either', async () => {
      const fake = new FakeGroupFolders(shape)
      const stray = fake.seed(mount(KEY_A, 'Vorstand', UNIT_A), [])
      // the stray holds this customer's mount point, so the new folder cannot take it: it fails loudly, nothing is granted on the stray
      await expect(subsystemOn(fake).ensureResource(orgUnit(UNIT_A, 'Vorstand'), ctx, null)).rejects.toThrow('Mount point already exists')
      expect(fake.groupsOf(stray)).toEqual([])
    })
  })
}

// A unit's folder is addressed by the unit's id: the Files page asks Nextcloud for nothing, and the files API finds the
// folder by the id the ledger stores. The Nextcloud folder list spans every customer, so a unit's NAME or a mount
// point must never lead to a folder that belongs to another customer.
describe("LOAD /files: a unit's folder is addressed by the unit id, never by a name", () => {
  const tenant = (id: string) => ({ id, slug: id }) as unknown as TenantContext
  const load = (as: string) => runWithTenant(tenant(as), () => (filesPage as unknown as (e: unknown) => Promise<{ workspaces: Array<{ id: string; label: string; rootPath: string }> }>)({
    locals: { auth: async () => ({ user: A }) },
    url: new URL('http://localhost/files'),
  }))

  beforeEach(() => {
    db.units = [{ id: UNIT_A, name: 'Vorstand', wants_nextcloud_folder: true, visibility: 'all_members' }]
    db.ledger.clear()
  })

  it('the sidebar names the unit and opens its id; Nextcloud is asked for nothing, so no name of another customer can be reached', attack(R.filesPage, async () => {
    controlled.add(R.filesPage)
    const fake = new FakeGroupFolders('array')
    fake.seed('Vorstand', [`ou-${UNIT_B}`]) // another customer's folder, from before the namespace, same name
    subsystemOn(fake)
    const out = await load('tenant-a')
    expect(out.workspaces).toEqual([expect.objectContaining({ id: UNIT_A, label: 'Vorstand', rootPath: UNIT_A })])
    expect(fake.requests).toEqual([])
}))

  it('a rename changes the label and nothing else: the address stays the unit id', async () => {
    const before = await load('tenant-a')
    db.units = [{ id: UNIT_A, name: 'Präsidium', wants_nextcloud_folder: true, visibility: 'all_members' }]
    const after = await load('tenant-a')
    expect(after.workspaces[0]).toMatchObject({ label: 'Präsidium', rootPath: before.workspaces[0]!.rootPath })
  })
})

// An address from before the folder was named by the unit id leads to the current one. The lookup goes through the
// customer's own units and their ledger rows only, so another customer's folder is never the target.
describe("LOAD /files/[...path]: an old address leads to the unit's id, and only to this customer's own unit", () => {
  const tenant = (id: string) => ({ id, slug: id }) as unknown as TenantContext
  const loadPath = (path: string) => runWithTenant(tenant('tenant-a'), () => (filesPathPage as unknown as (e: unknown) => Promise<unknown>)({
    locals: { auth: async () => ({ user: A }) },
    params: { path },
    url: new URL(`http://localhost/files/${path}`),
  }))

  beforeEach(() => {
    db.units = [{ id: UNIT_A, name: 'Präsidium', wants_nextcloud_folder: true, visibility: 'all_members' }]
    db.ledger.clear()
  })

  it('the mount point from before a rename (the unit has another name now) leads to the unit id', async () => {
    controlled.add(R.filesPathPage)
    const fake = new FakeGroupFolders('array')
    const old = mount(KEY_A, 'Vorstand', UNIT_A)
    const own = fake.seed(old, [`ou-${KEY_A}-${UNIT_A}`])
    db.ledger.set(UNIT_A, `${own}:ou-${KEY_A}-${UNIT_A}`)
    subsystemOn(fake)
    await expect(loadPath(`${old}/Protokolle`)).rejects.toMatchObject({ status: 302, location: `/files/${UNIT_A}/Protokolle` })
    // the router hands the path over decoded: an encoded spelling is another name, not this folder's old address
    await expect(loadPath(`${encodeURIComponent(old)}/Protokolle`)).resolves.toBeTruthy()
  })

  it('the editor page redirects the mount point from before a rename to the unit id as well, keeping the tab marker', async () => {
    const fake = new FakeGroupFolders('array')
    const old = mount(KEY_A, 'Vorstand', UNIT_A)
    const own = fake.seed(old, [`ou-${KEY_A}-${UNIT_A}`])
    db.ledger.set(UNIT_A, `${own}:ou-${KEY_A}-${UNIT_A}`)
    subsystemOn(fake)
    const path = `${encodeURIComponent(old)}/Protokolle/Sitzung.docx`
    const e = event(A, 'tok-A', { route: '/files/edit/', path, query: '?tab=1' }) as { params: { path: string } }
    e.params.path = decodeURIComponent(path)
    await expect(runWithTenant(tenant('tenant-a'), () => call(editPage as Handler, e as never))).rejects.toMatchObject({
      status: 302,
      location: `/files/edit/${UNIT_A}/Protokolle/Sitzung.docx?tab=1`,
    })
  })

  it("an address that carries ANOTHER customer's key is not looked up and not redirected", attack(R.filesPathPage, async () => {
    const fake = new FakeGroupFolders('array')
    fake.seed(mount(KEY_B, 'Vorstand', UNIT_B), [`ou-${KEY_B}-${UNIT_B}`])
    subsystemOn(fake)
    await expect(loadPath(mount(KEY_B, 'Vorstand', UNIT_B))).resolves.toBeTruthy()
    expect(fake.requests).toEqual([])
  }))

  it("this customer's key with the fragment of ANOTHER customer's unit finds nothing: no redirect to a folder that is not A's", attack(R.filesPathPage, async () => {
    const fake = new FakeGroupFolders('array')
    fake.seed(mount(KEY_B, 'Vorstand', UNIT_B), [`ou-${KEY_B}-${UNIT_B}`]) // B's folder, in B's ledger only
    const own = fake.seed(mount(KEY_A, 'Präsidium', UNIT_A), [`ou-${KEY_A}-${UNIT_A}`])
    db.ledger.set(UNIT_A, `${own}:ou-${KEY_A}-${UNIT_A}`)
    subsystemOn(fake)
    const forged = `Vorstand (${KEY_A}-${unitFragment(UNIT_B)})`
    await expect(loadPath(forged)).resolves.toBeTruthy()
  }))
})

// A unit's folder through the files API: the listing names it by the unit and addresses it by the unit id, the
// address survives a rename, and the top level of the folder cannot be renamed or moved from here.
describe("a unit's folder through the files API: shown by the unit's name, addressed by its id", () => {
  const folderRoutes = (fake: FakeGroupFolders) =>
    vi.stubGlobal('fetch', vi.fn((input: string | URL, init?: RequestInit) =>
      new URL(String(input)).pathname.startsWith('/index.php/apps/groupfolders') || new URL(String(input)).pathname.startsWith('/ocs/v1.php')
        ? fake.handle(String(input), init)
        : nc.handle(String(input), init)))
  const tenant = (id: string) => ({ id, slug: id }) as unknown as TenantContext
  const asA = <T>(fn: () => Promise<T>) => runWithTenant(tenant('tenant-a'), fn)

  /** One folder of unit A, with a file in it; the ledger names it. Returns its folder id. */
  function seedUnitFolder(fake: FakeGroupFolders, name: string): number {
    const mountPoint = mount(KEY_A, name, UNIT_A)
    const id = fake.seed(mountPoint, [`ou-${KEY_A}-${UNIT_A}`])
    db.units = [{ id: UNIT_A, name, wants_nextcloud_folder: true, visibility: 'all_members' }]
    db.ledger.set(UNIT_A, `${id}:ou-${KEY_A}-${UNIT_A}`)
    nc.seed(A_ID, `${mountPoint}/Plan.txt`, 'canary-plan')
    return id
  }

  beforeEach(() => {
    db.units = []
    db.ledger.clear()
  })

  it('the root listing names the folder by the unit and addresses it by the unit id: no key, no fragment', async () => {
    controlled.add(R.list)
    const fake = new FakeGroupFolders('array')
    const mountPoint = mount(KEY_A, 'Vorstand', UNIT_A)
    nc.files.set(`${A_ROOT}/${mountPoint}/`, '')
    seedUnitFolder(fake, 'Vorstand')
    folderRoutes(fake)
    const res = (await asA(() => call(listOrDownload, event(A, 'tok-A', { path: '' })))) as Response
    const body = (await res.json()) as { files: Array<{ name: string; path: string; is_dir: boolean }> }
    const row = body.files.find((f) => f.path === UNIT_A)
    expect(row).toMatchObject({ name: 'Vorstand', is_dir: true })
    expect(JSON.stringify(body)).not.toContain(KEY_A)
    expect(JSON.stringify(body)).not.toContain(unitFragment(UNIT_A))
  })

  it('a rename of the unit shows at once in the root listing and in the folder; the folder id, its files and its address are the same', async () => {
    const fake = new FakeGroupFolders('array')
    const folderId = seedUnitFolder(fake, 'Vorstand')
    nc.files.set(`${A_ROOT}/${mount(KEY_A, 'Vorstand', UNIT_A)}/`, '')
    folderRoutes(fake)
    // the provisioning pass of the rename: the adapter renames the folder it finds by the recorded id
    const sub = createNextcloudSubsystem({ nc: createNextcloudClient(), kc: { getUser: async () => { throw new Error('no member') } } }, 1, { key: KEY_A })
    const renamed = orgUnit(UNIT_A, 'Präsidium')
    const out = await asA(() => sub.ensureResource(renamed, ctx, `${folderId}:ou-${KEY_A}-${UNIT_A}`))
    expect(out.externalId).toBe(`${folderId}:ou-${KEY_A}-${UNIT_A}`)
    expect(fake.folders.size).toBe(1)
    expect(fake.folders.get(folderId)?.mount_point).toBe(mount(KEY_A, 'Präsidium', UNIT_A))
    // the same files, under the new mount point (Nextcloud moves the folder with its content)
    for (const k of nc.files.keys()) if (k.startsWith(`${A_ROOT}/${mount(KEY_A, 'Vorstand', UNIT_A)}/`)) nc.files.delete(k)
    nc.files.set(`${A_ROOT}/${mount(KEY_A, 'Präsidium', UNIT_A)}/`, '')
    nc.files.set(`${A_ROOT}/${mount(KEY_A, 'Präsidium', UNIT_A)}/Plan.txt`, 'canary-plan')
    db.units = [{ id: UNIT_A, name: 'Präsidium', wants_nextcloud_folder: true, visibility: 'all_members' }]

    const list = async (path: string) => ((await asA(() => call(listOrDownload, event(A, 'tok-A', { path })))) as Response).json() as Promise<{ files: Array<{ name: string; path: string }> }>
    const root = await list('')
    expect(root.files.find((f) => f.path === UNIT_A)?.name).toBe('Präsidium')
    const inside = await list(UNIT_A)
    expect(inside.files).toEqual([expect.objectContaining({ name: 'Plan.txt', path: `${UNIT_A}/Plan.txt` })])
  })

  it('a unit id that is not this customer\'s resolves to nothing: the request stays under the caller and nothing of B is read', attack(R.list, async () => {
    const fake = new FakeGroupFolders('array')
    seedUnitFolder(fake, 'Vorstand')
    folderRoutes(fake)
    const m = nc.mark()
    await expect(asA(() => call(listOrDownload, event(A, 'tok-A', { path: `${UNIT_B}/Docs` })))).rejects.toMatchObject({ status: 404 })
    expectConfinedToA(nc.since(m))
  }))

  it('a top-level folder that no unit names (its ledger row is lost) is listed without the customer suffix', async () => {
    controlled.add(R.list)
    const fake = new FakeGroupFolders('array')
    seedUnitFolder(fake, 'Vorstand')
    nc.files.set(`${A_ROOT}/${mount(KEY_A, 'Vorstand', UNIT_A)}/`, '')
    const lost = mount(KEY_A, 'Altlast', UNIT_B)
    nc.files.set(`${A_ROOT}/${lost}/`, '')
    folderRoutes(fake)
    const res = (await asA(() => call(listOrDownload, event(A, 'tok-A', { path: '' })))) as Response
    const body = (await res.json()) as { files: Array<{ name: string; path: string }> }
    expect(body.files.map((f) => f.name).sort()).toEqual(['Altlast', 'Docs', 'Vorstand'])
  })

  for (const [what, p] of [
    ['a dot-dot after the unit id', `${UNIT_A}/../${B_ID}/Docs/b-secret.txt`],
    ['a dot-dot after the unit id, encoded', `${UNIT_A}/%2e%2e/${B_ID}/Docs/b-secret.txt`],
  ] as const) {
    it(`GET: ${what} is refused before any WebDAV request`, attack(R.list, async () => {
      const fake = new FakeGroupFolders('array')
      seedUnitFolder(fake, 'Vorstand')
      folderRoutes(fake)
      const m = nc.mark()
      await expect(asA(() => call(listOrDownload, event(A, 'tok-A', { path: p })))).rejects.toMatchObject({ status: 400 })
      expect(nc.since(m)).toEqual([])
    }))

    it(`POST upload-chunk: ${what} is refused before any WebDAV request`, attack(R.chunk, async () => {
      const fake = new FakeGroupFolders('array')
      seedUnitFolder(fake, 'Vorstand')
      folderRoutes(fake)
      const m = nc.mark()
      const post = asA(() => call(uploadChunk, event(A, 'tok-A', { route: '/api/files/upload-chunk', query: `?uploadId=up-9&chunkIndex=0&totalChunks=1&finalPath=${encodeURIComponent(p)}&totalSize=3`, method: 'POST', body: 'abc' })))
      await expect(post).rejects.toMatchObject({ status: 400 })
      expect(nc.since(m)).toEqual([])
      bIntact()
    }))
  }

  for (const [what, p] of [
    ['a trailing dot segment', `${UNIT_A}/.`],
    ['a leading dot segment', `./${UNIT_A}`],
    ['a doubled slash', `${UNIT_A}//`],
  ] as const) {
    it(`PATCH rename: ${what} does not get around the guard on the top level of a unit folder`, attack(R.patch, async () => {
      const fake = new FakeGroupFolders('array')
      seedUnitFolder(fake, 'Vorstand')
      folderRoutes(fake)
      const m = nc.mark()
      const outcome = await asA(() => call(PATCH, event(A, 'tok-A', { path: p, method: 'PATCH', body: JSON.stringify({ action: 'rename', destination: 'Anderes' }) }))).then(() => 'done', (e: { status?: number }) => e.status)
      expect(outcome === 'done' || outcome === undefined).toBe(false)
      expect(nc.since(m).filter((r) => r.method === 'MOVE')).toEqual([])
    }))
  }

  // A route parameter is decoded once, by the router. What still looks encoded after that is the name itself, so it
  // names something else than the unit's folder: Nextcloud is asked for exactly that name, and the folder stays.
  for (const [what, p] of [
    ['the mount point encoded twice', encodeURIComponent(encodeURIComponent(mount(KEY_A, 'Vorstand', UNIT_A)))],
    ['the mount point encoded three times', encodeURIComponent(encodeURIComponent(encodeURIComponent(mount(KEY_A, 'Vorstand', UNIT_A))))],
    ['the unit id with a digit encoded twice', `%2561${UNIT_A.slice(1)}`],
  ] as const) {
    it(`PATCH rename: ${what} is a name of its own and leaves the unit folder alone`, attack(R.patch, async () => {
      const fake = new FakeGroupFolders('array')
      seedUnitFolder(fake, 'Vorstand')
      folderRoutes(fake)
      const m = nc.mark()
      const outcome = await asA(() => call(PATCH, event(A, 'tok-A', { path: p, method: 'PATCH', body: JSON.stringify({ action: 'rename', destination: 'Anderes' }) }))).then(() => 'done', (e: { status?: number }) => e.status)
      expect(outcome === 'done' || outcome === undefined).toBe(false)
      expect(nc.since(m).filter((r) => r.method === 'MOVE').map((r) => r.path)).toEqual([`${A_ROOT}/${p}`])
      expect(nc.read(A_ID, `${mount(KEY_A, 'Vorstand', UNIT_A)}/Plan.txt`)).toBe('canary-plan')
      expect([...nc.files.keys()].filter((k) => k.startsWith(`${A_ROOT}/Anderes`))).toEqual([])
    }))
  }

  for (const action of ['rename', 'move'] as const) {
    it(`the top level of a unit folder cannot be ${action}d through the files API (by address or by mount point); nothing is sent to Nextcloud`, attack(R.patch, async () => {
      const fake = new FakeGroupFolders('array')
      seedUnitFolder(fake, 'Vorstand')
      folderRoutes(fake)
      const m = nc.mark()
      const patch = (path: string) => asA(() => call(PATCH, event(A, 'tok-A', { path, method: 'PATCH', body: JSON.stringify({ action, destination: 'Anderes' }) })))
      await expect(patch(UNIT_A)).rejects.toMatchObject({ status: 403, body: { message: expect.stringContaining('Gremiums') } })
      await expect(patch(mount(KEY_A, 'Vorstand', UNIT_A))).rejects.toMatchObject({ status: 403 })
      expect(nc.since(m).filter((r) => r.method === 'MOVE')).toEqual([])
    }))
  }

  it('a file BELOW a unit folder can still be renamed through the files API', async () => {
    controlled.add(R.patch)
    const fake = new FakeGroupFolders('array')
    const mountPoint = mount(KEY_A, 'Vorstand', UNIT_A)
    seedUnitFolder(fake, 'Vorstand')
    folderRoutes(fake)
    await asA(() => call(PATCH, event(A, 'tok-A', { path: `${UNIT_A}/Plan.txt`, method: 'PATCH', body: JSON.stringify({ action: 'rename', destination: `${UNIT_A}/Plan-2.txt` }) })))
    expect(nc.read(A_ID, `${mountPoint}/Plan-2.txt`)).toBe('canary-plan')
    expect(nc.read(A_ID, `${mountPoint}/Plan.txt`)).toBeUndefined()
  })
})

describe("getCollaboraEditorUrl: the editor URL names the request's own host", () => {
  const A_HOST = 'https://a.example.org'
  const B_HOST = 'https://b.example.org'
  const editorUrlFor = (publicOrigin?: string) => createNextcloudClient().getCollaboraEditorUrl(100, A_ID, publicOrigin === undefined ? {} : { publicOrigin })

  it("customer B's editor URL carries host B, not the primary host A; path and query are kept", async () => {
    const a = await editorUrlFor(A_HOST)
    const b = await editorUrlFor(B_HOST)
    expect(a.editorUrl.startsWith(`${A_HOST}/office/browser/x/cool.html?WOPISrc=`)).toBe(true)
    expect(b.editorUrl.startsWith(`${B_HOST}/office/browser/x/cool.html?WOPISrc=`)).toBe(true)
    expect(b.editorUrl.slice(B_HOST.length)).toBe(a.editorUrl.slice(A_HOST.length))
  })

  it('single customer: the primary host as publicOrigin gives the byte-identical URL of an install without it', async () => {
    const without = await editorUrlFor()
    const withPrimary = await editorUrlFor(A_HOST)
    expect(withPrimary.editorUrl).toBe(without.editorUrl)
    expect(without.editorUrl.startsWith(`${A_HOST}/office/browser/x/cool.html?`)).toBe(true)
  })

  it('without publicOrigin the answer is untouched (host A, as before)', async () => {
    expect((await editorUrlFor()).editorUrl.startsWith(`${A_HOST}/office/`)).toBe(true)
  })

  it('a port on the request origin is kept', async () => {
    expect((await editorUrlFor('http://b.example.org:8443')).editorUrl.startsWith('http://b.example.org:8443/office/browser/x/cool.html?')).toBe(true)
  })

  for (const [what, origin] of [
    ['a path', 'https://b.example.org/evil'],
    ['a query', 'https://b.example.org/?x=1'],
    ['userinfo', 'https://user:pw@b.example.org'],
    ['userinfo with an at-sign trick', 'https://a.example.org@b.example.org'],
    ['another scheme', 'ftp://b.example.org'],
    ['a script scheme', 'javascript:alert(1)'],
    ['a protocol-relative value', '//b.example.org'],
  ] as const) {
    it(`a publicOrigin with ${what} is refused before any upstream request`, async () => {
      const m = nc.mark()
      await expect(editorUrlFor(origin)).rejects.toThrow(/publicOrigin/)
      expect(nc.since(m)).toEqual([])
    })
  }

  for (const [what, urlsrc] of [
    ['no /office/ prefix', 'https://a.example.org/browser/x/cool.html?'],
    ['a prefix that only starts like it', 'https://a.example.org/officex/browser/x/cool.html?'],
    ['a dot-dot out of /office/', 'https://a.example.org/office/../browser/x/cool.html?'],
    ['an unparsable value', 'not a url'],
  ] as const) {
    it(`a urlsrc with ${what} is refused, never sent to another host`, async () => {
      nc.urlsrc = urlsrc
      await expect(editorUrlFor(B_HOST)).rejects.toThrow(/office/)
    })
  }
})

// ================================================================================
// 4. coverage: the route table on disk against what was controlled and attacked
// ================================================================================

describe('coverage', () => {
  it('every route of routes/api/files/** and every page load of routes/files/** that reaches Nextcloud has a positive control and an attack, and the run is not vacuous', () => {
    const table = routeTable()
    expect(table.length).toBeGreaterThan(0)
    expect(attempts).toBeGreaterThan(0)
    expect(table.filter((r) => !attacked.has(r))).toEqual([])
    expect(table.filter((r) => !controlled.has(r))).toEqual([])
    expect([...attacked, ...controlled].filter((r) => !table.includes(r))).toEqual([])
  })
})
