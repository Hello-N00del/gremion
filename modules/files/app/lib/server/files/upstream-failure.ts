// What a caller of /api/files may learn about a failed Nextcloud call.
//
// The upstream error text is "Nextcloud <METHOD> <dav path> → <status>: <body>". The
// DAV path carries the user's Nextcloud id and the server layout, so it never goes
// into a response; the caller gets a status and a plain German sentence, and the
// full detail goes to the server log, where an operator can find it.
import { error } from '@sveltejs/kit'

export interface UpstreamFailure {
  status: 403 | 404 | 502
  message: string
}

/** The HTTP status Nextcloud answered a failed call with, or null when the failure is not an answer of Nextcloud's
 *  (a network error, a leaf that is down). Read off the error text the clients write ("Nextcloud <METHOD> <path> → <status>: …"). */
export function upstreamStatus(err: unknown): number | null {
  const detail = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  const found = /→ (\d{3}):/.exec(detail)?.[1]
  return found === undefined ? null : Number(found)
}

/** What a member is told when a rename or move would overwrite something: nothing is overwritten. */
export const NAME_TAKEN = 'Dort gibt es schon einen Ordner oder eine Datei mit diesem Namen.'

/** Map an upstream failure to the status and message the caller may see. Logs the
 *  detail under `tag` (server side only). */
export function describeUpstreamFailure(err: unknown, tag: string, context: Record<string, unknown> = {}): UpstreamFailure {
  const detail = err instanceof Error ? err.message : typeof err === 'string' ? err : 'unknown upstream error'
  console.error(tag, { ...context, detail })
  const upstream = upstreamStatus(err)
  if (upstream === 404) return { status: 404, message: 'Nicht gefunden.' }
  if (upstream === 403) return { status: 403, message: 'Kein Zugriff auf diesen Ordner oder diese Datei.' }
  return { status: 502, message: 'Der Dokumentenspeicher ist gerade nicht erreichbar.' }
}

/** Write paths and the edit token keep their contract (any upstream failure is a 502):
 *  throw it with the fixed German message instead of the upstream text. */
export function throwBadGateway(err: unknown, tag: string, context: Record<string, unknown> = {}): never {
  describeUpstreamFailure(err, tag, context)
  throw error(502, 'Der Dokumentenspeicher ist gerade nicht erreichbar.')
}
