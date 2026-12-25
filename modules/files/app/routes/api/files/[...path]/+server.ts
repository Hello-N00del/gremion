import { error, isHttpError, json } from '@sveltejs/kit'
import type { RequestEvent, RequestHandler } from '@sveltejs/kit'
import { m } from '$lib/i18n/paraglide/messages.js'
import { resolveFilesBackendOr503 } from '$lib/server/files/backend/resolve'
import { NextcloudResponseError } from '$lib/server/files/backend'
import { buildWebdavPath } from '$lib/server/files/webdav-path'
import { createNextcloudClient } from '$lib/server/files/nextcloud-client'
import { assertRoomFor, incomingBytes, type Settle } from '$lib/server/files/storage-limit'
import { MAX_UPLOAD_BYTES, uploadMtime } from '$lib/files/upload-limit'
import { isOwnHref } from '$lib/server/files/dav-own-href'
import { lacksFolderAccess, mayLearnOfUnit } from '$lib/server/files/folder-access'
import { nameTaken, describeUpstreamFailure, errorLogDescriptor, throwBadGateway, throwUploadFailure, upstreamStatus } from '$lib/server/files/upstream-failure'
import { Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import { fileResponseContentType, isViewableFile } from '$lib/files/editable-types'
import {
  unitFolderFixed, unitFolderKept, byMountPoint, createFolderLookup, isUnitFolderRoot, plainTopLevelNames, resolveAddress, toAddressEntry,
} from '$lib/server/files/unit-folders'
import type { FolderLookup, UnitFolder } from '$lib/server/files/unit-folders'

/** F1-FIX-03 / H17: the CSP of every user-file response (see GET). */
const FILE_RESPONSE_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'"

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

/** True for a user whose ONLY role is Guest. Guests are not provisioned a
 *  Nextcloud account (no OIDC user, no WebDAV root), so any files call on their
 *  bearer 404s → 502 → "<!DOCTYPE … is not valid JSON" in the browser (#194).
 *  Callers short-circuit such users with a clean, typed JSON response. */
function isGuestOnly(user: SessionUser): boolean {
  return user.roles.length === 1 && user.roles[0] === Role.Guest
}

function requireWrite(user: SessionUser): void {
  if (isGuestOnly(user)) {
    throw error(403, 'Read-only')
  }
}

/**
 * The destination of a rename, move or copy arrives in the JSON body as it is written into an address, each segment
 * percent-encoded (the route parameter and the query are already decoded). It is decoded exactly once, here, and
 * before a unit id in it becomes a mount point, which is a literal name and is never decoded.
 */
function decodeDestination(destination: unknown): string {
  if (typeof destination !== 'string') throw error(400, 'Invalid destination')
  try {
    return decodeURIComponent(destination)
  } catch {
    throw error(400, 'Invalid path encoding')
  }
}

/**
 * #161 instrumentation: emit a structured diagnostic when Nextcloud answers a
 * files request with an HTML page / non-JSON body / 401 where WebDAV XML was
 * expected — the non-reproducible "<!DOCTYPE … is not valid JSON" failure that
 * recurs for normal users "after concurrent work". We do NOT claim a root-cause
 * fix; this log captures enough state (request path, NC status + key headers +
 * body snippet, and the bearer/token expiry state) to diagnose it from a real
 * occurrence. The single-line `[files:nc-bearer-drop]` tag matches the
 * `[routeTag]` console.error convention used by finance/route-errors.ts.
 */
function logBearerDropDiagnostic(
  event: RequestEvent,
  paramPath: string,
  ncErr: NextcloudResponseError
): void {
  const now = Date.now()
  const expires = event.locals.accessTokenExpires
  // We never trigger a refresh here — the Auth.js jwt() callback owns refresh and
  // runs before this handler. So "refreshAttempted" is always false at this seam;
  // the value worth capturing is whether the bearer was ALREADY expired when NC
  // rejected it (would point at a refresh/clock-skew gap) vs. still-valid (would
  // point at NC-side config drift / user_oidc cache eviction).
  const tokenState = {
    hasBearer: Boolean(event.locals.accessToken),
    expiresAt: expires ? new Date(expires).toISOString() : null,
    expiresInMs: expires ? expires - now : null,
    expiredAtRequest: expires ? expires <= now : null,
    refreshAttemptedHere: false,
  }
  console.error('[files:nc-bearer-drop]', {
    requestPath: paramPath,
    webdavMethod: ncErr.method,
    ncStatus: ncErr.status,
    ncContentType: ncErr.contentType,
    ncIsHtml: ncErr.isHtml,
    ncBodySnippet: ncErr.bodySnippet,
    tokenState,
  })
}

function ncUsername(user: SessionUser): string {
  // Nextcloud provisions OIDC users with --unique-uid=0, so the Nextcloud
  // user id IS the Keycloak UUID (token.sub → user.id), NOT preferred_username.
  // The WebDAV root is /remote.php/dav/files/<uuid>/; using the username 404s
  // (→ 502 → "unexpected token" in the Dokumente browser). Matches the
  // provisioning side and upload-chunk, which already key by user.id.
  return user.id
}

/**
 * What a listing shows of a unit's folder: its address (the unit id) and the unit's plain name, never the mount
 * point. Below a unit's folder only the first path segment changes; at the top level every unit folder of the
 * customer is looked up. When that lookup fails the names lose the customer's key at least.
 */
async function asAddresses<T extends { path: string; name: string; is_dir: boolean }>(
  files: T[], paramPath: string, unit: UnitFolder | null, lookup: FolderLookup,
): Promise<T[]> {
  if (unit) return files.map((f) => toAddressEntry(f, byMountPoint([unit])))
  if (paramPath.replace(/^\/+|\/+$/g, '') !== '') return files
  try {
    const folders = byMountPoint(await lookup.all())
    // a folder at the top level that no unit's ledger row names (a row lost, a unit gone) is still shown without the suffix
    return plainTopLevelNames(files.map((f) => toAddressEntry(f, folders)))
  } catch (err) {
    console.error('[files] the folders of the units could not be looked up; the listing shows plain names without addresses:', err)
    return plainTopLevelNames(files)
  }
}


export const GET: RequestHandler = async (event) => {
  const user = requireAuth(event)
  // #194: guests are never provisioned a Nextcloud account, so a WebDAV call on
  // their bearer always fails (404 → 502 → "<!DOCTYPE … is not valid JSON"). The
  // /files page + nav entry are now member-gated, but answer a clean, typed JSON
  // 403 here too (defense in depth) so a direct API hit or a stale client never
  // sees a raw parse error. The client renders this reason as a "kein
  // Dokumentenzugriff" state instead of an error banner.
  if (isGuestOnly(user)) {
    return json(
      { success: false, error: 'no_document_access', reason: 'no_document_access' },
      { status: 403 }
    )
  }
  const resolved = resolveFilesBackendOr503({ webdavBearer: event.locals.accessToken ?? undefined })
  if (resolved instanceof Response) return resolved
  const backend = resolved
  const paramPath = event.params.path ?? ''
  // the address names a unit's folder by the unit id; Nextcloud knows it by its mount point
  const lookup = createFolderLookup()
  const { path: ncPath, unit } = await resolveAddress(paramPath, '[files:upstream]', { op: 'GET', requestPath: paramPath }, lookup)
  const webdavPath = buildWebdavPath(ncUsername(user), ncPath)

  try {
    // A file or a folder is what Nextcloud says: a name says nothing ("README" is a file, "Sitzung 12.03.2024" a
    // folder). ?list=1 asks for the listing without that question, and the top level is a folder. An answer that
    // does not say "folder" is downloaded.
    const isFile = paramPath !== '' && !event.url.searchParams.has('list') &&
      (await backend.propfind(webdavPath, ncUsername(user), '0'))[0]?.isCollection !== true
    if (isFile) {
      const upstream = await backend.download(webdavPath, ncUsername(user))
      const filename = paramPath.split('/').pop() ?? 'download'
      // F1-FIX-03 / H17: the Content-Type is fixed per extension (never the
      // upstream value, which follows the uploaded file), and only the fixed
      // viewable list (no .svg) is ever inline.
      const contentType = fileResponseContentType(filename)
      const inline = event.url.searchParams.get('inline') === '1' && isViewableFile(filename)
      const disposition = inline
        ? `inline; filename*=UTF-8''${encodeURIComponent(filename)}`
        : `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
      const headers: Record<string, string> = {
        'Content-Type': contentType,
        'Content-Disposition': disposition,
        'X-Content-Type-Options': 'nosniff',
      }
      // A user file never runs script on the app origin: `sandbox` gives the
      // document an opaque origin with scripts off, `default-src 'none'` loads
      // nothing. Images and text still display under it. The one exception is
      // an inline PDF: browsers refuse to start their PDF viewer in a sandboxed
      // document, and that viewer does not run the file's script in this origin.
      if (!(inline && contentType === 'application/pdf')) {
        headers['Content-Security-Policy'] = FILE_RESPONSE_CSP
      }
      return new Response(upstream.body, { headers })
    }
    const uname = ncUsername(user)
    // for the page, which offers no upload where nothing can be created; unknown counts as yes
    const mayCreate = async () => {
      try {
        return await backend.mayCreate(webdavPath, uname)
      } catch (err) {
        console.warn('[files] the permissions of a folder could not be read', errorLogDescriptor(err))
        return true
      }
    }
    const [entries, writable] = await Promise.all([backend.propfind(webdavPath, uname), mayCreate()])
    // Strip the full DAV prefix so paths returned to the client are relative
    // (e.g. "Projects/Plan.pdf", not "/remote.php/dav/files/testuser/Projects/Plan.pdf").
    // This prevents path doubling when the client appends the path back to the API URL.
    const baseDavPath = `/remote.php/dav/files/${encodeURIComponent(uname)}/`
    const files = entries
      // The folder itself is never one of its entries. The backend skips it; this compares decoded,
      // normalised paths again, so the listing does not depend on how the backend spelled the name.
      .filter((e) => !isOwnHref(e.href, webdavPath))
      .map((e) => {
        // Nextcloud emits hrefs with the configured webroot prefix
        // (overwritewebroot=/cloud → "/cloud/remote.php/dav/files/<user>/…"),
        // so locate the DAV base within the href instead of assuming it starts it.
        const baseIdx = e.href.indexOf(baseDavPath)
        const rel = baseIdx >= 0
          ? e.href.slice(baseIdx + baseDavPath.length).replace(/\/$/, '')
          : e.href.replace(/\/$/, '')
        return {
          path: rel,
          name: e.displayName,
          is_dir: e.isCollection,
          is_locked: false,
          etag: e.etag ?? '',
          // null = Nextcloud did not report a size: shown as a dash, never as 0 B
          size: e.contentLength,
          last_modified: new Date(e.lastModified).toISOString(),
        }
      })
      // Skip the entry for the directory itself (empty rel path = current dir)
      .filter((f) => f.path !== '')
    return json({
      success: true,
      files: await asAddresses(files, paramPath, unit, lookup),
      ...(writable ? {} : { can_create: false }),
    })
  } catch (err) {
    // #161: when Nextcloud rejects the bearer it returns an HTML login/error page
    // (or a 401) where WebDAV XML was expected — the non-reproducible
    // "<!DOCTYPE … is not valid JSON" failure that recurs "after concurrent
    // work". Capture a structured diagnostic so a real occurrence can be
    // root-caused (this is NOT a fix — the trigger is still unknown), then return
    // a clean, typed JSON error the client can render as a retry state rather
    // than letting the raw HTML reach res.json().
    if (err instanceof NextcloudResponseError && (err.isHtml || err.status === 401)) {
      logBearerDropDiagnostic(event, paramPath, err)
      // 502 (not 401): by the time this handler runs the authGuard has validated
      // the stura session and the Auth.js jwt() callback has refreshed the access
      // token, so an NC 401/HTML means NC rejected an otherwise-valid bearer — a
      // server-side condition, not a user session expiry. Returning 401 would
      // bounce the browser to /auth/login and, with auto-sign-in, loop forever.
      // A typed 502 lets the client show a reportable "could not load" retry
      // state instead of an unbreakable redirect cycle.
      return json(
        { success: false, error: 'nextcloud_unavailable', reason: 'nextcloud_unavailable' },
        { status: 502 }
      )
    }
    // A WebDAV 404/403 (folder absent or no access for this user) must surface
    // as a clean status — not a 502. A 502 from this endpoint is re-wrapped by
    // the edge proxy as an HTML error page, and the client's res.json() then
    // throws "Unexpected token '<'". Map the upstream status through instead.
    // The upstream text names the internal DAV path (and with it the user's Nextcloud id): the
    // caller gets a plain German message, the detail goes to the server log only.
    const failure = describeUpstreamFailure(err, '[files:upstream]', { op: 'GET', requestPath: paramPath })
    // A unit's folder the member has no access to is answered as not found by Nextcloud. The browser is told
    // what that means (typed, no raw status), decided by what Nextcloud shows this member of the unit's top level.
    if (unit && (failure.status === 404 || failure.status === 403) && (await lacksFolderAccess(backend, ncUsername(user), unit, ncPath))) {
      // a unit that is visible to its own committee only is not confirmed to anybody else: the answer stays the plain 404
      if (!(await mayLearnOfUnit(user, unit.unitId))) throw error(404, m['files.upstreamNotFound']())
      return json({ success: false, error: 'no_folder_access', reason: 'no_folder_access' }, { status: 403 })
    }
    throw error(failure.status, failure.message)
  }
}

export const PUT: RequestHandler = async (event) => {
  const user = requireAuth(event)
  requireWrite(user)
  const resolved = resolveFilesBackendOr503({ webdavBearer: event.locals.accessToken ?? undefined })
  if (resolved instanceof Response) return resolved
  const backend = resolved
  const paramPath = event.params.path ?? ''
  const uname = ncUsername(user)
  const webdavPath = buildWebdavPath(uname, (await resolveAddress(paramPath, '[files:upstream]', { op: 'PUT', requestPath: paramPath })).path)
  const mkdir = event.url.searchParams.get('mkdir') === 'true'
  const declared = event.request.headers.get('content-length')
  // The adapter gives a route no body where a request names no Content-Type. Bytes that were announced and did not
  // arrive are not stored as an empty file; a request that announces none still stores one.
  const announced = Number(declared) > 0 || event.request.headers.has('transfer-encoding')
  if (!mkdir && announced && !event.request.body) throw error(400, 'Missing request body')
  // the storage limit, outside the try: its refusal is answered as it is, never as an upstream failure. A declared
  // length is the page's word, so while the upload runs no more than one request can bring is held for it
  const settle = mkdir
    ? undefined
    : await assertRoomFor(incomingBytes(event.request), { reserve: true, heldAtMost: MAX_UPLOAD_BYTES })
  let stored = false
  // ?overwrite=false: a file that has the name is kept, and the answer is 409
  const onlyNew = event.url.searchParams.get('overwrite') === 'false'
  // ?mtime=: the date the file has on the device
  const mtime = uploadMtime(event.url.searchParams.get('mtime'))

  try {
    if (mkdir) {
      await backend.mkcol(webdavPath, uname)
    } else {
      const contentType = event.request.headers.get('Content-Type') ?? 'application/octet-stream'
      const body = event.request.body as ReadableStream<Uint8Array>
      const opts = {
        ...(onlyNew ? { onlyNew } : {}),
        ...(declared !== null && /^\d+$/.test(declared) ? { length: Number(declared) } : {}),
        ...(mtime !== undefined ? { mtime } : {}),
      }
      await (Object.keys(opts).length > 0
        ? backend.upload(webdavPath, uname, body, contentType, opts)
        : backend.upload(webdavPath, uname, body, contentType))
      stored = true
    }
    return json({ success: true })
  } catch (err) {
    if (onlyNew && upstreamStatus(err) === 412) {
      describeUpstreamFailure(err, '[files:upstream]', { op: 'PUT', requestPath: paramPath })
      throw error(409, nameTaken())
    }
    throwUploadFailure(err, '[files:upstream]', { op: 'PUT', requestPath: paramPath })
  } finally {
    settle?.(stored)
  }
}

export const DELETE: RequestHandler = async (event) => {
  const user = requireAuth(event)
  requireWrite(user)
  const resolved = resolveFilesBackendOr503({ webdavBearer: event.locals.accessToken ?? undefined })
  if (resolved instanceof Response) return resolved
  const backend = resolved
  const paramPath = event.params.path ?? ''
  const uname = ncUsername(user)
  const lookup = createFolderLookup()
  const webdavPath = buildWebdavPath(uname, (await resolveAddress(paramPath, '[files:upstream]', { op: 'DELETE', requestPath: paramPath }, lookup)).path)

  try {
    if (await isUnitFolderRoot(paramPath, lookup)) {
      // the folder of a unit goes away with the unit, never from the file browser
      throw error(403, unitFolderKept())
    }
    await backend.delete(webdavPath, uname)
    return json({ success: true })
  } catch (err) {
    if (isHttpError(err)) throw err
    throwBadGateway(err, '[files:upstream]', { op: 'DELETE', requestPath: paramPath })
  }
}

export const PATCH: RequestHandler = async (event) => {
  const user = requireAuth(event)
  requireWrite(user)
  const resolved = resolveFilesBackendOr503({ webdavBearer: event.locals.accessToken ?? undefined })
  if (resolved instanceof Response) return resolved
  const backend = resolved
  const paramPath = event.params.path ?? ''
  const uname = ncUsername(user)
  // one look-up of the unit folders for the whole request: the source, the question whether it is a unit's top
  // level, and the destination all ask about the same folders
  const lookup = createFolderLookup()
  const webdavPath = buildWebdavPath(uname, (await resolveAddress(paramPath, '[files:upstream]', { op: 'PATCH', requestPath: paramPath }, lookup)).path)

  let body: { action: string; destination: string }
  try {
    body = await event.request.json()
  } catch {
    throw error(400, 'Invalid JSON body')
  }

  const { action, destination } = body
  if (!action || !destination) throw error(400, 'Missing action or destination')
  const target = decodeDestination(destination)
  // set by a copy only: a move or a rename brings no new bytes
  let settle: Settle | undefined
  let stored = false

  try {
    if ((action === 'move' || action === 'rename') && (await isUnitFolderRoot(paramPath, lookup))) {
      // the folder of a unit is named by the unit and follows its name: renaming or moving it here would
      // cut it loose from the unit
      throw error(403, unitFolderFixed())
    }
    if (action === 'move' || action === 'rename') {
      // G-021: route the rename destination through buildWebdavPath so the
      // shared path-traversal guard catches `..` segments. This makes rename
      // semantics match move/copy: `destination` is interpreted as a path
      // relative to the user's webdav root, not appended to the source dir.
      const destPath = buildWebdavPath(uname, (await resolveAddress(target, '[files:upstream]', { op: 'PATCH', requestPath: paramPath }, lookup)).path)
      await backend.move(webdavPath, destPath, uname)
    } else if (action === 'copy') {
      const destPath = buildWebdavPath(uname, (await resolveAddress(target, '[files:upstream]', { op: 'PATCH', requestPath: paramPath }, lookup)).path)
      // a copy brings as many new bytes as its source holds
      const size = await createNextcloudClient({ webdavBearer: event.locals.accessToken ?? undefined }).sizeOf(webdavPath, uname)
      settle = await assertRoomFor(size, { reserve: true })
      await backend.copy(webdavPath, destPath, uname)
      stored = true
    } else {
      throw error(400, `Unknown action: ${action}`)
    }
    return json({ success: true })
  } catch (err) {
    if (isHttpError(err)) throw err
    // The copy, move and rename never overwrite (Overwrite: F): Nextcloud answers 412 when the destination exists.
    if (upstreamStatus(err) === 412) {
      describeUpstreamFailure(err, '[files:upstream]', { op: 'PATCH', requestPath: paramPath })
      throw error(409, nameTaken())
    }
    throwBadGateway(err, '[files:upstream]', { op: 'PATCH', requestPath: paramPath })
  } finally {
    settle?.(stored)
  }
}
