// The kernel-model (`idt.*`) side of the erasure (user management, U13): finding the subject's person, the one
// refusal (the last council admin), and the blanking. All of it runs on the CALLER's transaction: the erasure step
// is one transaction, so a refusal or a failure leaves nothing half done. A database without the kernel model is
// not an error: there is nothing of the subject in it.
import type { Sql } from '@gremion/db'
import { writeAuditEntry } from '$lib/server/audit-db'
import type { PgTransaction } from '$lib/server/db/tx'
import { actorSubject } from '$lib/server/roster/write-fence'
import { assertNoCutoverRunning } from '$lib/server/roster/cutover-lock'
import { ADMINISTRATION_BODY_KIND, UNKNOWN_MEMBER } from '$lib/server/roster/mapping'
import { getRolloutFresh } from '$lib/server/rollout'
import { systemWriter } from '$lib/server/roster/system-writer'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NIL_UUID = '00000000-0000-0000-0000-000000000000'

/** The customer keeps at least one council admin: the person who is the only one cannot be erased. */
class LastCouncilAdminError extends Error {
  override name = 'LastCouncilAdminError'
  readonly code = 'last_council_admin'
  constructor() {
    super('last_council_admin: the only council admin of the customer cannot be erased; give another person the role first')
  }
}

/** True when the table exists. Read from the catalogue, which needs no privilege on the schema. */
export async function tableExists(tx: PgTransaction, schema: string, table: string): Promise<boolean> {
  const rows = await tx`
    SELECT 1 AS found FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = ${schema} AND c.relname = ${table}`
  return rows.length > 0
}

/**
 * True when the model is there and the app role cannot yet read and write what an erasure touches in it (the access
 * is granted by the tenant reconcile, after the model's own migrations). Asked of the catalogue by oid, which needs
 * no grant: a statement on the model itself would fail and take the whole transaction with it.
 */
export async function kernelModelClosed(tx: PgTransaction): Promise<boolean> {
  const rows = await tx`
    SELECT 1 AS closed FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'idt' AND c.relname IN ('person', 'membership', 'tenure', 'authz_grant', 'body')
       AND NOT (pg_catalog.has_schema_privilege(n.oid, 'USAGE') AND pg_catalog.has_table_privilege(c.oid, 'SELECT')
                AND (c.relname = 'body' OR pg_catalog.has_table_privilege(c.oid, 'UPDATE')))
     LIMIT 1`
  return rows.length > 0
}

/**
 * The subject's person in the kernel model, or null (no model, or no row: an erased person has no subject any more).
 * With the roster in the app tables a model that is not open to the app role yet also answers null and is not
 * touched. With the roster in the kernel model it is read, and fails: nothing may be erased past it.
 * Names the customer for the rest of the transaction first: every idt table is FORCE ROW LEVEL SECURITY on it.
 */
export async function kernelPersonOf(tx: PgTransaction, customerId: string, subjectId: string): Promise<string | null> {
  if (!(await tableExists(tx, 'idt', 'person'))) return null
  if ((await kernelModelClosed(tx)) && (await getRolloutFresh('roster.source', tx)) !== 'kernel') return null
  await tx`SELECT set_config('gremion.customer_id', ${customerId}, true)`
  const rows = await tx<{ person_id: string }[]>`SELECT person_id FROM idt.person WHERE idp_subject = ${subjectId}`
  return rows[0]?.person_id ?? null
}

/** The condition of the database guard on the person row, asked before anything is touched. */
async function assertNotLastCouncilAdmin(tx: PgTransaction, personId: string): Promise<void> {
  const [row] = await tx<{ last: boolean }[]>`
    SELECT EXISTS (
             SELECT 1 FROM idt.authz_grant g JOIN idt.body b ON b.body_id = g.body_id AND b.kind_key = ${ADMINISTRATION_BODY_KIND}
              WHERE g.subject_person_id = ${personId} AND g.grant_kind = 'role' AND g.role_key = 'council_admin' AND g.resource_id IS NULL
                AND g.state IN ('scheduled', 'active') AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())
           ) AND NOT idt.other_live_council_admin(NULL, ${personId}) AS last`
  if (row?.last) throw new LastCouncilAdminError()
}

/**
 * Asked before an erasure request does anything (no ledger entry, no report, no module step). With the roster in the
 * kernel model the only council admin is refused. With the roster in the app tables, a running cutover refuses the
 * request like every other roster write (retry when it has finished).
 */
export async function refuseErasure(db: Sql, customerId: string, subjectId: string): Promise<void> {
  await db.begin(async (raw) => {
    const tx = raw as unknown as PgTransaction
    if ((await getRolloutFresh('roster.source', tx)) !== 'kernel') return assertNoCutoverRunning(tx)
    const personId = await kernelPersonOf(tx, customerId, subjectId)
    if (personId !== null) await assertNotLastCouncilAdmin(tx, personId)
  })
}

/**
 * Keeps the elected memberships of the person as records without a subject (RC-IDT-TENURE), as the legacy tables do.
 * Returns the legacy ids of EVERY unit the person has a membership in, whatever its state: the external groups of
 * each are to be left, and the legacy copy of a record already taken from here is not taken a second time.
 */
export async function keepKernelRecords(tx: PgTransaction, personId: string): Promise<{ unitIds: string[]; records: number }> {
  const units = await tx<{ unit_id: string }[]>`
    SELECT DISTINCT u.app_unit_id AS unit_id FROM idt.membership m JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
     WHERE m.person_id = ${personId} AND u.app_unit_id IS NOT NULL`
  // a row a later cutover run withdrew (backfill_orphan) never was a membership of the legacy roster: no record of it
  const records = (
    await tx`
      INSERT INTO governance_membership_record (source, org_unit_id, caucus_id, membership_type, voting, term_start, term_end, joined_at)
      SELECT 'org_unit_members', o.id, NULL, 'elected', m.voting, m.valid_from, m.valid_until, m.created_at
        FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
        JOIN org_units o ON o.id = u.app_unit_id
       WHERE m.person_id = ${personId} AND m.participation_kind = 'elected_member' AND NOT ('backfill_orphan' = ANY (m.warning_codes))`
  ).count
  return { unitIds: units.map((u) => u.unit_id), records }
}

/**
 * A row the system writes names no author (`updated_by_kind = 'system'` goes with `updated_by IS NULL`, a CHECK on
 * every idt table). The rows of the person a signed-in person wrote last are handed to the system before the writer
 * ends and blanks them. No column a derived grant or a guard reacts to changes here.
 */
async function handToSystem(tx: PgTransaction, personId: string): Promise<void> {
  await tx`UPDATE idt.membership SET updated_by_kind = 'system', updated_by = NULL WHERE person_id = ${personId} AND updated_by IS NOT NULL`
  await tx`UPDATE idt.tenure SET updated_by_kind = 'system', updated_by = NULL WHERE person_id = ${personId} AND updated_by IS NOT NULL`
  await tx`UPDATE idt.person SET updated_by_kind = 'system', updated_by = NULL WHERE person_id = ${personId} AND updated_by IS NOT NULL`
}

/**
 * Ends every membership and tenure, revokes every grant and blanks the person. Audited (ids only) when a signed-in
 * person asked: a job or a worker has no actor to name.
 */
export async function eraseKernelPerson(tx: PgTransaction, personId: string): Promise<void> {
  await handToSystem(tx, personId)
  await systemWriter(tx).erasePerson(personId)
  const actor = actorSubject()
  if (actor === null || !UUID.test(actor)) return
  const [body] = await tx<{ body_id: string }[]>`
    SELECT body_id FROM idt.body WHERE kind_key = ${ADMINISTRATION_BODY_KIND} AND state = 'active' ORDER BY created_at, body_id LIMIT 1`
  await writeAuditEntry({ userId: actor, field: 'person.erase', oldValue: null, newValue: `${body?.body_id ?? NIL_UUID}:${personId}:erasure` }, tx)
}

/**
 * The roster is still in the app tables and the kernel model holds only a copy of it. The copy is blanked like any
 * other person. Where the database refuses that because the person is the one council admin OF THE COPY, the erasure
 * of the legacy roster goes on: the copy loses name and address and keeps its account row. Answers false then.
 */
export async function eraseKernelCopy(tx: PgTransaction, personId: string): Promise<boolean> {
  try {
    await tx.savepoint(async (sp) => eraseKernelPerson(sp as unknown as PgTransaction, personId))
    return true
  } catch (err) {
    if (!/^last_council_admin\b/.test((err as { message?: string }).message ?? '')) throw err
  }
  await tx`
    UPDATE idt.person SET display_name = ${UNKNOWN_MEMBER}, email = ${`erased+${personId.replaceAll('-', '')}@invalid.example`}, updated_by_kind = 'system', updated_by = NULL
     WHERE person_id = ${personId}`
  return false
}
