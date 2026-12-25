// gremion-ui/src/lib/server/files/backend/port.ts
// Branch-by-abstraction seam for the files (Nextcloud WebDAV) browser subsystem.
//
// FilesBackendPort is the interface the files-browser route handlers
// (routes/api/files/[...path] + routes/api/files/upload-chunk) call once the
// seam is wired in. The method set is the exact browser-CRUD subset the routes
// drive against the kernel `createNextcloudClient` (propfind/download/upload/
// mkcol/delete/move/copy), plus the chunked-upload assembly the upload-chunk
// route runs as the same person.
//
// The ops are webdav-path-level (they take the pre-built `/remote.php/dav/…`
// fragment + username, exactly like NextcloudClient) so the route keeps
// buildWebdavPath — the InprocessFilesClient is then a transparent delegate and
// behavior stays byte-identical to the pre-seam monolith. The WOPI/edit-token
// and Collabora/newsletter uses of nextcloud-client are NOT part of this seam
// (they stay in-process, out of scope of the browser extraction).
//
// This file has NO runtime deps beyond the DavEntry type re-export — it is a
// near-pure TypeScript interface.

// DavEntry is the NC-level PROPFIND row shape. Re-exported from the (unmoved)
// kernel nextcloud-client so the route + service-client reference the seam,
// never nextcloud-client directly (see boundary rule no-files-route-to-nc).
export type { DavEntry } from '../nextcloud-client'
import type { DavEntry } from '../nextcloud-client'

/** Logical inputs for one chunked-upload PUT (+ MOVE assemble on the last chunk).
 *  `sanitizedPath` and `uploadId` are already validated by the route BEFORE the
 *  port is called; the implementation only performs the NC round-trips. */
export interface UploadChunkInput {
  /** Nextcloud user id (= Keycloak sub) — namespaces the DAV upload session. */
  userId: string
  /** Client-supplied upload session id (format-validated by the route). */
  uploadId: string
  chunkIndex: number
  totalChunks: number
  /** finalPath after sanitizeRelPath() — the literal name (not percent-encoded), relative to the user webdav root. */
  sanitizedPath: string
  /** OC-Total-Length for the final assemble MOVE (optional). */
  totalSize: string | null
  /** True replaces a file that has the name; otherwise the assembly is refused (412). */
  overwrite?: boolean
  /** The modification date the assembled file gets, in whole seconds; without it the time of the upload. */
  mtime?: number
  /** The chunk bytes. Null is legal only for a single-chunk (totalChunks===1). */
  body: ReadableStream<Uint8Array> | null
  /** The bytes the body declares: passed on, so that a part that breaks off is refused and not kept. */
  length?: number
}

export interface UploadChunkResult {
  /** True when this was the last chunk (assemble MOVE ran). */
  complete: boolean
}

export interface FilesBackendPort {
  /**
   * Discriminant identifying which implementation is in use.
   * 'inprocess' = in-process createNextcloudClient calls (byte-identical to the
   * monolith); 'service' = HTTP ACL calls to the files-service leaf.
   */
  readonly kind: 'inprocess' | 'service'

  // ── Browser WebDAV ops (webdav-path-level, mirror NextcloudClient) ──────────
  /** PROPFIND a directory (Depth:1 unless `depth` says otherwise) → the DAV entry rows below it. Depth '0' asks
   *  about the path itself and lists nothing below it: it answers with that one entry (file or folder) or fails with
   *  the upstream status (404 = not there or not visible to this user). */
  propfind(webdavPath: string, uname: string, depth?: '0' | '1'): Promise<DavEntry[]>
  /** False only where it is known that the person may create no file in the folder; a listing then offers no upload. */
  mayCreate(webdavPath: string, uname: string): Promise<boolean>
  /** GET a file → the raw upstream streaming Response. */
  download(webdavPath: string, uname: string): Promise<Response>
  /** PUT a file body. With `onlyNew` a file that has the name is kept and Nextcloud answers 412. `length` is the
   *  bytes the body declares: passed on, so that Nextcloud refuses a body that breaks off instead of keeping it.
   *  `mtime` is the modification date the file gets, in whole seconds; without it the time of the upload. */
  upload(webdavPath: string, uname: string, body: BodyInit, contentType: string, opts?: { onlyNew?: boolean; length?: number; mtime?: number }): Promise<void>
  /** MKCOL a collection (folder). */
  mkcol(webdavPath: string, uname: string): Promise<void>
  /** DELETE a resource. */
  delete(webdavPath: string, uname: string): Promise<void>
  /** MOVE (rename) a resource. */
  move(fromPath: string, toPath: string, uname: string): Promise<void>
  /** COPY a resource. */
  copy(fromPath: string, toPath: string, uname: string): Promise<void>

  // ── Chunked upload assembly ─────────────────────────────────────────────────
  /** PUT one chunk into the DAV upload session (made with the first chunk); on the last chunk, MOVE-assemble
   *  it into the user's files. Returns { complete } — true iff the assemble ran. */
  uploadChunk(input: UploadChunkInput): Promise<UploadChunkResult>
}
