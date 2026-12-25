// What the committee write routes share (user management, U10b): the answer for a failed roster write, the warnings a write that was done carries,
// the one place a route learns the roster source, and the audit entry of an act.
//
// A failed roster write answers through `writeFailure` (the kernel's refusal, the fence's, the port's): the status and the stable code, the
// step-up as `{ error: STEP_UP_REQUIRED, requiredLoa: 2 }` with 401, and `outcomeUnknown: true` when the write may have been done. Never repeat a
// create on a 503 `kernel_unavailable` by yourself: it can also mean the connection broke while the kernel was committing.
//
// THE AUDIT ENTRY is written after the act. `recordAudit` is for an act that already had an entry before the roster could live in the kernel
// model: in `app` mode its failure is thrown, as it was. `recordNewAudit` is for an act that had none: the act is done, so a failure of the entry is
// never answered with an error; it is logged by code and the answer carries the warning `audit_failed`.
import { json } from '@sveltejs/kit'
import { writeAuditEntry, type AuditEntry } from '$lib/server/audit-db'
import { getRollout, type RosterSource } from '$lib/server/rollout'
import { errorToken } from '../roster/error-token'
import { reportRosterWarning, rosterWriteErrorResponse, takeRosterWarnings } from '../roster/write-fence'

/** A Response for a failed roster write the port knows, or null for any other error (a 500 stays a 500). */
export const writeFailure = (err: unknown): Response | null => rosterWriteErrorResponse(err)

export const forbidden = (message = 'Forbidden'): Response => json({ success: false, error: message }, { status: 403 })

/** A refusal of the route itself: a stable code the page can map to a text. */
export const refuse = (code: string, status: number, extra: Record<string, unknown> = {}): Response => json({ success: false, code, error: code, ...extra }, { status })

/** The body of a 2xx or 207 answer of a write, with what the request collected as `warnings` when it is not empty. */
export function withWarnings<T extends Record<string, unknown>>(body: T): T & { warnings?: ReturnType<typeof takeRosterWarnings> } {
  const warnings = takeRosterWarnings()
  return warnings.length > 0 ? { ...body, warnings } : body
}

/**
 * The roster source as the route learns it (cached up to 5 s; the write itself reads it fresh inside the lock), or null when the flag cannot be
 * read. An unreadable flag is never taken for `app`: a write that has not happened yet answers `sourceUnreadable()`.
 */
export async function rosterSource(): Promise<RosterSource | null> {
  try {
    return await getRollout('roster.source')
  } catch (err) {
    console.error(`[committee-route] the roster source could not be read (code roster_source_unreadable, ${errorToken(err)})`)
    return null
  }
}

/** For what a page only shows or hides: is the kernel the roster? A source that cannot be read (logged above) counts as `app`. */
export const rosterIsKernel = async (): Promise<boolean> => (await rosterSource()) === 'kernel'

/** The answer of a write route that cannot learn the roster source: nothing was written, the call may be repeated. */
export const sourceUnreadable = (): Response => refuse('roster_source_unreadable', 503, { retryable: true })

function auditFailed(entry: AuditEntry, err: unknown): void {
  console.error(`[committee-route] the audit entry ${entry.field} could not be written (code audit_failed, ${errorToken(err)}); the write stands`)
  reportRosterWarning({ code: 'audit_failed', detail: entry.field })
}

/**
 * Records an act that had an audit entry before. In `app` mode a failing audit write is thrown, as it always was. Otherwise (the roster write is
 * done and cannot be taken back, or the source could not be read after it) a failure is only logged and warned about.
 */
export async function recordAudit(source: RosterSource | null, entry: AuditEntry): Promise<void> {
  try {
    await writeAuditEntry(entry)
  } catch (err) {
    if (source === 'app') throw err
    auditFailed(entry, err)
  }
}

/** Records an act that had no audit entry before: never an error for an act that was done. */
export async function recordNewAudit(entry: AuditEntry): Promise<void> {
  try {
    await writeAuditEntry(entry)
  } catch (err) {
    auditFailed(entry, err)
  }
}
