// services/finance/src/nextcloud/webdav-path.ts
// #383 Lane E, (d) — Nextcloud WebDAV path building + traversal guard for the
// receipt-storage backend. Ported verbatim from the native oracle
// gremion-ui/.../files/webdav-path.ts (G-023 / #257-2), with the SvelteKit `error()`
// replaced by a typed WebdavPathError the leaf's HTTP layer maps to 400.
//
// Names are literal, as in the kernel copy: the checks look at what a name would spell
// once decoded, however many times over, and the name itself goes on unchanged.

/** Thrown on an unsafe/invalid WebDAV path; the route layer maps it to HTTP 400. */
export class WebdavPathError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebdavPathError'
  }
}

/**
 * Check a literal (already decoded) client-supplied relative path: no dot segment, backslash or control
 * character, neither as written nor once decoded. Returns the path unchanged but for its leading slashes.
 */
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

/** Percent-encode each segment of an already-sanitised relative path exactly once
 *  ('/' separators kept), so a `?` or `#` in a name cannot end the URL path. */
function encodeRelPath(sanitizedRel: string): string {
  return sanitizedRel.split('/').map(encodeURIComponent).join('/')
}

/**
 * Build the `/remote.php/dav/files/<user>/<path>` WebDAV URL fragment for a
 * Nextcloud username and a client-supplied relative path. The username is
 * URL-encoded to support email-style `preferred_username` values.
 */
export function buildWebdavPath(ncUsername: string, paramPath: string): string {
  const clean = encodeRelPath(sanitizeRelPath(paramPath))
  return `/remote.php/dav/files/${encodeURIComponent(ncUsername)}/${clean}`
}
