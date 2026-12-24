import { error } from '@sveltejs/kit'

/**
 * Server-side validation + canonicalisation for Nextcloud WebDAV paths.
 *
 * Centralised here so every files-API route applies the same guard against
 * path-traversal segments and the same URL-encoded user namespace prefix.
 * Previously inlined in `routes/api/files/[...path]/+server.ts` and
 * `routes/api/files/edit-token/[...path]/+server.ts`; consolidated as part
 * of G-023 so chunked uploads share the same validation.
 *
 * Names are literal: the path handed in is already decoded (SvelteKit decodes a route parameter once, a
 * query parameter is decoded by URL), and it is returned as it is. A name may hold "%", "#", "?" or "+";
 * buildWebdavPath encodes each segment exactly once, so Nextcloud reads the same name back. A caller that
 * receives a name still percent-encoded (the rename destination in a JSON body) decodes it once first.
 *
 * #257-2: the checks look deeper than the name itself. A name that would spell a `..` segment, a backslash
 * or a control character once decoded, however many times over, is refused.
 */
export function sanitizeRelPath(paramPath: string): string {
  // `decoded` is what the name would spell once decoded, for the checks below only. Every valid %XX is read as
  // its byte until nothing changes; a % that starts no escape is an ordinary character.
  let decoded = paramPath
  for (let round = 0; ; round++) {
    const next = decoded.replace(/%([0-9a-f]{2})/gi, (_escape, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    if (next === decoded) break
    if (round === 8) throw error(400, 'Invalid path encoding')
    decoded = next
  }
  // The path is spliced into a URL string and fetch's URL parser then
  // normalises it: a backslash is a path separator there, and a tab or newline
  // is DELETED, so `..\x`, `.<LF>.` and `%2e%09%2e` all become a `..` segment
  // AFTER the `..` check above and climb out of /dav/files/<caller>/ into
  // another user's folder. Control characters and backslashes are never part of
  // a Nextcloud file name (its forbidden characters include `\`), so they are
  // refused outright rather than normalised.
  // oxlint-disable-next-line no-control-regex -- the pattern exists to REFUSE control characters
  if (/[\\\u0000-\u001f\u007f]/.test(decoded)) {
    throw error(400, 'Invalid path characters')
  }
  // A segment fetch's URL parser reduces to `.` or `..` climbs out of the namespace just
  // like a bare `..`: it cuts the path at the first `?` or `#` and trims a space around the
  // dots (`..?x`, `..#x`, `.. `). The files leaf and finance leaf copies must agree.
  if (decoded.split('/').some(isDotSegment)) {
    throw error(400, 'Path traversal not allowed')
  }
  // the name itself goes on as it was written
  return paramPath.replace(/^\/+/, '')
}

function isDotSegment(seg: string): boolean {
  const head = seg.split(/[?#]/, 1)[0].trim()
  return head === '.' || head === '..'
}

/** Percent-encode each segment of an already-sanitised relative path exactly once
 *  ('/' separators kept), so a `?` or `#` in a name cannot end the URL path and the
 *  value is legal in a header. */
export function encodeRelPath(sanitizedRel: string): string {
  return sanitizedRel.split('/').map(encodeURIComponent).join('/')
}

/**
 * Builds the full `/remote.php/dav/files/<user>/<path>` WebDAV URL fragment
 * for the given Nextcloud username and a client-supplied relative path.
 *
 * The username is URL-encoded to support email-style usernames and other
 * non-alphanumeric identifiers Keycloak may emit as `preferred_username`.
 */
export function buildWebdavPath(ncUsername: string, paramPath: string): string {
  const clean = encodeRelPath(sanitizeRelPath(paramPath))
  return `/remote.php/dav/files/${encodeURIComponent(ncUsername)}/${clean}`
}

/**
 * #241: validate a stored `pdf_nextcloud_path` before it is used to build an
 * admin-credentialed WebDAV download of a published protocol PDF.
 *
 * `uploadPublishedPdf` (protocol-wopi.ts) writes this column as
 * `/protocols/published/<id>/protocol.pdf`, so the value is server-controlled —
 * but this guard is the last line of defence against a future writer, a manual
 * edit, or SQL-level tampering turning the download into an arbitrary read of
 * the storage user's whole namespace. We pin the published-protocols prefix
 * (allowlist), reject any `..` segment, and reject a raw `%` so an encoded
 * traversal (`%2e%2e`) can never be decoded into `..` downstream.
 */
export function validatePublishedPdfPath(pdfPath: string): string {
  // Backslash and control characters: fetch reads `\` as `/` and deletes tab and
  // newline, so they can build a `..` segment after the check (see sanitizeRelPath).
  // oxlint-disable-next-line no-control-regex -- the pattern exists to REFUSE control characters
  const hasUnsafeChar = /[\\\u0000-\u001f\u007f]/.test(pdfPath)
  const ok =
    pdfPath.startsWith('/protocols/published/') &&
    !pdfPath.includes('%') &&
    !hasUnsafeChar &&
    !pdfPath.split('/').some(isDotSegment)
  if (!ok) throw error(400, 'Invalid published PDF path')
  return pdfPath
}
