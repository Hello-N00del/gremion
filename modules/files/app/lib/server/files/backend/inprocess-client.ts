// gremion-ui/src/lib/server/files/backend/inprocess-client.ts
// Branch-by-abstraction default path; byte-identical to the pre-seam files
// browser behavior until the deliberate (HELD) cutover to 'service'.
//
// The 7 browser WebDAV ops are thin delegates to a single per-request
// createNextcloudClient (constructed once with the caller's OIDC bearer, exactly
// like the pre-seam route which did `const nc = createNextcloudClient({...})`
// once per request). The chunked upload follows Nextcloud's sequence with the
// same bearer (NEXTCLOUD_URL via serviceEnv): MKCOL the upload folder with the
// first chunk, PUT the chunks, MOVE-assemble on the last one. A person reaches
// their own upload folder and files only, so no other login can do it for them.
//
// Callers use FilesBackendPort.

import { error } from '@sveltejs/kit'
import { createNextcloudClient } from '../nextcloud-client'
import { serviceEnv } from '$lib/server/env/service-env'
import { throwBadGateway } from '$lib/server/files/upstream-failure'
import type { DavEntry, FilesBackendPort, UploadChunkInput, UploadChunkResult } from './port'
import { encodeRelPath } from '../webdav-path'

export class InprocessFilesClient implements FilesBackendPort {
  readonly kind = 'inprocess' as const

  private readonly webdavBearer: string | undefined
  private _nc: ReturnType<typeof createNextcloudClient> | undefined

  constructor(opts: { webdavBearer?: string } = {}) {
    this.webdavBearer = opts.webdavBearer
  }

  /** The per-request Nextcloud client, built lazily on first WebDAV op with the
   *  logged-in user's Keycloak access token (WI-5b OIDC bearer) — identical to
   *  the pre-seam route's single `const nc = createNextcloudClient({...})`.
   *  Lazy so the chunked-upload path (its own fetches with the same bearer)
   *  does not construct an unused client. */
  private get nc(): ReturnType<typeof createNextcloudClient> {
    if (!this._nc) this._nc = createNextcloudClient({ webdavBearer: this.webdavBearer })
    return this._nc
  }

  // ── Browser WebDAV ops ───────────────────────────────────────────────────────

  propfind(webdavPath: string, uname: string, depth?: '0' | '1'): Promise<DavEntry[]> {
    return depth === undefined ? this.nc.propfind(webdavPath, uname) : this.nc.propfind(webdavPath, uname, depth)
  }

  mayCreate(webdavPath: string, uname: string): Promise<boolean> {
    return this.nc.mayCreate(webdavPath, uname)
  }

  download(webdavPath: string, uname: string): Promise<Response> {
    return this.nc.download(webdavPath, uname)
  }

  async upload(webdavPath: string, uname: string, body: BodyInit, contentType: string, opts?: { onlyNew?: boolean; length?: number; mtime?: number }): Promise<void> {
    await (opts ? this.nc.upload(webdavPath, uname, body, contentType, opts) : this.nc.upload(webdavPath, uname, body, contentType))
  }

  async mkcol(webdavPath: string, uname: string): Promise<void> {
    await this.nc.mkcol(webdavPath, uname)
  }

  async delete(webdavPath: string, uname: string): Promise<void> {
    await this.nc.delete(webdavPath, uname)
  }

  async move(fromPath: string, toPath: string, uname: string): Promise<void> {
    await this.nc.move(fromPath, toPath, uname)
  }

  async copy(fromPath: string, toPath: string, uname: string): Promise<void> {
    await this.nc.copy(fromPath, toPath, uname)
  }

  // ── Chunked upload assembly ───────────────────────────────────────────────────
  // Auth + param/path validation stay in the route handler (thrown BEFORE this
  // is called), so no fetch runs on a rejected request. The literal name is
  // encoded per segment in the Destination.
  async uploadChunk(input: UploadChunkInput): Promise<UploadChunkResult> {
    // G-023: env via `$env/dynamic/private`, not `process.env`.
    const ncUrl = serviceEnv('NEXTCLOUD_URL')?.replace(/\/$/, '')
    if (!ncUrl) throw error(500, 'Nextcloud env vars not configured')
    if (!this.webdavBearer) throw error(401, 'Unauthenticated')

    const user = encodeURIComponent(input.userId)
    const folderUrl = `${ncUrl}/remote.php/dav/uploads/${user}/${encodeURIComponent(input.uploadId)}`
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.webdavBearer}`,
      'OCS-APIRequest': 'true',
      // named on every step, as Nextcloud's chunked upload asks
      Destination: `${ncUrl}/remote.php/dav/files/${user}/${encodeRelPath(input.sanitizedPath)}`,
      // the size of the whole file: Nextcloud refuses to assemble one that does not add up to it
      ...(input.totalSize ? { 'OC-Total-Length': input.totalSize } : {}),
    }
    const call = async (step: string, url: string, init: RequestInit & { duplex?: 'half' }, alsoFine?: number) => {
      const res = await fetch(url, init)
      if (res.ok || res.status === alsoFine) return
      const snippet = await res.text().then((t) => t.slice(0, 200)).catch(() => '')
      // The response body can echo the DAV path and the user's Nextcloud id: log it, never answer it.
      const failure = Object.assign(new Error(`${step} failed: ${res.status} ${snippet}`), { name: 'NextcloudResponseError', status: res.status })
      // a taken name (412), a refusal (403) and no room (507) travel on with their status, so that the route can say
      // so; anything else is a 502
      if (res.status === 412 || res.status === 403 || res.status === 507) throw failure
      throwBadGateway(failure, '[files:upstream]', { op: 'upload-chunk' })
    }

    // 405: the folder is there already, the first chunk is being sent again
    if (input.chunkIndex === 0) await call('Upload folder', folderUrl, { method: 'MKCOL', headers }, 405)
    // Nextcloud numbers the parts from 1 to 10000 and assembles them in that order
    const part = String(input.chunkIndex + 1).padStart(5, '0')
    // The DOM typings lack `duplex`; widen only that one field, as nextcloud-client.ts does.
    // Node fetch requires duplex for a streaming request body: the route hands over the request's stream. Its length
    // is named only then (fetch names the length of any other body itself).
    const stream = input.body instanceof ReadableStream
    await call('Chunk upload', `${folderUrl}/${part}`, {
      method: 'PUT',
      headers: { ...headers, ...(stream && input.length !== undefined ? { 'Content-Length': String(input.length) } : {}) },
      body: input.body,
      ...(stream ? { duplex: 'half' } : {}),
    })

    const isLast = input.chunkIndex === input.totalChunks - 1
    // Note: Nextcloud upload sessions expire after 24 hours; ensure upload completes within that window.
    if (isLast) {
      await call('Chunk assembly', `${folderUrl}/.file`, {
        method: 'MOVE',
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
