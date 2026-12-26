// TEMPORARY, never merged: what the files import proof shares between its spec and the process it ends
// (.github/workflows/proof-files-import.yml).
//
// The route handlers of /api/files and /api/files/upload-chunk, their Nextcloud client, the storage limit and
// ImportRun are the app's own code. appFetch() stands where the browser and SvelteKit stand. The stand-ins for
// the database and the identity service are declared in files-import.setup.ts and read `world` below.
//
// Looking at Nextcloud goes past the app: plain requests with the person's own token (ls, sha256At).
import { createHash, randomBytes, randomFillSync, randomUUID, sign } from 'node:crypto'
import { openAsBlob, readFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { isHttpError, type RequestEvent } from '@sveltejs/kit'
import { DOMParser } from '@xmldom/xmldom'
import { Role } from '$lib/auth/types'
import { ImportRun, type ConflictChoice, type ImportState } from '$lib/files/import-run'
import type { PickedFile } from '$lib/files/import-selection'
import * as fileRoute from '../../src/routes/api/files/[...path]/+server'
import * as chunkRoute from '../../src/routes/api/files/upload-chunk/+server'

export const MiB = 1024 * 1024
export const TENANT_ID = 'proof-tenant'

export interface Person {
  id: string
  username: string
  token: string
}

export interface Unit {
  id: string
  name: string
  /** As the provisioning ledger stores it: "<folder id>:<group id>". */
  externalId: string
}

/** What the stand-ins answer from. Filled by the spec, and handed to the process of the cut-off import. */
export const world: { people: { id: string; username: string }[]; units: Unit[] } = { people: [], units: [] }

export function setting(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: this proof runs from .github/workflows/proof-files-import.yml`)
  return value
}

// The request the app or a look sends to Nextcloud, before anything wraps it.
export const realFetch = globalThis.fetch

// ── people ──────────────────────────────────────────────────────────────────

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** An access token as the realm issues it for the files service: the person's id, and the audience of the
 *  client Nextcloud's provider is registered for. */
export function accessToken(id: string, username: string, key = readFileSync(setting('PROOF_JWT_KEY_FILE'))): string {
  const now = Math.floor(Date.now() / 1000)
  const body = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'proof' })}.${b64({
    iss: setting('PROOF_ISSUER'), sub: id, preferred_username: username, name: username,
    aud: ['gremion-ui', 'nextcloud'], azp: 'gremion-ui', iat: now, exp: now + 3 * 3600
  })}`
  return `${body}.${sign('RSA-SHA256', Buffer.from(body), key).toString('base64url')}`
}

export function newPerson(label: string): Person {
  const id = randomUUID()
  const username = `proof-${label}-${randomBytes(3).toString('hex')}`
  world.people.push({ id, username })
  return { id, username, token: accessToken(id, username) }
}

// ── the app, as the page calls it ───────────────────────────────────────────

/** One request the page sent to the app, and what came back. */
export interface Answer {
  method: string
  path: string
  query: URLSearchParams
  status: number
  ms: number
  body: string
}

export const answers: Answer[] = []

/** The sentence-sized form of answers, for a failure message. */
export const said = (list: Answer[]) =>
  list.map((a) => `${a.method} ${a.path}?${a.query} -> ${a.status} ${a.status < 300 ? '' : a.body.slice(0, 160)}`.trim()).join(' ; ')

async function handle(who: Person, request: Request, url: URL): Promise<Response> {
  const chunk = url.pathname === '/api/files/upload-chunk'
  // the router decodes a rest parameter once
  const path = url.pathname.slice('/api/files'.length).replace(/^\/+|\/+$/g, '').split('/').map(decodeURIComponent).join('/')
  const handlers = (chunk ? chunkRoute : fileRoute) as unknown as Record<string, ((event: RequestEvent) => Promise<Response>) | undefined>
  const handler = handlers[request.method]
  if (!handler) return new Response(`no ${request.method} handler`, { status: 405 })
  const event = {
    locals: {
      user: { id: who.id, roles: [Role.Member], name: who.username },
      accessToken: who.token,
      accessTokenExpires: Date.now() + 3600_000
    },
    params: chunk ? {} : { path },
    url,
    request
  } as unknown as RequestEvent
  try {
    return await handler(event)
  } catch (err) {
    if (isHttpError(err)) return Response.json(err.body, { status: err.status })
    // what SvelteKit would answer 500 for
    return Response.json({ message: `the handler threw: ${String(err)}` }, { status: 500 })
  }
}

/** fetch as the page's code calls it, answered by the app's route handlers for this person. */
export function appFetch(who: Person): typeof fetch {
  return async (input, init = {}) => {
    const signal = init.signal ?? undefined
    signal?.throwIfAborted()
    // the page's code names its requests by path
    const url = new URL(input as string, 'http://localhost')
    const headers = new Headers(init.headers)
    const body = init.body ?? undefined
    // a browser names the length of a file or a part it sends; a Request built here would not
    if (body instanceof Blob) headers.set('content-length', String(body.size))
    const request = new Request(url, {
      method: init.method ?? 'GET',
      headers,
      ...(body === undefined ? {} : { body, duplex: 'half' })
    } as RequestInit)
    const started = performance.now()
    let onAbort: () => void = () => {}
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal!.reason)
      signal?.addEventListener('abort', onAbort)
    })
    try {
      const res = await Promise.race([handle(who, request, url), aborted])
      // a download streams: its body is left alone
      const text = res.headers.get('content-type')?.startsWith('application/json') ? await res.clone().text() : ''
      answers.push({
        method: request.method, path: url.pathname, query: url.searchParams, status: res.status,
        ms: performance.now() - started, body: text
      })
      return res
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }
}

/** A folder or file address as the page writes it: the decoded path, each segment encoded. */
export const address = (path: string) => path.split('/').map(encodeURIComponent).join('/')

export async function mkdir(who: Person, path: string): Promise<void> {
  const res = await appFetch(who)(`/api/files/${address(path)}?mkdir=true`, { method: 'PUT' })
  if (!res.ok) throw new Error(`the app answered ${res.status} to making the folder ${path}: ${await res.text()}`)
}

/** One request of a file, as the page sends a small one. */
export function putWhole(who: Person, path: string, file: Blob, onlyNew: boolean): Promise<Response> {
  return appFetch(who)(`/api/files/${address(path)}${onlyNew ? '?overwrite=false' : ''}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: file
  })
}

export interface Part {
  uploadId: string
  /** The decoded path of the finished file. */
  path: string
  index: number
  total: number
  totalSize: number
  bytes: Blob
  overwrite?: boolean
}

/** One part, with the query the page builds. */
export function putPart(who: Person, part: Part): Promise<Response> {
  const query = new URLSearchParams({
    uploadId: part.uploadId,
    finalPath: part.path,
    chunkIndex: String(part.index),
    totalChunks: String(part.total),
    totalSize: String(part.totalSize),
    ...(part.overwrite ? { overwrite: 'true' } : {})
  })
  return appFetch(who)(`/api/files/upload-chunk?${query}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: part.bytes
  })
}

export interface Run {
  state: ImportState
  /** What the app answered during this import. */
  answers: Answer[]
}

/** One import through ImportRun, with the page's own pauses between tries. */
export async function runImport(
  who: Person,
  root: string,
  files: PickedFile[],
  { folders = [], choice = 'skip', fetcher }: { folders?: string[][]; choice?: ConflictChoice; fetcher?: (run: ImportRun) => typeof fetch } = {}
): Promise<Run> {
  const from = answers.length
  let state!: ImportState
  let asked = false
  const run: ImportRun = new ImportRun({
    root,
    fetcher: ((input, init) => (fetcher?.(run) ?? appFetch(who))(input, init)) as typeof fetch,
    onChange: (next) => {
      state = next
      // the run takes an answer once it waits for one, which is after this call returns
      if (next.phase === 'asking' && !asked) {
        asked = true
        setTimeout(() => run.answer(choice), 0)
      }
    }
  })
  await run.start({ files, folders, unreadable: [] })
  return { state, answers: answers.slice(from) }
}

export const outcome = (run: Run) => ({
  phase: run.state.phase,
  uploaded: run.state.uploaded,
  skipped: run.state.skipped,
  stopped: run.state.stopped,
  failed: run.state.failed.slice(0, 10),
  refusals: said(run.answers.filter((a) => a.status >= 300).slice(0, 5))
})

// ── files on the runner ─────────────────────────────────────────────────────

/** Random bytes on disk as a File that is read from there, so that a large one never sits in memory. */
export async function randomFile(dir: string, name: string, size: number): Promise<{ file: File; path: string; sha: string }> {
  const path = join(dir, `${randomBytes(6).toString('hex')}.bin`)
  const hash = createHash('sha256')
  const block = Buffer.alloc(4 * MiB)
  const handle = await open(path, 'w')
  try {
    for (let done = 0; done < size; done += block.length) {
      const piece = block.subarray(0, Math.min(block.length, size - done))
      randomFillSync(piece)
      hash.update(piece)
      await handle.write(piece)
    }
  } finally {
    await handle.close()
  }
  return { file: await fileFrom(path, name), path, sha: hash.digest('hex') }
}

export async function fileFrom(path: string, name: string): Promise<File> {
  return new File([await openAsBlob(path)], name, { type: 'application/octet-stream' })
}

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')

// ── looking at Nextcloud ────────────────────────────────────────────────────

export function nc(who: { token: string }, path: string, init: RequestInit = {}): Promise<Response> {
  return realFetch(`${setting('NEXTCLOUD_URL')}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${who.token}`, ...(init.headers as Record<string, string> | undefined) }
  })
}

export const filesPath = (who: Person, path: string) => `/remote.php/dav/files/${who.id}/${address(path)}`

export interface Entry {
  name: string
  dir: boolean
  size: number
  fileId: string
  href: string
}

/** The entries directly in a DAV collection, or null where there is none. Any other answer throws. */
export async function lsDav(who: Person, davPath: string): Promise<Entry[] | null> {
  const res = await nc(who, davPath, {
    method: 'PROPFIND',
    headers: { Depth: '1', 'Content-Type': 'application/xml' },
    body:
      '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop>' +
      '<d:resourcetype/><d:getcontentlength/><oc:fileid/><oc:size/></d:prop></d:propfind>'
  })
  if (res.status === 404) return null
  if (res.status !== 207) throw new Error(`Nextcloud answered ${res.status} to PROPFIND ${davPath}: ${(await res.text()).slice(0, 200)}`)
  const doc = new DOMParser().parseFromString(await res.text(), 'text/xml')
  const segments = (href: string) => href.split('/').filter(Boolean).map(decodeURIComponent)
  const own = segments(new URL(davPath, 'http://localhost').pathname).join('/')
  return Array.from(doc.getElementsByTagNameNS('DAV:', 'response')).flatMap((node) => {
    const href = node.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent ?? ''
    const parts = segments(new URL(href, 'http://localhost').pathname)
    if (parts.join('/') === own) return []
    const dir = node.getElementsByTagNameNS('DAV:', 'collection').length > 0
    const text = (ns: string, tag: string) => node.getElementsByTagNameNS(ns, tag)[0]?.textContent ?? ''
    const size = text('DAV:', 'getcontentlength') || text('http://owncloud.org/ns', 'size')
    return [{ name: parts[parts.length - 1], dir, size: Number(size || 0), fileId: text('http://owncloud.org/ns', 'fileid'), href }]
  })
}

/** The parts stored in an upload folder of this person, or null where there is no such folder. Nextcloud lists
 *  ".file" beside them, the file they would make, with the size of all of them: it is left out. */
export async function lsUpload(who: Person, uploadId: string): Promise<Entry[] | null> {
  const entries = await lsDav(who, `/remote.php/dav/uploads/${who.id}/${uploadId}/`)
  return entries?.filter((e) => e.name !== '.file') ?? null
}

/** A folder of the person by name; throws where there is none. */
export async function ls(who: Person, path: string): Promise<Map<string, Entry>> {
  const entries = await lsDav(who, `${filesPath(who, path)}/`)
  if (!entries) throw new Error(`Nextcloud has no folder ${path}`)
  return new Map(entries.map((e) => [e.name.normalize('NFC'), e]))
}

/** Hash and length of what a GET of this DAV path returns, read as it arrives. */
export async function sha256At(who: Person, davPath: string): Promise<{ sha: string; size: number }> {
  const res = await nc(who, davPath)
  if (!res.ok || !res.body) throw new Error(`Nextcloud answered ${res.status} to GET ${davPath}`)
  const hash = createHash('sha256')
  let size = 0
  for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) {
    hash.update(piece)
    size += piece.length
  }
  return { sha: hash.digest('hex'), size }
}

export const stored = (who: Person, path: string) => sha256At(who, filesPath(who, path))
