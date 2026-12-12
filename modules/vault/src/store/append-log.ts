// modules/vault/src/store/append-log.ts
//
// The one writer of vault_log rows. The log is append-only (a trigger refuses UPDATE, DELETE and
// TRUNCATE for every role but the table owner); a row says who did what to which unit, entry or
// person, and when. The ONLY place a person's id may appear is the `actor` and `subject` columns:
// those are what vault_erase_subject replaces when a person is erased. A `detail` that repeats the
// actor or the subject would keep the person alive in a column erasure does not reach, so it is
// refused here, before the insert (the schema cannot see inside a jsonb value).
import { LOG_KINDS, type Db, type LogKind } from './index.js'

export interface LogRow {
  /** The person who acted: a Keycloak user id. */
  actor: string
  kind: LogKind
  unitId?: string
  /** The person acted upon (a grant, a revoke), if any. */
  subject?: string
  entryId?: string
  /** Unit ids, entry ids, versions, key ids and counts. Never a user id. */
  detail?: Record<string, unknown>
}

/** Deeper than any detail the leaf writes; a guard against a cyclic or hostile value, not a limit users meet. */
const MAX_DETAIL_DEPTH = 8

function mentions(value: unknown, people: readonly string[], depth: number): boolean {
  if (depth > MAX_DETAIL_DEPTH) return true
  if (typeof value === 'string') return people.includes(value.trim().toLowerCase())
  if (Array.isArray(value)) return value.some((v) => mentions(v, people, depth + 1))
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(([k, v]) => mentions(k, people, depth + 1) || mentions(v, people, depth + 1))
  }
  return false
}

/**
 * Appends one row. Takes the customer's pool or a transaction on it, so a route can write the row in
 * the same transaction as the read or write it records (a reveal that cannot be logged returns nothing).
 * Throws when `kind` is not a log kind or when `detail` repeats the actor or the subject, at any depth
 * and in any letter case, as a value or as a key.
 */
export async function appendLog(sql: Db, row: LogRow): Promise<void> {
  if (!(LOG_KINDS as readonly string[]).includes(row.kind)) throw new Error('appendLog: unknown log kind')
  const detail = row.detail ?? {}
  const people = [row.actor, ...(row.subject !== undefined ? [row.subject] : [])].map((p) => p.trim().toLowerCase())
  if (mentions(detail, people, 0)) throw new Error('appendLog: detail repeats the actor or the subject')
  await sql`
    INSERT INTO vault_log (actor, kind, unit_id, subject, entry_id, detail)
    VALUES (${row.actor}, ${row.kind}, ${row.unitId ?? null}, ${row.subject ?? null}, ${row.entryId ?? null}, ${sql.json(detail as never)})`
}
