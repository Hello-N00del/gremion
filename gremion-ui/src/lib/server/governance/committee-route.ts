// What the committee write routes share (user management, U10b): the answer for a failed roster write, the warnings a write that was done carries,
// the one place a route learns the roster source, and the audit entry of an act.
//
// A failed roster write answers through `writeFailure` (the kernel's refusal, the fence's, the port's): the status and the stable code, the
// step-up as `{ error: STEP_UP_REQUIRED, requiredLoa: 2 }` with 401, and `outcomeUnknown: true` when the write may have been done. Never repeat a
// create on a 503 `kernel_unavailable` by yourself: it can also mean the connection broke while the kernel was committing.
import { json } from '@sveltejs/kit'
import { writeAuditEntry, type AuditEntry } from '$lib/server/audit-db'
import { getRollout, type RosterSource } from '$lib/server/rollout'
import { rosterWriteErrorResponse, takeRosterWarnings } from '../roster/write-fence'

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

/** The roster source as the route learns it (cached up to 5 s; the write itself reads it fresh inside the lock). A source that cannot be read counts as `app`: the old behaviour. */
export async function rosterSource(): Promise<RosterSource> {
  try {
    return await getRollout('roster.source')
  } catch {
    return 'app'
  }
}

/**
 * Records an act. In `app` mode a failing audit write is thrown, as it always was. In `kernel` mode the roster write is already done (and
 * cannot be taken back): a failure is logged by code and never turns the answer into an error.
 */
export async function recordAudit(source: RosterSource, entry: AuditEntry): Promise<void> {
  try {
    await writeAuditEntry(entry)
  } catch (err) {
    if (source === 'app') throw err
    console.error(`[committee-route] the audit entry ${entry.field} could not be written (code audit_failed); the write stands`)
  }
}
