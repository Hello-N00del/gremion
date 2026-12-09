import { getDb } from './db'
import { getRunner, type PgTransaction } from '$lib/server/db/tx'

export interface AuditEntry {
  userId: string
  field: string
  oldValue: string | null
  newValue: string
}

export interface AuditRecord extends AuditEntry {
  id: number
  createdAt: Date
}

/**
 * Append one row to the hash-chained audit_log (INV-1). The row's prev_hash /
 * row_hash are set by the BEFORE INSERT trigger (migration 043), so callers
 * only supply the payload.
 *
 * Pass `tx` to run the INSERT on the caller's transaction. This is REQUIRED
 * when the audited act is itself persisted in a transaction (e.g. #320
 * resolution adoption at publish): the audit row and the act must commit or
 * roll back together, or a rolled-back act would leave an orphan audit entry
 * (and vice-versa). Omitting `tx` uses the tenant pool (auto-commit) —
 * correct for standalone audited acts.
 */
export async function writeAuditEntry(entry: AuditEntry, tx?: PgTransaction): Promise<void> {
  const sql = getRunner(tx, getDb)
  await sql`
    INSERT INTO audit_log (user_id, field, old_value, new_value)
    VALUES (${entry.userId}, ${entry.field}, ${entry.oldValue ?? null}, ${entry.newValue})
  `
}

/**
 * Append the entry unless this audit trail already holds one with the same `field` and `newValue`, and return the id
 * and chain hash of that row (the new one, or the one that was there). Safe to call again after a crash and from
 * several callers at once: the callers of one `lockKey` run one after the other, and the second finds the first's row.
 *
 * Lock order matters: the `lockKey` advisory lock is taken FIRST; the row insert then takes the chain's own
 * lock (the migration-0043 trigger). A caller that held the chain lock and then asked for a key lock could deadlock
 * with this one. `lockKey` names the act (the handover finish passes the event id), so two acts do not wait for
 * each other beyond the chain lock every append takes anyway.
 */
export async function appendAuditOnce(entry: AuditEntry, lockKey: string): Promise<{ id: number; rowHash: string }> {
  return getDb().begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`
    const find = () =>
      tx<{ id: string; row_hash: string }[]>`
        SELECT id, row_hash FROM audit_log WHERE field = ${entry.field} AND new_value = ${entry.newValue} ORDER BY id LIMIT 1`
    let rows = await find()
    if (rows.length === 0) {
      await writeAuditEntry(entry, tx)
      rows = await find()
    }
    const row = rows[0]
    if (!row) throw new Error('appendAuditOnce: the audit row that was just written cannot be read back')
    return { id: Number(row.id), rowHash: row.row_hash }
  })
}

/**
 * Governance Core INV-1: verify the audit_log hash chain is intact.
 * Delegates to the in-DB verifier (migrations 0043, 0059) so hashing is
 * identical to the writer trigger; the walk starts at the retention purge's
 * anchor. Returns the id of the first broken row, or ok when intact.
 */
export async function verifyAuditChain(): Promise<{ ok: true } | { ok: false; brokenAtId: number }> {
  const sql = getDb()
  const rows = await sql<{ broken: string | null }[]>`SELECT audit_log_verify_chain() AS broken`
  const broken = rows[0]?.broken
  return broken == null ? { ok: true } : { ok: false, brokenAtId: Number(broken) }
}

/**
 * True when this customer's audit trail holds an entry with exactly this field and new value. Used as
 * proof that an act happened HERE (the audit log is per customer, unlike state kept on a homeserver
 * that several customers can share). Read-only; the log is append-only.
 */
export async function auditEntryExists(field: string, newValue: string): Promise<boolean> {
  const sql = getDb()
  const rows = await sql<{ one: number }[]>`
    SELECT 1 AS one FROM audit_log WHERE field = ${field} AND new_value = ${newValue} LIMIT 1
  `
  return rows.length > 0
}

export async function readAuditLog(field?: string, limit = 50): Promise<AuditRecord[]> {
  const sql = getDb()
  const rows = field
    ? await sql<AuditRecord[]>`
        SELECT id, created_at AS "createdAt", user_id AS "userId", field, old_value AS "oldValue", new_value AS "newValue"
        FROM audit_log WHERE field = ${field}
        ORDER BY created_at DESC LIMIT ${limit}
      `
    : await sql<AuditRecord[]>`
        SELECT id, created_at AS "createdAt", user_id AS "userId", field, old_value AS "oldValue", new_value AS "newValue"
        FROM audit_log
        ORDER BY created_at DESC LIMIT ${limit}
      `
  return rows
}
