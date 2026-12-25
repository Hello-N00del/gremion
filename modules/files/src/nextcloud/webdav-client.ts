// services/files/src/nextcloud/webdav-client.ts
// The files leaf's Nextcloud WebDAV client — the browser-CRUD subset the kernel
// files routes drive (propfind/download/upload/mkcol/delete/move/copy) plus the
// chunked-upload assembly. This is a SEPARATE process from the kernel: it does
// NOT import gremion-ui/src/lib/server/files/nextcloud-client; the relevant subset
// is reproduced here (mirror it if the kernel client changes).
//
// Auth: every op, the chunked upload included, authenticates AS the logged-in user with the OIDC access token the
// kernel forwards (x-webdav-bearer → `Bearer <token>`, WI-5b). This service holds no login of its own: an op
// without the user's bearer throws WebdavAuthError (-> HTTP 401), never the admin's (F1-FIX-03, K5#3 / K5#32).
//
// Every path, and every move/copy destination, is validated and each segment encoded once (K5#2 / S4#24):
// toUpstreamDavPath, and for the destination of a chunked upload sanitizeRelPath with encodeRelPath.
import { DOMParser } from '@xmldom/xmldom'
import { encodeRelPath, sanitizeRelPath, toUpstreamDavPath } from './webdav-path.js'
import { isOwnHref } from './dav-own-href.js'

/** Body payloads the leaf forwards to Nextcloud. The leaf buffers request bodies
 *  (server.ts readBody → Buffer) and builds XML strings; a broad `BodyInit`
 *  (DOM lib) is unavailable under the leaf's node-only `lib`, so we enumerate
 *  the concrete types actually passed. */
type WebdavBody = Uint8Array | string

export interface DavEntry {
  href: string
  displayName: string
  contentType: string | null
  contentLength: number | null
  lastModified: string
  etag: string | null
  isCollection: boolean
}

/** The last segment of a DAV href as a name: hrefs are percent-encoded, a name is not (used when the server sends no displayname). */
function nameOfHref(href: string): string {
  const last = href.split('/').filter(Boolean).pop() ?? ''
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

/** Non-OK Nextcloud response — carries the upstream status for HTTP mapping. */
export class NextcloudUpstreamError extends Error {
  readonly status: number
  constructor(method: string, path: string, status: number, snippet: string) {
    super(`Nextcloud ${method} ${path} → ${status}: ${snippet}`)
    this.name = 'NextcloudUpstreamError'
    this.status = status
  }
}

/** A browser op arrived without the user's OIDC bearer. The server maps it to
 *  401; it is never retried with the admin credentials. */
export class WebdavAuthError extends Error {
  constructor() {
    super('missing x-webdav-bearer: browser ops run as the user, never as the Nextcloud admin')
    this.name = 'WebdavAuthError'
  }
}

export interface WebdavClientConfig {
  baseUrl: string
}

async function snippetOf(res: Response): Promise<string> {
  return res.text().then((t) => t.slice(0, 200)).catch(() => '')
}

export class WebdavClient {
  private readonly baseUrl: string

  constructor(cfg: WebdavClientConfig) {
    this.baseUrl = cfg.baseUrl.replace(/\/$/, '')
  }

  /** Per-request auth header for every op: the forwarded user bearer (WI-5b)
   *  and nothing else. The former admin Basic fallback ran any bearer-less
   *  request with the admin's rights (K5#3 / K5#32). */
  private auth(bearer: string | undefined): string {
    if (!bearer) throw new WebdavAuthError()
    return `Bearer ${bearer}`
  }

  private async request(
    method: string,
    path: string,
    bearer: string | undefined,
    opts: { headers?: Record<string, string>; body?: WebdavBody } = {},
  ): Promise<Response> {
    const authorization = this.auth(bearer)
    const wire = toUpstreamDavPath(path)
    const res = await fetch(this.baseUrl + wire, {
      method,
      headers: {
        Authorization: authorization,
        'OCS-APIRequest': 'true',
        ...opts.headers,
      },
      body: opts.body,
    })
    if (!res.ok) throw new NextcloudUpstreamError(method, wire, res.status, await snippetOf(res))
    return res
  }

  async propfind(path: string, bearer: string | undefined, depth: '0' | '1' = '1'): Promise<DavEntry[]> {
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<D:propfind xmlns:D="DAV:" xmlns:oc="http://owncloud.org/ns">
  <D:prop>
    <D:displayname/>
    <D:getcontenttype/>
    <D:getcontentlength/>
    <D:getlastmodified/>
    <D:getetag/>
    <D:resourcetype/>
    <oc:size/>
  </D:prop>
</D:propfind>`
    const res = await this.request('PROPFIND', path, bearer, {
      headers: { Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' },
      body,
    })
    const xml = await res.text()
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    const responses = Array.from(doc.getElementsByTagNameNS('DAV:', 'response'))
    const entries: DavEntry[] = []
    // Skip the collection's own entry. Nextcloud returns hrefs percent-encoded
    // (its own encoding rules), so compare decoded, normalised forms.
    const self = toUpstreamDavPath(path)
    for (const resp of responses) {
      const href = resp.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent ?? ''
      // Depth 0 asks about the path itself: there that entry is the answer.
      if (depth !== '0' && isOwnHref(href, self)) continue
      const propstat = resp.getElementsByTagNameNS('DAV:', 'propstat')[0]
      const prop = propstat?.getElementsByTagNameNS('DAV:', 'prop')[0]
      const resourcetype = prop?.getElementsByTagNameNS('DAV:', 'resourcetype')[0]
      const isCollection = (resourcetype?.getElementsByTagNameNS('DAV:', 'collection').length ?? 0) > 0
      const displayName =
        prop?.getElementsByTagNameNS('DAV:', 'displayname')[0]?.textContent ??
        nameOfHref(href)
      const contentType = prop?.getElementsByTagNameNS('DAV:', 'getcontenttype')[0]?.textContent ?? null
      const contentLengthStr = prop?.getElementsByTagNameNS('DAV:', 'getcontentlength')[0]?.textContent ?? null
      // A folder has no content length: Nextcloud reports what it holds as oc:size. Unknown stays null, never 0.
      const ocSizeStr = prop?.getElementsByTagNameNS('http://owncloud.org/ns', 'size')[0]?.textContent ?? null
      const sizeText = (contentLengthStr || ocSizeStr || '').trim()
      const contentLength = /^\d+$/.test(sizeText) ? parseInt(sizeText, 10) : null
      const lastModified = prop?.getElementsByTagNameNS('DAV:', 'getlastmodified')[0]?.textContent ?? ''
      const etag = prop?.getElementsByTagNameNS('DAV:', 'getetag')[0]?.textContent ?? null
      entries.push({ href, displayName, contentType, contentLength, lastModified, etag, isCollection })
    }
    return entries
  }

  async download(path: string, bearer: string | undefined): Promise<Response> {
    return this.request('GET', path, bearer)
  }

  async upload(
    path: string,
    bearer: string | undefined,
    body: WebdavBody,
    contentType: string,
    opts: { onlyNew?: boolean; mtime?: number } = {},
  ): Promise<void> {
    const headers = {
      'Content-Type': contentType,
      ...(opts.onlyNew ? { 'If-None-Match': '*' } : {}),
      ...(opts.mtime !== undefined ? { 'X-OC-Mtime': String(opts.mtime) } : {}),
    }
    await this.request('PUT', path, bearer, { headers, body })
  }

  async mkcol(path: string, bearer: string | undefined): Promise<void> {
    await this.request('MKCOL', path, bearer)
  }

  async delete(path: string, bearer: string | undefined): Promise<void> {
    await this.request('DELETE', path, bearer)
  }

  // The Destination is validated and encoded exactly like the source path:
  // it was a raw concatenation of whatever the caller sent (K5#2 / K5#32).
  async move(fromPath: string, toPath: string, bearer: string | undefined): Promise<void> {
    const destination = this.baseUrl + toUpstreamDavPath(toPath)
    await this.request('MOVE', fromPath, bearer, {
      headers: { Destination: destination, Overwrite: 'F' },
    })
  }

  async copy(fromPath: string, toPath: string, bearer: string | undefined): Promise<void> {
    const destination = this.baseUrl + toUpstreamDavPath(toPath)
    await this.request('COPY', fromPath, bearer, {
      headers: { Destination: destination, Overwrite: 'F' },
    })
  }

  /** Chunked upload, as the logged-in user (mirrors the kernel upload-chunk route): MKCOL the upload folder with
   *  the first chunk, PUT the chunks, MOVE-assemble on the last one. `sanitizedPath` is validated by the caller. */
  async uploadChunk(input: {
    bearer: string | undefined
    userId: string
    uploadId: string
    chunkIndex: number
    totalChunks: number
    sanitizedPath: string
    totalSize: string | null
    overwrite?: boolean
    mtime?: number
    body: WebdavBody | null
  }): Promise<{ complete: boolean }> {
    const user = encodeURIComponent(input.userId)
    const folderUrl = `${this.baseUrl}/remote.php/dav/uploads/${user}/${encodeURIComponent(input.uploadId)}`
    const headers: Record<string, string> = {
      Authorization: this.auth(input.bearer),
      'OCS-APIRequest': 'true',
      // K5#2 / S4#24: each segment encoded once. The decoded path went out raw,
      // so '#'/'?' cut the name and a non-Latin-1 character made the
      // Destination an illegal header value. sanitizeRelPath is idempotent on
      // an already-sanitised path and keeps this method safe for any caller.
      Destination: `${this.baseUrl}/remote.php/dav/files/${user}/${encodeRelPath(sanitizeRelPath(input.sanitizedPath))}`,
      ...(input.totalSize ? { 'OC-Total-Length': input.totalSize } : {}),
    }
    const call = async (method: string, url: string, init: RequestInit, alsoFine?: number): Promise<void> => {
      const res = await fetch(url, { ...init, method })
      if (!res.ok && res.status !== alsoFine) throw new NextcloudUpstreamError(method, url, res.status, await snippetOf(res))
    }

    // 405: the folder is there already, the first chunk is being sent again
    if (input.chunkIndex === 0) await call('MKCOL', folderUrl, { headers }, 405)
    // Nextcloud numbers the parts from 1 to 10000 and assembles them in that order
    await call('PUT', `${folderUrl}/${String(input.chunkIndex + 1).padStart(5, '0')}`, { headers, body: input.body })

    const isLast = input.chunkIndex === input.totalChunks - 1
    if (isLast) {
      await call('MOVE', `${folderUrl}/.file`, {
        headers: {
          ...headers,
          Overwrite: input.overwrite ? 'T' : 'F',
          // Nextcloud reads the date of the file from the request that stores it
          ...(input.mtime !== undefined ? { 'X-OC-Mtime': String(input.mtime) } : {}),
        },
      })
    }
    return { complete: isLast }
  }
}

/** Build a WebdavClient from the leaf's environment (NEXTCLOUD_URL). */
export function createWebdavClient(): WebdavClient {
  return new WebdavClient({
    baseUrl: process.env.NEXTCLOUD_URL ?? 'http://nextcloud',
  })
}
