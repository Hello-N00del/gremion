// packages/tenant-store/src/lifecycle/enablement-reader.ts
//
// TASK-044-b (level 1, gremion-ui side): the database role gremion-ui reads the
// module enablement with, per request, and nothing else. It reads exactly
//   plt.module_enablement (customer_id, module_id, state)
//   plt.module            (module_id, module_key)
// of gremion_platform, through COLUMN grants: no table-level SELECT anywhere,
// no write privilege, no privilege on any other table or schema
// (plt.provisioning_step, plt.operator_enable_attestation,
// plt.isolation_test_result, ops.* ...), no EXECUTE on a SECURITY DEFINER
// function, and no table privilege in control or any tenant database.
//
//   LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS
//   CONNECTION LIMIT 8, default_transaction_read_only=on, statement_timeout=2s
//
// Like ensureKernelApiReader (the model) it ASSERTS the result instead of
// trusting its own grants: a stray privilege, however it got there, refuses the
// run with POSTCONDITION. Idempotent: a rerun re-sets the password (the env file
// is the source) and re-asserts the grants; nothing else changes.
import type { Sql } from '@gremion/db'
import { PLATFORM_DATABASE } from './platform.js'
import { scramSha256Verifier } from './scram.js'

/** The default role name (the env key UI_ENABLEMENT_DB_USER carries it). */
export const ENABLEMENT_READER_ROLE = 'gremion_ui_enablement'

/** What the role reads, per table of gremion_platform, column by column, and nothing else. */
export const ENABLEMENT_READS = {
  'plt.module_enablement': ['customer_id', 'module_id', 'state'],
  'plt.module': ['module_id', 'module_key'],
} as const

/** Role-level settings: a read-only session by default, and a hung query ends after two seconds. */
const ROLE_SETTINGS = [
  ['default_transaction_read_only', 'on'],
  ['statement_timeout', '2s'],
] as const
const CONNECTION_LIMIT = 8

export type EnablementReaderErrorCode = 'INVALID_INPUT' | 'PRECONDITION' | 'POSTCONDITION'

export class EnablementReaderError extends Error {
  override name = 'EnablementReaderError'
  constructor(
    readonly code: EnablementReaderErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export interface EnablementReaderDeps {
  /** The kernel server's superuser, on any database (roles are cluster-wide). */
  kernelAdmin: Sql
  /** The same superuser on the named database; the caller's `end` is called here. */
  openAdminOn(database: string): Sql
  /** The role name (UI_ENABLEMENT_DB_USER), a plain identifier. */
  role: string
  password: string
  /** The control registry's database (CONTROL_DB_NAME): swept for a stray privilege too. Optional. */
  controlDatabase?: string
}

const IDENT = /^[a-z_][a-z0-9_]{0,62}$/

async function execFmt(sql: Sql, template: string, args: readonly string[]): Promise<void> {
  const ph = args.map((_, i) => `, $${i + 2}::text`).join('')
  const [row] = await sql.unsafe<{ q: string }[]>(`SELECT format($1::text${ph}) AS q`, [template, ...args])
  await sql.unsafe(row!.q)
}

/**
 * The sweep of ONE database, as the role sees it (empty = ok): every relation outside the system schemas carries no
 * table-level privilege (a column grant leaves has_table_privilege false, so columns are judged on their own), every
 * column carries no INSERT / UPDATE / REFERENCES, SELECT only on `allowed` (`schema.table.column`), and no SECURITY
 * DEFINER function is executable. Pass an empty `allowed` for any database but gremion_platform. `excessOnly` leaves out
 * the "missing / absent" problems: the question is then only whether the role holds MORE than it may.
 */
export async function enablementReaderPrivilegeProblems(sql: Sql, role: string, allowed: ReadonlySet<string>, opts: { excessOnly?: boolean } = {}): Promise<string[]> {
  const problems: string[] = []
  const tables = await sql<{ rel: string; held: string }[]>`
    SELECT format('%s.%s', n.nspname, c.relname) AS rel,
           concat_ws(',', CASE WHEN has_table_privilege(${role}, c.oid, 'SELECT') THEN 'SELECT' END,
                          CASE WHEN has_table_privilege(${role}, c.oid, 'INSERT') THEN 'INSERT' END,
                          CASE WHEN has_table_privilege(${role}, c.oid, 'UPDATE') THEN 'UPDATE' END,
                          CASE WHEN has_table_privilege(${role}, c.oid, 'DELETE') THEN 'DELETE' END,
                          CASE WHEN has_table_privilege(${role}, c.oid, 'TRUNCATE') THEN 'TRUNCATE' END,
                          CASE WHEN has_table_privilege(${role}, c.oid, 'REFERENCES') THEN 'REFERENCES' END,
                          CASE WHEN has_table_privilege(${role}, c.oid, 'TRIGGER') THEN 'TRIGGER' END,
                          CASE WHEN has_table_privilege(${role}, c.oid, 'MAINTAIN') THEN 'MAINTAIN' END) AS held
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
     ORDER BY 1`
  for (const t of tables) if (t.held !== '') problems.push(`${t.rel}: table-level ${t.held} (want none: column grants only)`)
  const columns = await sql<{ col: string; sel: boolean; other: string }[]>`
    SELECT format('%s.%s.%s', n.nspname, c.relname, a.attname) AS col,
           has_column_privilege(${role}, c.oid, a.attnum, 'SELECT') AS sel,
           concat_ws(',', CASE WHEN has_column_privilege(${role}, c.oid, a.attnum, 'INSERT') THEN 'INSERT' END,
                          CASE WHEN has_column_privilege(${role}, c.oid, a.attnum, 'UPDATE') THEN 'UPDATE' END,
                          CASE WHEN has_column_privilege(${role}, c.oid, a.attnum, 'REFERENCES') THEN 'REFERENCES' END) AS other
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
     ORDER BY 1`
  const seen = new Set<string>()
  for (const c of columns) {
    seen.add(c.col)
    if (c.other !== '') problems.push(`${c.col}: column ${c.other} (want none)`)
    if (c.sel && !allowed.has(c.col)) problems.push(`${c.col}: column SELECT (want none: not an enablement read)`)
    if (!c.sel && allowed.has(c.col) && opts.excessOnly !== true) problems.push(`${c.col}: column SELECT missing`)
  }
  if (opts.excessOnly !== true) for (const a of allowed) if (!seen.has(a)) problems.push(`${a}: absent`)
  const fns = await sql<{ fn: string }[]>`
    SELECT format('%s.%s(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS fn
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
       AND p.prosecdef AND has_function_privilege(${role}, p.oid, 'EXECUTE')
     ORDER BY 1`
  for (const f of fns) problems.push(`${f.fn}: EXECUTE on a SECURITY DEFINER function (want none)`)
  return problems
}

const allowedColumns = (): Set<string> =>
  new Set(Object.entries(ENABLEMENT_READS).flatMap(([table, cols]) => cols.map((c) => `${table}.${c}`)))

export async function ensureEnablementReader(d: EnablementReaderDeps): Promise<{ created: boolean }> {
  if (!IDENT.test(d.role)) throw new EnablementReaderError('INVALID_INPUT', `enablement reader role ${JSON.stringify(d.role)} is not a plain identifier`)
  if (d.controlDatabase !== undefined && !IDENT.test(d.controlDatabase)) throw new EnablementReaderError('INVALID_INPUT', `control database ${JSON.stringify(d.controlDatabase)} is not a plain identifier`)
  if (typeof d.password !== 'string' || d.password.length < 16) throw new EnablementReaderError('INVALID_INPUT', 'the enablement reader password is shorter than 16 characters')
  let verifier: string
  try {
    verifier = scramSha256Verifier(d.password)
  } catch (e) {
    throw new EnablementReaderError('INVALID_INPUT', `the enablement reader password cannot be hashed: ${(e as Error).message}`)
  }
  // Every table and column it reads must exist before anything is created.
  const platform = d.openAdminOn(PLATFORM_DATABASE)
  try {
    for (const [table, cols] of Object.entries(ENABLEMENT_READS)) {
      const [schema, name] = table.split('.') as [string, string]
      const present = await platform<{ col: string }[]>`
        SELECT a.attname AS col FROM pg_catalog.pg_attribute a
          JOIN pg_catalog.pg_class c ON c.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = ${schema} AND c.relname = ${name} AND a.attnum > 0 AND NOT a.attisdropped`
      if (present.length === 0) throw new EnablementReaderError('PRECONDITION', `enablement reader: table ${table} is absent in database ${PLATFORM_DATABASE}; run migratePlatform (bootstrapPlatform) first`)
      for (const c of cols) {
        if (!present.some((p) => p.col === c)) throw new EnablementReaderError('PRECONDITION', `enablement reader: column ${table}.${c} is absent in database ${PLATFORM_DATABASE}; run migratePlatform (bootstrapPlatform) first`)
      }
    }
  } finally {
    await platform.end({ timeout: 5 })
  }
  const exists = (await d.kernelAdmin`SELECT 1 FROM pg_roles WHERE rolname = ${d.role}`).length > 0
  // Refuse a pre-existing role that is not already a reader BEFORE any ALTER: a mistyped UI_ENABLEMENT_DB_USER naming a
  // customer role or an owner must not have its password, settings and NOINHERIT clobbered. A reader this function made
  // has no memberships and owns nothing.
  if (exists) {
    const [links] = await d.kernelAdmin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_auth_members m
        JOIN pg_roles r ON r.oid IN (m.member, m.roleid) WHERE r.rolname = ${d.role}`
    if ((links?.n ?? 0) > 0) throw new EnablementReaderError('PRECONDITION', `role ${d.role} already exists and is a member of, or has members in, another role: it is not an enablement reader; refusing to alter it (check UI_ENABLEMENT_DB_USER)`)
    const sql = d.openAdminOn(PLATFORM_DATABASE)
    try {
      const [o] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_catalog.pg_shdepend s
          JOIN pg_catalog.pg_roles r ON r.oid = s.refobjid
         WHERE s.refclassid = 'pg_catalog.pg_authid'::regclass AND s.deptype = 'o' AND r.rolname = ${d.role}
           AND s.dbid IN (0, (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database()))`
      if ((o?.n ?? 0) > 0) throw new EnablementReaderError('PRECONDITION', `role ${d.role} already exists and owns ${o!.n} object(s) in ${PLATFORM_DATABASE} (or owns a database): it is not an enablement reader; refusing to alter it (check UI_ENABLEMENT_DB_USER)`)
    } finally {
      await sql.end({ timeout: 5 })
    }
    // A role that is a reader of something else (a mistyped UI_ENABLEMENT_DB_USER naming the kernel API reader, say) holds
    // grants this function never gives: refuse it before the ALTER overwrites its password, limit and settings. Only what
    // it holds BEYOND its five columns counts here; a reader of this kind that lost a grant is repaired by the grants below.
    const swept: [string, ReadonlySet<string>][] = [[PLATFORM_DATABASE, allowedColumns()]]
    if (d.controlDatabase !== undefined && d.controlDatabase !== PLATFORM_DATABASE) swept.push([d.controlDatabase, new Set()])
    // Any OTHER database the role is named in an ACL of (a kernel or module database, a role whose only grant is a
    // table of a tenant): pg_shdepend is cluster-wide, so one query names them all without opening every database.
    const named = await d.kernelAdmin<{ datname: string }[]>`
      SELECT DISTINCT db.datname FROM pg_catalog.pg_shdepend s
        JOIN pg_catalog.pg_roles r ON r.oid = s.refobjid
        JOIN pg_catalog.pg_database db ON db.oid = s.dbid
       WHERE s.refclassid = 'pg_catalog.pg_authid'::regclass AND s.deptype = 'a' AND s.dbid <> 0
         AND r.rolname = ${d.role} AND db.datallowconn
       ORDER BY 1`
    for (const { datname } of named) if (!swept.some(([db]) => db === datname)) swept.push([datname, new Set()])
    for (const [db, allowed] of swept) {
      const dbSql = d.openAdminOn(db)
      try {
        const excess = await enablementReaderPrivilegeProblems(dbSql, d.role, allowed, { excessOnly: true })
        if (excess.length) throw new EnablementReaderError('PRECONDITION', `role ${d.role} already exists and holds privileges beyond the enablement reads in ${db} (${excess.slice(0, 5).join('; ')}${excess.length > 5 ? `; and ${excess.length - 5} more` : ''}): it is not an enablement reader; refusing to alter it (check UI_ENABLEMENT_DB_USER)`)
      } finally {
        await dbSql.end({ timeout: 5 })
      }
    }
  }
  // The DDL carries a client-side SCRAM-SHA-256 verifier, never the plaintext (statement logs, pg_stat_statements).
  const attrs = `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT ${CONNECTION_LIMIT} PASSWORD %L`
  await execFmt(d.kernelAdmin, `${exists ? 'ALTER' : 'CREATE'} ROLE %I ${attrs}`, [d.role, verifier])
  for (const [k, v] of ROLE_SETTINGS) await execFmt(d.kernelAdmin, `ALTER ROLE %I SET ${k} = %L`, [d.role, v])
  await execFmt(d.kernelAdmin, 'GRANT CONNECT ON DATABASE %I TO %I', [PLATFORM_DATABASE, d.role])
  const sql = d.openAdminOn(PLATFORM_DATABASE)
  try {
    await execFmt(sql, 'GRANT USAGE ON SCHEMA plt TO %I', [d.role])
    for (const [table, cols] of Object.entries(ENABLEMENT_READS)) {
      const [s, name] = table.split('.') as [string, string]
      await execFmt(sql, `GRANT SELECT (${cols.map(() => '%I').join(', ')}) ON TABLE %I.%I TO %I`, [...cols, s, name, d.role])
    }
  } finally {
    await sql.end({ timeout: 5 })
  }
  // The post-condition, read back from the catalogue: gremion_platform carries exactly the five columns, and the control
  // registry nothing for the role. (The role is granted on no other database, so no other sweep is owed; the privilege
  // matrix test judges every database of the scratch server.)
  const judged: [string, ReadonlySet<string>][] = [[PLATFORM_DATABASE, allowedColumns()]]
  if (d.controlDatabase !== undefined && d.controlDatabase !== PLATFORM_DATABASE) judged.push([d.controlDatabase, new Set()])
  for (const [db, allowed] of judged) {
    const dbSql = d.openAdminOn(db)
    try {
      const problems = await enablementReaderPrivilegeProblems(dbSql, d.role, allowed)
      if (problems.length) throw new EnablementReaderError('POSTCONDITION', `enablement reader ${d.role} in ${db}: ${problems.join('; ')}`)
    } finally {
      await dbSql.end({ timeout: 5 })
    }
  }
  const [r] = await d.kernelAdmin<{ bad: boolean; lim: number; cfg: string[] | null }[]>`
    SELECT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication OR rolinherit OR NOT rolcanlogin) AS bad,
           rolconnlimit AS lim, rolconfig AS cfg
      FROM pg_roles WHERE rolname = ${d.role}`
  if (!r || r.bad) throw new EnablementReaderError('POSTCONDITION', `enablement reader ${d.role} carries an attribute beyond LOGIN NOINHERIT`)
  if (r.lim !== CONNECTION_LIMIT) throw new EnablementReaderError('POSTCONDITION', `enablement reader ${d.role} has connection limit ${r.lim}, want ${CONNECTION_LIMIT}`)
  const have = [...(r.cfg ?? [])].sort().join(' ')
  const want = ROLE_SETTINGS.map(([k, v]) => `${k}=${v}`).sort().join(' ')
  if (have !== want) throw new EnablementReaderError('POSTCONDITION', `enablement reader ${d.role} has role settings [${have}], want [${want}]`)
  const [member] = await d.kernelAdmin<{ n: number }[]>`
    SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = ${d.role}`
  if ((member?.n ?? 0) > 0) throw new EnablementReaderError('POSTCONDITION', `enablement reader ${d.role} is a member of another role; it must hold its grants directly`)
  return { created: !exists }
}
