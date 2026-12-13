/**
 * Does a PROPFIND answer entry describe the collection that was asked for?
 *
 * Nextcloud writes hrefs percent-encoded by its own rules (lower-case hex, a different set of
 * kept marks than encodeURIComponent) and may store a name composed or decomposed, so the two
 * sides are compared decoded, Unicode-normalised and without a trailing slash, never as raw strings.
 *
 * An href behind a web root ("/cloud/remote.php/dav/files/<user>/...") matches; a child whose
 * own path merely repeats the parent's DAV prefix does not.
 */
export function isOwnHref(href: string, requestPath: string): boolean {
  const own = comparable(requestPath)
  const candidate = comparable(href)
  if (candidate === own) return true
  if (!candidate.endsWith(own)) return false
  const prefix = candidate.slice(0, candidate.length - own.length)
  return !prefix.includes('/remote.php/')
}

/** Decode for comparison only; a malformed escape compares as itself. */
function comparable(p: string): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(p)
  } catch {
    decoded = p
  }
  return decoded.normalize('NFC').replace(/\/+$/, '')
}
