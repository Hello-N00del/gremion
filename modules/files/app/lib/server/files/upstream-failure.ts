// What a caller of /api/files may learn about a failed Nextcloud call.
//
// The upstream error text is "Nextcloud <METHOD> <dav path> → <status>: <body>". The
// DAV path carries the user's Nextcloud id and the server layout, so it never goes
// into a response; the caller gets a status and a plain sentence in the language of the request, and the
// full detail goes to the server log, where an operator can find it.
import { error } from '@sveltejs/kit'
import { m } from '$lib/i18n/paraglide/messages.js'

export interface UpstreamFailure {
  status: 403 | 404 | 502
  message: string
}

function isHttpStatus(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599
}

/** The HTTP status Nextcloud answered a failed call with, or null when the failure is not an answer of Nextcloud's
 *  (a network error, a leaf that is down). Read off the error itself, never off its text where the error says it:
 *    the in-process client throws NextcloudResponseError, which carries the status it got;
 *    the files service client throws FilesServiceError, whose `status` is the LEAF's (a refused Nextcloud call is a
 *    502 there) and whose `upstreamStatus` is the one the leaf relayed in its 502 body.
 *  The classes are told by name, not by instanceof: the module that holds them is mocked wholesale in tests, and
 *  this file must not depend on it. The error text ("Nextcloud <METHOD> <path> -> <status>: ...") is the last
 *  fallback only, for an error that carries neither. */
export function upstreamStatus(err: unknown): number | null {
  if (err instanceof Error) {
    const fields = err as Error & { status?: unknown; upstreamStatus?: unknown }
    if (err.name === 'NextcloudResponseError' && isHttpStatus(fields.status)) return fields.status
    if (err.name === 'FilesServiceError' && isHttpStatus(fields.upstreamStatus)) return fields.upstreamStatus
  }
  const detail = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  const found = /→ (\d{3}):/.exec(detail)?.[1]
  return found === undefined ? null : Number(found)
}

/** What of a caught error may go into a log line next to a unit id: its kind (`error`: the name, or the type of what
 *  was thrown), the HTTP status when it is an answer of Nextcloud's, and, for an error of ours (a bug, a database
 *  that is down), its message. Never the text of an answer of Nextcloud's (it names the DAV path, and with it the
 *  person's Nextcloud id) and never a path or any content. */
export function errorLogDescriptor(err: unknown): { error: string; status?: number; message?: string } {
  const name = err instanceof Error ? err.name : typeof err
  const status = upstreamStatus(err)
  const fromNextcloud = status !== null || name === 'NextcloudResponseError' || name === 'FilesServiceError'
  return {
    error: name,
    ...(status === null ? {} : { status }),
    ...(!fromNextcloud && err instanceof Error ? { message: err.message } : {}),
  }
}

/** What a member is told when a rename or move would overwrite something: nothing is overwritten. */
export const nameTaken = (): string => m['files.nameTakenThere']()

/** Map an upstream failure to the status and message the caller may see. Logs the
 *  detail under `tag` (server side only). */
export function describeUpstreamFailure(err: unknown, tag: string, context: Record<string, unknown> = {}): UpstreamFailure {
  const detail = err instanceof Error ? err.message : typeof err === 'string' ? err : 'unknown upstream error'
  console.error(tag, { ...context, detail })
  const upstream = upstreamStatus(err)
  if (upstream === 404) return { status: 404, message: m['files.upstreamNotFound']() }
  if (upstream === 403) return { status: 403, message: m['files.upstreamForbidden']() }
  return { status: 502, message: m['files.storageUnavailable']() }
}

/** Write paths and the edit token keep their contract (any upstream failure is a 502):
 *  throw it with the fixed message instead of the upstream text. */
export function throwBadGateway(err: unknown, tag: string, context: Record<string, unknown> = {}): never {
  describeUpstreamFailure(err, tag, context)
  throw error(502, m['files.storageUnavailable']())
}

/** A failed upload or new folder. What the caller can act on keeps its status: 403 (may not write here) and 507 (no
 *  room). Every other failure is a 502, Nextcloud's 401 included: a 401 would read as the end of the caller's own
 *  sign-in. */
export function throwUploadFailure(err: unknown, tag: string, context: Record<string, unknown> = {}): never {
  const status = upstreamStatus(err)
  if (status !== 403 && status !== 507) throwBadGateway(err, tag, context)
  describeUpstreamFailure(err, tag, context)
  throw error(status, status === 403 ? m['files.upstreamForbidden']() : m['files.storageFull']())
}
