import { error, isHttpError, json } from '@sveltejs/kit'
import type { RequestEvent, RequestHandler } from '@sveltejs/kit'
import { Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import { sanitizeRelPath } from '$lib/server/files/webdav-path'
import { resolveAddress } from '$lib/server/files/unit-folders'
import { resolveFilesBackendOr503 } from '$lib/server/files/backend/resolve'
import { describeUpstreamFailure, nameTaken, throwUploadFailure, upstreamStatus } from '$lib/server/files/upstream-failure'
import { assertRoomFor, incomingBytes } from '$lib/server/files/storage-limit'
import { MAX_UPLOAD_BYTES, uploadMtime } from '$lib/files/upload-limit'
import { DELETE as deleteEntry, GET as readEntry, PATCH as changeEntry, PUT as storeEntry } from '../[...path]/+server'

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

function requireWrite(user: SessionUser): void {
  if (user.roles.length === 1 && user.roles[0] === Role.Guest) {
    throw error(403, 'Read-only')
  }
}

// G-023: uploadId is interpolated into the Nextcloud DAV URL between
// `/dav/uploads/<userId>/` and `/<chunk>`. Without a format check a hostile
// client could send `../other-user-id/some-upload` to escape its per-user
// namespace. The session-user prefix already namespaces writes (an attacker
// would also need to write into that other user's path), so this regex is
// defence-in-depth — restrict to a safe character set typical of UUID/ULID
// upload IDs so the URL stays well-formed.
// The first character is alphanumeric: `.` and `..` fit the old set and, spliced
// into /dav/uploads/<userId>/<uploadId>/, climb out of the caller's own upload
// folder once fetch normalises the URL.
const UPLOAD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

// Nextcloud numbers the parts of one upload from 1 to 10000
const MAX_CHUNKS = 10_000

// This address is also that of a top-level file or folder called "upload-chunk", and SvelteKit gives it to this
// route. The chunk upload is the POST; every other method is that entry's and goes to the files route.
const asEntry = (handler: RequestHandler): RequestHandler => (event) => handler({ ...event, params: { path: 'upload-chunk' } })

export const GET: RequestHandler = asEntry(readEntry)
export const PUT: RequestHandler = asEntry(storeEntry)
export const PATCH: RequestHandler = asEntry(changeEntry)
export const DELETE: RequestHandler = asEntry(deleteEntry)

export const POST: RequestHandler = async (event) => {
  const user = requireAuth(event)
  requireWrite(user)

  const p = event.url.searchParams
  const uploadId = p.get('uploadId')
  const chunkIndex = parseInt(p.get('chunkIndex') ?? '0', 10)
  const totalChunks = parseInt(p.get('totalChunks') ?? '1', 10)
  const finalPath = p.get('finalPath')
  const totalSize = p.get('totalSize')

  if (!uploadId || !finalPath) throw error(400, 'Missing uploadId or finalPath')
  if (!UPLOAD_ID_PATTERN.test(uploadId)) throw error(400, 'Invalid uploadId format')
  if (!(chunkIndex >= 0 && chunkIndex < totalChunks && totalChunks <= MAX_CHUNKS)) throw error(400, 'Invalid chunk params')

  // A part always brings bytes: an empty file goes up as one PUT.
  const body = event.request.body
  if (!body) throw error(400, 'Empty chunk')

  // The storage limit counts the whole file, and Nextcloud refuses to assemble one whose length differs from the
  // total named here (OC-Total-Length): the last chunk has to name it.
  const isLast = chunkIndex === totalChunks - 1
  const total = totalSize !== null && /^\d+$/.test(totalSize) ? Number(totalSize) : null
  if (isLast && !total) throw error(400, 'Missing totalSize')

  // Apply the same path-traversal guard as `routes/api/files/[...path]`. finalPath is literal: reading it from
  // the query decoded it once.
  // The address names a unit's folder by the unit id; Nextcloud knows it by its mount point.
  const sanitizedPath = sanitizeRelPath(
    (await resolveAddress(finalPath, '[files:upstream]', { op: 'upload-chunk', requestPath: finalPath })).path
  )

  // The upload folder, the chunk PUT and the assemble MOVE go through the files
  // backend seam with the person's own token, as every other file operation
  // does: Nextcloud decides what they may write. Flag OFF (FILES_BACKEND unset)
  // → the inprocess client; FILES_BACKEND=service routes the chunk to the files
  // leaf. Auth + uploadId/path validation stay above so a rejected request never
  // reaches Nextcloud.
  const resolved = resolveFilesBackendOr503({ webdavBearer: event.locals.accessToken ?? undefined })
  if (resolved instanceof Response) return resolved
  // every chunk is checked, the file is counted once. The total is the page's word until Nextcloud has assembled a
  // file of that length, so until then no more than one request can bring is held for it
  const settle = await assertRoomFor(Math.max(total ?? 0, incomingBytes(event.request)), {
    reserve: isLast,
    heldAtMost: MAX_UPLOAD_BYTES,
  })
  const declared = event.request.headers.get('content-length')
  // the date the file has on the device
  const mtime = uploadMtime(p.get('mtime'))
  let stored = false
  try {
    const { complete } = await resolved.uploadChunk({
      userId: user.id,
      uploadId,
      chunkIndex,
      totalChunks,
      sanitizedPath,
      totalSize,
      overwrite: p.get('overwrite') === 'true',
      body: body as ReadableStream<Uint8Array>,
      ...(declared !== null && /^\d+$/.test(declared) ? { length: Number(declared) } : {}),
      ...(mtime !== undefined ? { mtime } : {})
    })
    stored = true
    return json({ success: true, complete })
  } catch (err) {
    // the assembly never replaces a file unless the request says so: Nextcloud answers 412 for a taken name
    if (upstreamStatus(err) === 412) {
      describeUpstreamFailure(err, '[files:upstream]', { op: 'upload-chunk' })
      throw error(409, nameTaken())
    }
    // already an answer of ours
    if (isHttpError(err)) throw err
    // anything else, Nextcloud or the files service not being reached included
    throwUploadFailure(err, '[files:upstream]', { op: 'upload-chunk' })
  } finally {
    settle(stored)
  }
}
