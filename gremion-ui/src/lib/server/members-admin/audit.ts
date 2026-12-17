// The audit entries of the rights routes (user management, U17; design 7.8).
//
// `newValue` = `<scopeId>:<ids and keys...>:<result code>`: the scope is the committee uuid (app id), or the uuid of the customer's administration
// body for an act on the customer level; the rest are ids, right keys and codes. NEVER an address, never free text: every part is checked to be
// an id-or-key shaped token before it goes in, so a caller's string cannot carry a name through the log.
//
// One entry per act; a refusal is `<field>.refused` with the code last (written once per request, only for a caller who was signed in and whose
// request was well formed). A write that failed with an unknown outcome is written under the plain field with the result `outcome_unknown`: the
// trail shows the attempt, because the act may stand.
//
// If the entry cannot be written after the kernel wrote, the code and the ids go to the log and the route answers success with a warning:
// the act is not undone and not reported as failed.
import { writeAuditEntry } from '$lib/server/audit-db'
import { readAdministrationBodyId } from '$lib/rights/load'
import { NIL_UUID } from '$lib/server/roster/cutover'
import { kernelRead } from '$lib/server/roster/kernel-read'

const TOKEN = /^[A-Za-z0-9_.-]{1,80}$/

/** Overridable in tests: how an entry is stored. */
export const auditSeam: { write: typeof writeAuditEntry } = { write: writeAuditEntry }

const safePart = (p: string): string => (TOKEN.test(p) ? p : 'x')

/** The scope of an act on the customer level: the administration body; the nil uuid when the model has none (or cannot be read). */
export async function customerScopeId(): Promise<string> {
  try {
    return (await kernelRead((tx) => readAdministrationBodyId(tx))) ?? NIL_UUID
  } catch {
    return NIL_UUID
  }
}

export interface AuditAct {
  /** the Keycloak subject of the signed-in person */
  actor: string
  field: string
  scopeId: string
  parts: readonly string[]
  result: string
}

export const auditValue = (a: Pick<AuditAct, 'scopeId' | 'parts' | 'result'>): string => [a.scopeId, ...a.parts.map(safePart), safePart(a.result)].join(':')

/** Writes one entry. false = it could not be written (logged by code and ids; the caller adds a warning, or ignores it for a refusal). */
export async function audit(a: AuditAct): Promise<boolean> {
  const newValue = auditValue(a)
  try {
    await auditSeam.write({ userId: a.actor, field: a.field, oldValue: null, newValue })
    return true
  } catch {
    console.error(`[members-admin] the audit entry ${a.field} could not be written (code audit_failed): ${newValue}`)
    return false
  }
}
