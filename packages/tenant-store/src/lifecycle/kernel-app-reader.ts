// packages/tenant-store/src/lifecycle/kernel-app-reader.ts
//
// User management (U3): the app role's EXPLICIT access to the customer's kernel model (schema idt in
// the customer's kernel database). gremion-ui READS idt directly (roster/kernel-read.ts) and, for the
// jobs that have no signed-in person (cutover backfill, erasure, member import, seed, provisioning,
// the removal worker), WRITES it as one system writer. Every idt table is FORCE ROW LEVEL SECURITY on
// the customer id, which this role binds to by the transaction setting kernelRead / the writer sets.
//
// WHY EXPLICIT: the app role k_<hex>_app is also a member of the owner role (kernel.ts, "named deviation
// until TASK-192") and so inherits the owner's privileges on idt. gremion-ui's roster access does not
// depend on that: the grants it needs are made and ASSERTED on their own, so removing the membership
// leaves gremion-ui's roster reads and writes as they are. The kernel API connects as the same role and
// needs its own grants before the membership is removed; this contract does not give it any:
//
//   SELECT            body, org_unit, org_unit_kind, seat, person, membership, tenure, role,
//                     capability, authz_grant, roster_change, database_binding
//   INSERT, UPDATE    person, body, org_unit, seat, membership, tenure, role, roster_change,
//                     authz_grant   (the system writer: backfilled admin grants with source `migration`
//                     and erasure revokes; derived grants are written by SECURITY DEFINER triggers)
//   DELETE, TRUNCATE  nowhere. Nothing to PUBLIC. USAGE on schema idt. No column-level grant to the app
//                     role or to PUBLIC (the scan reads the column ACLs as well; REVOKE ALL ON TABLE
//                     clears them).
//
// WHAT IS ASSERTED: the role's DIRECT grants (the relacl of each table), not has_table_privilege, which
// answers true for everything while the role inherits the owner. As in audit-append-only.ts the contract
// guards against a bug in the app and is not isolation from the owner role. The tables this contract
// does not name (outbox, inbox, job, preference, ... the kernel API's own) are left exactly as they are.
//
// WRITE CONTRACT: INSERT and UPDATE are granted on person, body, org_unit, seat, membership, tenure, role,
// roster_change and authz_grant, and only the system writer uses them. The database triggers (statute-
// bound, owner-scope, last-admin, derived grants) apply to every writer. Every other idt table stays
// SELECT-only for this role.
//
// AS WHOM and HOW: like audit-append-only.ts: the kernel server's admin (a superuser) on the customer's
// kernel database, every statement in a transaction whose first statement pins search_path to
// pg_catalog (asAdminIn), every identifier spliced by the SERVER (format('%I'), execFormatted), every
// catalogue object qualified. WHEN: reconcile (apply re-asserts, verify reports) and provisioning. The
// grants take hold only on tables that exist: at provisioning the kernel-api chain has usually not run yet
// (it runs after that step), so the tables are absent and nothing is granted; the grants appear with the
// first `reconcile --apply` after the chain created them. A table the kernel-api chain has not created
// yet (roster_change is created by kernel-api migration 0006) is `absent` until then and granted by the
// next ensure.
//
// ONE ROW READ: whether an absent table is a problem depends on `roster.source`, a row in a table of the
// customer's own. The superuser never reads it (purge.ts: it runs role DDL, GRANTs and catalogue reads):
// it is read through the customer's OWN app login, whose password the caller hands in, in a read-only
// transaction. No server role is created or changed for it, so a verify pass changes nothing and two
// passes side by side share nothing that either one changes.
import type { Sql } from '@gremion/db'
import { assertNotSuperuserCapable, ExportReaderError } from '../export/reader.js'
import { execFormatted, sqlState } from './ddl.js'
import { asAdminIn, kernelDbName, kernelRoles } from './kernel.js'
import type { PurgeServer } from './purge.js'
import type { ModuleServer } from './types.js'

/** A server that may also log in as another role (PurgeServer does). */
type ReaderServer = ModuleServer & Partial<Pick<PurgeServer, 'login'>>

/** idt tables the app role may SELECT. */
export const KERNEL_APP_SELECT: readonly string[] = [
  'body',
  'org_unit',
  'org_unit_kind',
  'seat',
  'person',
  'membership',
  'tenure',
  'role',
  'capability',
  'authz_grant',
  'roster_change',
  'database_binding',
]

/** idt tables the app role may also INSERT into and UPDATE (the system writer). A subset of KERNEL_APP_SELECT. */
export const KERNEL_APP_INSERT_UPDATE: readonly string[] = ['person', 'body', 'org_unit', 'seat', 'membership', 'tenure', 'role', 'roster_change', 'authz_grant']

const PLAIN = /^[a-z_][a-z0-9_]*$/
const SCHEMA = 'idt'
const ABSENT = 'table is absent (the kernel-api chain has not created it, so the app cannot be given access)'
const isAbsent = (problem: string): boolean => problem.endsWith(ABSENT)

function assertPlain(what: string, value: string): void {
  if (!PLAIN.test(value) || value.length > 63) throw new RangeError(`${what} ${JSON.stringify(value)} is not a plain identifier`)
}

function wantedPrivileges(table: string): readonly string[] {
  return KERNEL_APP_INSERT_UPDATE.includes(table) ? ['INSERT', 'SELECT', 'UPDATE'] : ['SELECT']
}

async function assertDatabase(tx: Sql, kernelDb: string): Promise<void> {
  const [who] = await tx<{ db: string }[]>`SELECT pg_catalog.current_database() AS db`
  if (who?.db !== kernelDb) throw new Error(`the admin pool is connected to ${JSON.stringify(who?.db)}, not ${kernelDb}`)
}

async function assertRole(tx: Sql, appRole: string): Promise<void> {
  const [r] = await tx<{ ok: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ${appRole}::pg_catalog.name) AS ok`
  if (!r?.ok) throw new Error(`the app role ${appRole} does not exist`)
}

interface AclRow {
  t: string
  app: string[]
  pub: string[]
  /** column-level grants of the app role, as `PRIVILEGE(column)` */
  appCols: string[]
  /** column-level grants of PUBLIC, as `PRIVILEGE(column)` */
  pubCols: string[]
}

/**
 * The direct grants of `appRole` and of PUBLIC on each contract table that exists (table ACL and column
 * ACLs), and the tables that do not. The contract grants on whole tables only, so any column grant to
 * either is read back as a problem.
 */
async function readAcl(tx: Sql, appRole: string): Promise<{ present: AclRow[]; absent: string[]; schemaUsage: boolean | null }> {
  const rows = await tx<AclRow[]>`
    SELECT c.relname::pg_catalog.text AS t,
           coalesce((SELECT pg_catalog.array_agg(DISTINCT a.privilege_type ORDER BY a.privilege_type)
                       FROM pg_catalog.aclexplode(c.relacl) a
                      WHERE a.grantee = (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = ${appRole}::pg_catalog.name)), '{}'::pg_catalog.text[]) AS app,
           coalesce((SELECT pg_catalog.array_agg(DISTINCT a.privilege_type ORDER BY a.privilege_type)
                       FROM pg_catalog.aclexplode(c.relacl) a WHERE a.grantee = 0), '{}'::pg_catalog.text[]) AS pub,
           coalesce((SELECT pg_catalog.array_agg(DISTINCT a.privilege_type || '(' || at.attname::pg_catalog.text || ')' ORDER BY a.privilege_type || '(' || at.attname::pg_catalog.text || ')')
                       FROM pg_catalog.pg_attribute at CROSS JOIN LATERAL pg_catalog.aclexplode(at.attacl) a
                      WHERE at.attrelid = c.oid AND at.attnum > 0 AND NOT at.attisdropped
                        AND a.grantee = (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = ${appRole}::pg_catalog.name)), '{}'::pg_catalog.text[]) AS "appCols",
           coalesce((SELECT pg_catalog.array_agg(DISTINCT a.privilege_type || '(' || at.attname::pg_catalog.text || ')' ORDER BY a.privilege_type || '(' || at.attname::pg_catalog.text || ')')
                       FROM pg_catalog.pg_attribute at CROSS JOIN LATERAL pg_catalog.aclexplode(at.attacl) a
                      WHERE at.attrelid = c.oid AND at.attnum > 0 AND NOT at.attisdropped AND a.grantee = 0), '{}'::pg_catalog.text[]) AS "pubCols"
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = ${SCHEMA}::pg_catalog.name AND c.relkind IN ('r', 'p') AND c.relname::pg_catalog.text = ANY (${[...KERNEL_APP_SELECT]}::pg_catalog.text[])
     ORDER BY 1`
  const have = new Set(rows.map((r) => r.t))
  const absent = KERNEL_APP_SELECT.filter((t) => !have.has(t))
  const [schema] = await tx<{ usage: boolean | null }[]>`
    SELECT (SELECT bool_or(a.privilege_type = 'USAGE')
              FROM pg_catalog.aclexplode(n.nspacl) a
             WHERE a.grantee = (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = ${appRole}::pg_catalog.name)) AS usage
      FROM pg_catalog.pg_namespace n WHERE n.nspname = ${SCHEMA}::pg_catalog.name`
  return { present: rows, absent, schemaUsage: schema === undefined ? null : (schema.usage ?? false) }
}

/**
 * The problems with the app role's EXPLICIT grants on the contract tables ([] = the contract holds).
 * `admin` is a superuser connection to `kernelDb`. A table of the contract that does not exist yet is
 * not a problem unless `requirePresent`: the kernel-api chain may not have created it yet.
 */
export async function kernelAppReaderPrivilegeProblems(admin: Sql, kernelDb: string, appRole: string, opts: { requirePresent?: boolean } = {}): Promise<string[]> {
  assertPlain('the app role', appRole)
  return asAdminIn(admin, async (tx) => {
    await assertDatabase(tx, kernelDb)
    await assertRole(tx, appRole)
    const { present, absent, schemaUsage } = await readAcl(tx, appRole)
    const problems: string[] = []
    if (schemaUsage === false) problems.push(`schema ${SCHEMA}: ${appRole} lacks USAGE`)
    for (const r of present) {
      const want = wantedPrivileges(r.t)
      const missing = want.filter((p) => !r.app.includes(p))
      const extra = r.app.filter((p) => !want.includes(p))
      if (missing.length) problems.push(`${SCHEMA}.${r.t}: ${appRole} lacks ${missing.join(', ')} (the app needs ${want.join(', ')} on its own)`)
      if (extra.length) problems.push(`${SCHEMA}.${r.t}: ${appRole} holds ${extra.join(', ')} (want only ${want.join(', ')}; DELETE and TRUNCATE are never granted)`)
      if (r.pub.length) problems.push(`${SCHEMA}.${r.t}: PUBLIC holds ${r.pub.join(', ')} (the kernel model is not public)`)
      if (r.appCols.length) problems.push(`${SCHEMA}.${r.t}: ${appRole} holds the column grant(s) ${r.appCols.join(', ')} (the contract grants on whole tables only)`)
      if (r.pubCols.length) problems.push(`${SCHEMA}.${r.t}: PUBLIC holds the column grant(s) ${r.pubCols.join(', ')} (the kernel model is not public)`)
    }
    if (opts.requirePresent) for (const t of absent) problems.push(`${SCHEMA}.${t}: ${ABSENT}`)
    return problems
  })
}

/**
 * Makes the contract hold, idempotently: on every contract table that exists, REVOKE ALL from PUBLIC
 * and the app role, then GRANT exactly the set; USAGE on schema idt. Reads the post-condition back and
 * throws when it does not hold. Returns the contract tables that do not exist yet (granted by the
 * next call, once a later migration created them). Other idt tables are not touched.
 */
export async function ensureKernelAppReader(admin: Sql, kernelDb: string, appRole: string): Promise<{ absent: string[] }> {
  assertPlain('the app role', appRole)
  const absent = await asAdminIn(admin, async (tx) => {
    await assertDatabase(tx, kernelDb)
    await assertRole(tx, appRole)
    const { present, absent: gone, schemaUsage } = await readAcl(tx, appRole)
    if (schemaUsage !== null) await execFormatted(tx, 'GRANT USAGE ON SCHEMA %I TO %I', [SCHEMA, appRole])
    for (const r of present) {
      await execFormatted(tx, 'REVOKE ALL ON TABLE %I.%I FROM PUBLIC, %I', [SCHEMA, r.t, appRole])
      await execFormatted(tx, `GRANT ${wantedPrivileges(r.t).join(', ')} ON TABLE %I.%I TO %I`, [SCHEMA, r.t, appRole])
    }
    return gone
  })
  const problems = await kernelAppReaderPrivilegeProblems(admin, kernelDb, appRole)
  if (problems.length) throw new Error(`the app role ${appRole} is not the explicit reader of ${kernelDb} after the grants: ${problems.join('; ')}`)
  return { absent }
}

/** The password of the customer's app login, as the caller holds it; null: it has none for this customer. */
export type AppPassword = () => string | null

/** What may be told of a failed read: the class and code of the error, never its message, which can quote the customer's data. */
function errorClass(err: unknown): string {
  const name = err instanceof Error ? err.name : 'error'
  const code = sqlState(err)
  return code ? `${name} ${code}` : name
}

/**
 * Is the customer's roster in the kernel model: `roster.source = 'kernel'` in the app's own rollout_flag (the same database; the table is
 * created by the app chain). A database without the table, or without the row, is at `app`. The admin looks the table up in the catalogue; the
 * row is read by the customer's app login, which can become no superuser, in a read-only transaction. `unread`: the table is there and the row
 * could not be read, and why.
 */
async function rosterSourceIsKernel(server: ReaderServer, db: Sql, tenantId: string, appPassword: AppPassword | undefined): Promise<{ kernel: boolean } | { unread: string }> {
  const kernelDb = kernelDbName(tenantId)
  const hasFlagTable = await asAdminIn(db, async (tx) => {
    await assertDatabase(tx, kernelDb)
    const [t] = await tx<{ ok: boolean }[]>`SELECT pg_catalog.to_regclass('public.rollout_flag') IS NOT NULL AS ok`
    return t?.ok === true
  })
  if (!hasFlagTable) return { kernel: false }
  if (!server.login) return { unread: 'this server offers no login' }
  try {
    const password = appPassword?.()
    if (!password) return { unread: 'no password of the app login was handed in' }
    const reader = await server.login(kernelDb, kernelRoles(tenantId).app, password)
    try {
      const kernel = (await reader.begin('read only', async (raw) => {
        const tx = raw as unknown as Sql
        await tx.unsafe('SET LOCAL search_path TO pg_catalog, pg_temp')
        await tx.unsafe("SET LOCAL statement_timeout = '15s'")
        const [who] = await tx<{ session: string; current: string }[]>`SELECT session_user::text AS session, current_user::text AS current`
        for (const role of new Set([who!.session, who!.current])) await assertNotSuperuserCapable(tx as unknown as Parameters<typeof assertNotSuperuserCapable>[0], role)
        // compared here, not in SQL: the columns are the customer's own (export.ts, the same rule)
        const rows = await tx<{ key: string; value: string }[]>`SELECT key, value FROM public.rollout_flag`
        return rows.some((r) => r.key === 'roster.source' && r.value === 'kernel')
      })) as boolean
      return { kernel }
    } finally {
      await reader.end({ timeout: 5 })
    }
  } catch (err) {
    return { unread: err instanceof ExportReaderError ? 'the app login is or can become a superuser, or may create roles' : errorClass(err) }
  }
}

/**
 * The tenant-id form: opens the customer's kernel database as the server's admin, for the app role of that customer.
 *
 * A table of the contract that does not exist yet is not a problem while the roster is still in the app tables (the kernel-api chain may not
 * have run). It IS a problem once `roster.source` is `kernel`: the app then reads and writes those tables, so a missing one reports RED, never
 * a skip. A source that could not be read reports the missing table too, and says so. `opts.requirePresent` decides explicitly; left out,
 * the roster source decides, and it is read only when a table is missing, through the app login `opts.appPassword` opens.
 */
export async function kernelAppReaderProblemsFor(server: ReaderServer, tenantId: string, opts: { requirePresent?: boolean; appPassword?: AppPassword } = {}): Promise<string[]> {
  const dbName = kernelDbName(tenantId)
  const db = await server.open(dbName)
  try {
    const all = await kernelAppReaderPrivilegeProblems(db, dbName, kernelRoles(tenantId).app, { requirePresent: opts.requirePresent ?? true })
    if (opts.requirePresent !== undefined || !all.some(isAbsent)) return all
    const source = await rosterSourceIsKernel(server, db, tenantId, opts.appPassword)
    if ('unread' in source) return [...all, `roster.source was not read (${source.unread}), so a missing table counts as a problem`]
    return source.kernel ? all : all.filter((p) => !isAbsent(p))
  } finally {
    await db.end({ timeout: 5 })
  }
}

/** The tenant-id form of ensureKernelAppReader. */
export async function ensureKernelAppReaderFor(server: ModuleServer, tenantId: string): Promise<{ absent: string[] }> {
  const dbName = kernelDbName(tenantId)
  const db = await server.open(dbName)
  try {
    return await ensureKernelAppReader(db, dbName, kernelRoles(tenantId).app)
  } finally {
    await db.end({ timeout: 5 })
  }
}
