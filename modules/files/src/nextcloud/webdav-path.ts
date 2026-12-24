// services/files/src/nextcloud/webdav-path.ts
// Server-side validation + canonicalisation for Nextcloud WebDAV paths, scoped
// to the files leaf. Mirrors gremion-ui/src/lib/server/files/webdav-path.ts —
// this is a SEPARATE process so the guard is duplicated, not imported; keep the
// two in sync. Used as defense-in-depth on paths the kernel forwards, and to
// build the chunked-upload assemble destination.

/** Checks a literal (already decoded) path and returns it without its leading `/`; a `%` in a name stays.
 *  Throws when the path, or what it spells once decoded however many times over, holds a dot segment, a
 *  backslash or a control character. */
export function sanitizeRelPath(paramPath: string): string {
  // `decoded` is what the name would spell once decoded, for the checks below only. Every valid %XX is read as
  // its byte until nothing changes; a % that starts no escape is an ordinary character.
  let decoded = paramPath
  for (let round = 0; ; round++) {
    const next = decoded.replace(/%([0-9a-f]{2})/gi, (_escape, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    if (next === decoded) break
    if (round === 8) throw new WebdavPathError('Invalid path encoding')
    decoded = next
  }
  // Mirror of the kernel copy: fetch's URL parser reads a backslash as `/` and
  // deletes tab and newline, so `..\x` or `.<LF>.` becomes a `..` segment after
  // the check below. A Nextcloud file name never holds these; refuse them.
  // oxlint-disable-next-line no-control-regex -- the pattern exists to REFUSE control characters
  if (/[\\\u0000-\u001f\u007f]/.test(decoded)) {
    throw new WebdavPathError('Invalid path characters')
  }
  if (decoded.split('/').some(isDotSegment)) {
    throw new WebdavPathError('Path traversal not allowed')
  }
  // the name itself goes on as it was written
  return paramPath.replace(/^\/+/, '')
}

/** True when fetch's URL parser would reduce this segment to `.` or `..`: it cuts the
 *  path at the first `?` or `#`, and a space around the dots is trimmed. `..?x`, `..#x`
 *  and `.. ` therefore climb out of the caller's namespace like a bare `..`. Mirror of
 *  the kernel copy; the three copies must agree. */
function isDotSegment(seg: string): boolean {
  const head = seg.split(/[?#]/, 1)[0].trim()
  return head === '.' || head === '..'
}

/** Build the `/remote.php/dav/files/<user>/<path>` WebDAV URL fragment; the path
 *  segments are percent-encoded so a `?` or `#` in a name cannot end the URL path. */
export function buildWebdavPath(ncUsername: string, paramPath: string): string {
  const clean = encodeRelPath(sanitizeRelPath(paramPath))
  return `/remote.php/dav/files/${encodeURIComponent(ncUsername)}/${clean}`
}

/** Percent-encode each segment of an already-sanitised relative path exactly
 *  once ('/' separators kept). '#', '?', spaces and non-ASCII characters then
 *  survive a URL and a header value intact (K5#2 / S4#24). */
export function encodeRelPath(sanitizedRel: string): string {
  return sanitizedRel.split('/').map(encodeURIComponent).join('/')
}

const DAV_FILES_PREFIX = '/remote.php/dav/files/'

/**
 * F1-FIX-03 / K5#3 + K5#32: validate a kernel-forwarded WebDAV path and return
 * its wire form. Every op runs its path (and a move/copy destination) through
 * this before anything reaches Nextcloud; the leaf used to validate 1 of 8 ops
 * and forward any other string by concatenation.
 *
 *   - must be a string starting with `/remote.php/dav/files/<user>/` (so it can
 *     name neither another DAV tree nor another host);
 *   - `<user>` must be non-empty, not `.`/`..`, and in its canonical
 *     encodeURIComponent form (what buildWebdavPath produces; kept as sent);
 *   - the rest is in wire form too: decoded exactly once to the literal path,
 *     checked by sanitizeRelPath and re-encoded per segment with encodeRelPath.
 *
 * Throws WebdavPathError (-> HTTP 400) on any violation.
 */
export function toUpstreamDavPath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.startsWith(DAV_FILES_PREFIX)) {
    throw new WebdavPathError('path must start with /remote.php/dav/files/<user>/')
  }
  const rest = raw.slice(DAV_FILES_PREFIX.length)
  const slash = rest.indexOf('/')
  const userSeg = slash === -1 ? rest : rest.slice(0, slash)
  const rel = slash === -1 ? '' : rest.slice(slash + 1)
  let user: string
  try {
    user = decodeURIComponent(userSeg)
  } catch {
    throw new WebdavPathError('Invalid path encoding')
  }
  if (!user || user === '.' || user === '..' || encodeURIComponent(user) !== userSeg) {
    throw new WebdavPathError('Invalid user segment')
  }
  let literal: string
  try {
    literal = decodeURIComponent(rel)
  } catch {
    throw new WebdavPathError('Invalid path encoding')
  }
  return `${DAV_FILES_PREFIX}${userSeg}/${encodeRelPath(sanitizeRelPath(literal))}`
}

/** Thrown when a path fails validation — the server maps it to HTTP 400. */
export class WebdavPathError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebdavPathError'
  }
}
