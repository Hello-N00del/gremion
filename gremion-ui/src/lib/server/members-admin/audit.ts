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
import { getDb } from '$lib/server/db'
import { readAdministrationBodyId } from '$lib/rights/load'
import { NIL_UUID } from '$lib/server/roster/cutover'
import { kernelRead } from '$lib/server/roster/kernel-read'

const TOKEN = /^[A-Za-z0-9_.-]{1,80}$/

/** The value of the latest entry about the revoke of this grant: a single revoke, a revoke-all that closed it, or one that made up its logout. */
async function readLastRevocation(grantId: string): Promise<string | null> {
  const rows = await getDb()<{ new_value: string }[]>`
    SELECT new_value FROM audit_log
     WHERE field = 'admin.revoke' AND new_value LIKE ${`%:${grantId}:%`}
     ORDER BY id DESC LIMIT 1`
  return rows[0]?.new_value ?? null
}

/** Time limits for each statement of one transaction, as PostgreSQL interval texts (lock_timeout, statement_timeout). */
export interface StatementLimits {
  lock: string
  statement: string
}

/** Overridable in tests: how an entry is stored, and how the administration body and the latest revocation of a grant are read. */
export const auditSeam: {
  write: typeof writeAuditEntry
  readAdministrationBody: (limits?: StatementLimits) => Promise<string | null>
  readLastRevocation: typeof readLastRevocation
} = {
  write: writeAuditEntry,
  readAdministrationBody: (limits?: StatementLimits) =>
    kernelRead(async (tx) => {
      // For this transaction only, like the customer id kernelRead set just before.
      if (limits) await tx`SELECT set_config('lock_timeout', ${limits.lock}, true), set_config('statement_timeout', ${limits.statement}, true)`
      return readAdministrationBodyId(tx)
    }),
  readLastRevocation,
}

/**
 * The result code of the latest revoke entry of this grant, or null when there is none or the log cannot be read. A caller that sees anything but `ok`
 * takes a logout of that revocation to be still owed. Entries about other grants of the person say nothing about this one.
 */
export async function lastRevocationResult(grantId: string): Promise<string | null> {
  try {
    const value = await auditSeam.readLastRevocation(grantId)
    return value === null ? null : value.slice(value.lastIndexOf(':') + 1)
  } catch {
    console.error('[members-admin] the latest revocation could not be read (code audit_unreadable)')
    return null
  }
}

const safePart = (p: string): string => (TOKEN.test(p) ? p : 'x')

/** The scope of an act on the customer level could not be read. The routes answer 503 (flow.ts `answering`). */
export class ScopeUnreadableError extends Error {
  override name = 'ScopeUnreadableError'
}

/**
 * The scope of an act on the customer level: the administration body; the nil uuid when the model has none. A read that fails THROWS: an entry filed
 * under another id is one no reader finds. Every write resolves its scope before the kernel is asked, so nothing is written then.
 */
export async function customerScopeId(limits?: StatementLimits): Promise<string> {
  try {
    return (await auditSeam.readAdministrationBody(limits)) ?? NIL_UUID
  } catch {
    console.error('[members-admin] the administration body could not be read (code scope_unreadable)')
    throw new ScopeUnreadableError('the administration body could not be read')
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
