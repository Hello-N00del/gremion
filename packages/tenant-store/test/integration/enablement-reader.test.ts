// TASK-044-b (level 1, gremion-ui side): ensureEnablementReader on the scratch
// kernel server. The role reads exactly three columns of plt.module_enablement
// and two of plt.module, with COLUMN grants only -- no table-level SELECT, no
// write privilege, nothing in any other table or schema, no EXECUTE on a
// SECURITY DEFINER function, no table privilege in control or a tenant database.
// Run against the REAL control migrations and the REAL platform chain
// (global-setup migrates gremion_platform). The test prints the whole privilege
// matrix (every column of every relation of the database) before it asserts.
import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ENABLEMENT_READS, ensureEnablementReader } from '../../src/lifecycle/index.js'
import { connect, dbUrl } from '../harness/db.js'

const ROLE = 't044b_ui_enablement'
const PASSWORD = randomBytes(24).toString('base64url')
const CONTROL = 't044b_control'
const CONTROL_MIGRATIONS = fileURLToPath(new URL('../../../../gremion-ui/migrations-control/', import.meta.url))

/** The five columns the role may read, as `schema.table.column`. */
const ALLOWED = new Set([
  'plt.module_enablement.customer_id',
  'plt.module_enablement.module_id',
  'plt.module_enablement.state',
  'plt.module.module_id',
  'plt.module.module_key',
])
const TABLE_PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] as const

function asReader(db: string) {
  const u = new URL(dbUrl(db))
  u.username = ROLE
  u.password = encodeURIComponent(PASSWORD)
  return postgres(u.toString(), { max: 1, onnotice: () => {}, connect_timeout: 5 })
}

interface ColumnRow {
  rel: string
  col: string
  sel: boolean
  ins: boolean
  upd: boolean
  refs: boolean
}
interface TableRow {
  rel: string
  privs: Record<(typeof TABLE_PRIVS)[number], boolean>
}

/** Every column of every relation outside the system schemas, with the role's column privileges. */
async function columnMatrix(sql: ReturnType<typeof connect>): Promise<ColumnRow[]> {
  return sql<ColumnRow[]>`
    SELECT format('%s.%s', n.nspname, c.relname) AS rel, a.attname AS col,
           has_column_privilege(${ROLE}, c.oid, a.attnum, 'SELECT') AS sel,
           has_column_privilege(${ROLE}, c.oid, a.attnum, 'INSERT') AS ins,
           has_column_privilege(${ROLE}, c.oid, a.attnum, 'UPDATE') AS upd,
           has_column_privilege(${ROLE}, c.oid, a.attnum, 'REFERENCES') AS refs
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
     ORDER BY 1, a.attnum`
}

async function tableMatrix(sql: ReturnType<typeof connect>): Promise<TableRow[]> {
  const rows = await sql<{ rel: string; s: boolean; i: boolean; u: boolean; d: boolean; t: boolean; r: boolean; g: boolean; m: boolean }[]>`
    SELECT format('%s.%s', n.nspname, c.relname) AS rel,
           has_table_privilege(${ROLE}, c.oid, 'SELECT') AS s, has_table_privilege(${ROLE}, c.oid, 'INSERT') AS i,
           has_table_privilege(${ROLE}, c.oid, 'UPDATE') AS u, has_table_privilege(${ROLE}, c.oid, 'DELETE') AS d,
           has_table_privilege(${ROLE}, c.oid, 'TRUNCATE') AS t, has_table_privilege(${ROLE}, c.oid, 'REFERENCES') AS r,
           has_table_privilege(${ROLE}, c.oid, 'TRIGGER') AS g, has_table_privilege(${ROLE}, c.oid, 'MAINTAIN') AS m
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
     ORDER BY 1`
  return rows.map((r) => ({
    rel: r.rel,
    privs: { SELECT: r.s, INSERT: r.i, UPDATE: r.u, DELETE: r.d, TRUNCATE: r.t, REFERENCES: r.r, TRIGGER: r.g, MAINTAIN: r.m },
  }))
}

/** Functions the role may EXECUTE, separated by SECURITY DEFINER (the ones that matter). */
async function executable(sql: ReturnType<typeof connect>): Promise<{ fn: string; definer: boolean }[]> {
  return sql<{ fn: string; definer: boolean }[]>`
    SELECT format('%s.%s(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS fn, p.prosecdef AS definer
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
       AND has_function_privilege(${ROLE}, p.oid, 'EXECUTE')
     ORDER BY 1`
}

/** Everything the grants of the database say, in a stable order, without the password verifier (re-salted on purpose). */
async function aclSnapshot(admin: ReturnType<typeof connect>, platform: ReturnType<typeof connect>) {
  const [role] = await admin`
    SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolbypassrls, rolconnlimit, rolvaliduntil, rolconfig
      FROM pg_roles WHERE rolname = ${ROLE}`
  const members = await admin`SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles r ON r.oid IN (m.member, m.roleid) WHERE r.rolname = ${ROLE}`
  const settings = await admin`SELECT setdatabase, setconfig FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = ${ROLE} ORDER BY 1`
  const rels = await platform`
    SELECT c.oid::regclass::text AS rel, c.relacl::text AS acl FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%' ORDER BY 1`
  const cols = await platform`
    SELECT a.attrelid::regclass::text AS rel, a.attname, a.attacl::text AS acl FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE a.attacl IS NOT NULL AND n.nspname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2`
  const nsps = await platform`SELECT nspname, nspacl::text AS acl FROM pg_namespace ORDER BY 1`
  const procs = await platform`SELECT p.oid::regprocedure::text AS fn, p.proacl::text AS acl FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`
  const dbs = await admin`SELECT datname, datacl::text AS acl FROM pg_database ORDER BY 1`
  return JSON.stringify({ role, members, settings, rels, cols, nsps, procs, dbs })
}

describe('ensureEnablementReader (TASK-044-b)', () => {
  let admin: ReturnType<typeof connect>

  beforeAll(async () => {
    admin = connect('postgres', { max: 2 })
    await admin.unsafe(`DROP DATABASE IF EXISTS ${CONTROL} WITH (FORCE)`)
    await admin.unsafe(`DROP ROLE IF EXISTS ${ROLE}`)
    await admin.unsafe(`CREATE DATABASE ${CONTROL}`)
    const control = connect(CONTROL, { max: 1 })
    try {
      for (const f of readdirSync(CONTROL_MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) {
        await control.unsafe(readFileSync(join(CONTROL_MIGRATIONS, f), 'utf8'))
      }
    } finally {
      await control.end()
    }
  })

  afterAll(async () => {
    const p = connect('gremion_platform', { max: 1 })
    await p.unsafe(`DROP OWNED BY ${ROLE}`).catch(() => {})
    await p.end()
    await admin.unsafe(`DROP DATABASE IF EXISTS ${CONTROL} WITH (FORCE)`)
    await admin.unsafe(`DROP ROLE IF EXISTS ${ROLE}`)
    await admin.end()
  })

  const deps = () => ({ kernelAdmin: admin, openAdminOn: (db: string) => connect(db, { max: 1 }), role: ROLE, password: PASSWORD, controlDatabase: CONTROL })

  it('creates the role with exactly the specified attributes, connection limit and role settings', async () => {
    expect(await ensureEnablementReader(deps())).toEqual({ created: true })
    const [r] = await admin<
      { login: boolean; su: boolean; createdb: boolean; createrole: boolean; inherit: boolean; repl: boolean; bypass: boolean; lim: number; cfg: string[] | null }[]
    >`SELECT rolcanlogin AS login, rolsuper AS su, rolcreatedb AS createdb, rolcreaterole AS createrole, rolinherit AS inherit,
            rolreplication AS repl, rolbypassrls AS bypass, rolconnlimit AS lim, rolconfig AS cfg
        FROM pg_roles WHERE rolname = ${ROLE}`
    expect({ ...r, cfg: [...(r!.cfg ?? [])].sort() }).toEqual({
      login: true,
      su: false,
      createdb: false,
      createrole: false,
      inherit: false,
      repl: false,
      bypass: false,
      lim: 8,
      cfg: ['default_transaction_read_only=on', 'statement_timeout=2s'],
    })
    const [members] = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles r ON r.oid IN (m.member, m.roleid) WHERE r.rolname = ${ROLE}`
    expect(members!.n).toBe(0)
  })

  it('prints the privilege matrix of gremion_platform and it is exactly five SELECT columns, nothing else (column grants, no table grant)', async () => {
    const p = connect('gremion_platform', { max: 1 })
    try {
      const cols = await columnMatrix(p)
      const tables = await tableMatrix(p)
      const fns = await executable(p)
      const lines = ['', `privilege matrix of ${ROLE} in gremion_platform (S=SELECT I=INSERT U=UPDATE R=REFERENCES per column; table-level in the second block)`]
      for (const c of cols) {
        const flags = `${c.sel ? 'S' : '-'}${c.ins ? 'I' : '-'}${c.upd ? 'U' : '-'}${c.refs ? 'R' : '-'}`
        lines.push(`  column ${c.rel}.${c.col}  ${flags}`)
      }
      lines.push(`  (${cols.length} columns in ${new Set(cols.map((c) => c.rel)).size} relations judged)`)
      for (const t of tables) {
        const held = TABLE_PRIVS.filter((k) => t.privs[k])
        lines.push(`  table  ${t.rel}  ${held.length ? held.join(',') : '-'}`)
      }
      lines.push(`  (${tables.length} relations judged at table level; none holds a table privilege)`)
      lines.push(`  functions executable (PUBLIC grants, none SECURITY DEFINER): ${fns.map((f) => f.fn).join('; ')}`)
      lines.push(`  SECURITY DEFINER among them: ${fns.filter((f) => f.definer).length}`)
      console.log(lines.join('\n'))

      expect(cols.length).toBeGreaterThan(40) // not a vacuous sweep: plt and ops are really there
      for (const rel of ['plt.provisioning_step', 'plt.operator_enable_attestation', 'plt.isolation_test_result']) {
        expect(cols.some((c) => c.rel === rel)).toBe(true)
      }
      expect(cols.some((c) => c.rel.startsWith('ops.'))).toBe(true)
      expect(cols.filter((c) => c.sel).map((c) => `${c.rel}.${c.col}`).sort()).toEqual([...ALLOWED].sort())
      expect(cols.filter((c) => c.ins || c.upd || c.refs)).toEqual([])
      expect(tables.filter((t) => TABLE_PRIVS.some((k) => t.privs[k]))).toEqual([])
      expect(fns.filter((f) => f.definer)).toEqual([])
      expect(ENABLEMENT_READS).toEqual({ 'plt.module_enablement': ['customer_id', 'module_id', 'state'], 'plt.module': ['module_id', 'module_key'] })
    } finally {
      await p.end()
    }
  })

  it('holds no table privilege in control, the kernel database or any other database of the server', async () => {
    const dbs = (await admin<{ datname: string }[]>`SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate AND datname <> 'gremion_platform' ORDER BY 1`).map((d) => d.datname)
    expect(dbs).toContain(CONTROL)
    expect(dbs).toContain('control')
    const lines = ['', `other databases judged (${dbs.length}): ${dbs.join(', ')}`]
    for (const db of dbs) {
      const sql = connect(db, { max: 1 })
      try {
        const tables = await tableMatrix(sql)
        const cols = await columnMatrix(sql)
        lines.push(`  ${db}: ${tables.length} relations, ${cols.length} columns`)
        expect(tables.filter((t) => TABLE_PRIVS.some((k) => t.privs[k])), `${db}: table privileges`).toEqual([])
        expect(cols.filter((c) => c.sel || c.ins || c.upd || c.refs), `${db}: column privileges`).toEqual([])
        expect((await executable(sql)).filter((f) => f.definer), `${db}: SECURITY DEFINER EXECUTE`).toEqual([])
      } finally {
        await sql.end()
      }
    }
    console.log(lines.join('\n'))
  })

  it('a second run changes nothing: every ACL, the role row and the role settings are identical (the SCRAM verifier is re-salted on purpose and left out)', async () => {
    const p = connect('gremion_platform', { max: 1 })
    try {
      const before = await aclSnapshot(admin, p)
      expect(await ensureEnablementReader(deps())).toEqual({ created: false })
      expect(await aclSnapshot(admin, p)).toBe(before)
    } finally {
      await p.end()
    }
  })

  it('stores a SCRAM-SHA-256 verifier computed client-side: the plaintext never appears in the DDL', async () => {
    const statements: string[] = []
    const spy = new Proxy(admin, {
      get(t, prop, r) {
        const v = Reflect.get(t, prop, r)
        if (prop !== 'unsafe') return typeof v === 'function' ? v.bind(t) : v
        return (q: string, ...rest: unknown[]) => {
          statements.push(q)
          return (v as (...a: unknown[]) => unknown).call(t, q, ...rest)
        }
      },
    }) as typeof admin
    await ensureEnablementReader({ ...deps(), kernelAdmin: spy })
    expect(statements.join(' ')).not.toContain(PASSWORD)
    expect(statements.join(' ')).toMatch(/PASSWORD 'SCRAM-SHA-256\$4096:/)
  })

  it('the role logs in, reads its five columns, and is refused everything else with 42501 -- also after it switches its session to read-write', async () => {
    const sql = asReader('gremion_platform')
    try {
      expect(await sql`SELECT count(*)::int AS n FROM plt.module_enablement`).toHaveLength(1)
      expect(await sql`SELECT customer_id, module_id, state FROM plt.module_enablement`).toEqual([])
      expect(await sql`SELECT module_id, module_key FROM plt.module LIMIT 1`).toBeDefined()
      expect((await sql`SHOW default_transaction_read_only`)[0]!.default_transaction_read_only).toBe('on')
      expect((await sql`SHOW statement_timeout`)[0]!.statement_timeout).toBe('2s')
      await expect(sql`SELECT * FROM plt.module_enablement`).rejects.toMatchObject({ code: '42501' })
      await expect(sql`SELECT enabled FROM plt.module_enablement`).rejects.toMatchObject({ code: '42501' })
      await expect(sql`SELECT dpia_decision_id FROM plt.module_enablement`).rejects.toMatchObject({ code: '42501' })
      await expect(sql`SELECT name FROM plt.module`).rejects.toMatchObject({ code: '42501' })
      await expect(sql`SELECT 1 FROM plt.provisioning_step`).rejects.toMatchObject({ code: '42501' })
      await expect(sql`SELECT 1 FROM plt.operator_enable_attestation`).rejects.toMatchObject({ code: '42501' })
      await expect(sql`SELECT 1 FROM plt.isolation_test_result`).rejects.toMatchObject({ code: '42501' })
      await sql`SET default_transaction_read_only = off`
      await expect(sql`UPDATE plt.module_enablement SET state = state`).rejects.toMatchObject({ code: '42501' })
      await expect(sql`DELETE FROM plt.module`).rejects.toMatchObject({ code: '42501' })
      await expect(sql`INSERT INTO plt.module_enablement (customer_id) VALUES (gen_random_uuid())`).rejects.toMatchObject({ code: '42501' })
      await expect(sql`CREATE TABLE plt.t044b_probe (a int)`).rejects.toMatchObject({ code: '42501' })
    } finally {
      await sql.end()
    }
  })

  it('a stray grant on the existing role is refused BEFORE any ALTER (PRECONDITION): table-level SELECT on a read table, a sixth column, a write column, another table, a definer function', async () => {
    const p = connect('gremion_platform', { max: 1 })
    try {
      for (const [grant, revoke] of [
        [`GRANT SELECT ON plt.module TO ${ROLE}`, `REVOKE SELECT ON plt.module FROM ${ROLE}`],
        [`GRANT SELECT (dpia_decision_id) ON plt.module_enablement TO ${ROLE}`, `REVOKE SELECT (dpia_decision_id) ON plt.module_enablement FROM ${ROLE}`],
        [`GRANT UPDATE (state) ON plt.module_enablement TO ${ROLE}`, `REVOKE UPDATE (state) ON plt.module_enablement FROM ${ROLE}`],
        [`GRANT SELECT ON plt.provisioning_step TO ${ROLE}`, `REVOKE SELECT ON plt.provisioning_step FROM ${ROLE}`],
        [`GRANT EXECUTE ON FUNCTION plt.submit_provisioning_request(text, text, jsonb, uuid, uuid, text, timestamptz, timestamptz, text, text, text) TO ${ROLE}`, `REVOKE EXECUTE ON FUNCTION plt.submit_provisioning_request(text, text, jsonb, uuid, uuid, text, timestamptz, timestamptz, text, text, text) FROM ${ROLE}`],
      ] as const) {
        await p.unsafe(grant)
        try {
          await expect(ensureEnablementReader(deps()), grant).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringMatching(/holds privileges beyond the enablement reads/) })
        } finally {
          await p.unsafe(revoke)
        }
      }
      expect(await ensureEnablementReader(deps())).toEqual({ created: false })
    } finally {
      await p.end()
    }
  })

  it('a stray table privilege in the control database is refused too (PRECONDITION)', async () => {
    const c = connect(CONTROL, { max: 1 })
    try {
      await c.unsafe(`GRANT SELECT ON public.tenant TO ${ROLE}`)
      await expect(ensureEnablementReader(deps())).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringMatching(/holds privileges beyond/) })
    } finally {
      await c.unsafe(`REVOKE SELECT ON public.tenant FROM ${ROLE}`)
      await c.end()
    }
  })

  it('refuses bad input before touching anything (INVALID_INPUT)', async () => {
    await expect(ensureEnablementReader({ ...deps(), role: 'x; DROP ROLE y' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(ensureEnablementReader({ ...deps(), password: 'short' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('refuses an existing role that has memberships, or owns objects, BEFORE any ALTER (a mistyped role name must not clobber a customer role)', async () => {
    const VICTIM = 't044b_victim_app'
    const PARENT = 't044b_victim_owner'
    await admin.unsafe(`DROP ROLE IF EXISTS ${VICTIM}`)
    await admin.unsafe(`DROP ROLE IF EXISTS ${PARENT}`)
    await admin.unsafe(`CREATE ROLE ${PARENT} NOLOGIN`)
    await admin.unsafe(`CREATE ROLE ${VICTIM} LOGIN PASSWORD 'old-victim-password-0123456789'`)
    await admin.unsafe(`GRANT ${PARENT} TO ${VICTIM}`)
    const pw = async () => (await admin<{ p: string }[]>`SELECT rolpassword AS p FROM pg_authid WHERE rolname = ${VICTIM}`)[0]!.p
    const p = connect('gremion_platform', { max: 1 })
    try {
      const before = await pw()
      await expect(ensureEnablementReader({ ...deps(), role: VICTIM })).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringMatching(/member of, or has members in/) })
      expect(await pw()).toBe(before)
      await admin.unsafe(`REVOKE ${PARENT} FROM ${VICTIM}`)
      await p.unsafe(`CREATE TABLE public.t044b_victim_owned (a int); ALTER TABLE public.t044b_victim_owned OWNER TO ${VICTIM}`)
      await expect(ensureEnablementReader({ ...deps(), role: VICTIM })).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringMatching(/owns/) })
      expect(await pw()).toBe(before)
      const [cfg] = await admin<{ cfg: string[] | null }[]>`SELECT rolconfig AS cfg FROM pg_roles WHERE rolname = ${VICTIM}`
      expect(cfg!.cfg).toBeNull()
    } finally {
      await p.unsafe('DROP TABLE IF EXISTS public.t044b_victim_owned')
      await p.unsafe(`DROP OWNED BY ${VICTIM}`).catch(() => {})
      await p.end()
      await admin.unsafe(`DROP ROLE IF EXISTS ${VICTIM}`)
      await admin.unsafe(`DROP ROLE IF EXISTS ${PARENT}`)
    }
  })

  it('a mistyped role that is already a reader of something else (no membership, owns nothing) keeps its password, limit and settings: refused BEFORE any ALTER', async () => {
    const VICTIM = 't044b_victim_reader'
    await admin.unsafe(`DROP ROLE IF EXISTS ${VICTIM}`)
    await admin.unsafe(`CREATE ROLE ${VICTIM} LOGIN PASSWORD 'old-victim-password-0123456789' CONNECTION LIMIT 33`)
    const row = async () => (await admin<{ p: string; lim: number; cfg: string[] | null }[]>`SELECT a.rolpassword AS p, r.rolconnlimit AS lim, r.rolconfig AS cfg FROM pg_authid a JOIN pg_roles r ON r.oid = a.oid WHERE a.rolname = ${VICTIM}`)[0]!
    const p = connect('gremion_platform', { max: 1 })
    try {
      await p.unsafe(`GRANT USAGE ON SCHEMA plt TO ${VICTIM}; GRANT SELECT ON plt.provisioning_step TO ${VICTIM}`)
      const before = await row()
      await expect(ensureEnablementReader({ ...deps(), role: VICTIM })).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringMatching(/holds privileges beyond the enablement reads.*plt\.provisioning_step/) })
      expect(await row()).toEqual(before)
      expect(before.lim).toBe(33)
      expect(before.cfg).toBeNull()
    } finally {
      await p.unsafe(`DROP OWNED BY ${VICTIM}`).catch(() => {})
      await p.end()
      await admin.unsafe(`DROP ROLE IF EXISTS ${VICTIM}`)
    }
  })

  it('a mistyped role whose grants live ONLY in another (tenant) database keeps its password, limit and settings: refused BEFORE any ALTER, naming that database', async () => {
    const VICTIM = 't044b_victim_tenant_reader'
    const TENANT_DB = 't044b_victim_tenant_db'
    await admin.unsafe(`DROP DATABASE IF EXISTS ${TENANT_DB} WITH (FORCE)`)
    await admin.unsafe(`DROP ROLE IF EXISTS ${VICTIM}`)
    await admin.unsafe(`CREATE ROLE ${VICTIM} LOGIN PASSWORD 'old-victim-password-0123456789' CONNECTION LIMIT 33`)
    await admin.unsafe(`CREATE DATABASE ${TENANT_DB}`)
    const row = async () => (await admin<{ p: string; lim: number; cfg: string[] | null }[]>`SELECT a.rolpassword AS p, r.rolconnlimit AS lim, r.rolconfig AS cfg FROM pg_authid a JOIN pg_roles r ON r.oid = a.oid WHERE a.rolname = ${VICTIM}`)[0]!
    const t = connect(TENANT_DB, { max: 1 })
    try {
      await t.unsafe(`CREATE TABLE public.t044b_tenant_rows (a int); GRANT SELECT ON public.t044b_tenant_rows TO ${VICTIM}`)
      const before = await row()
      await expect(ensureEnablementReader({ ...deps(), role: VICTIM })).rejects.toMatchObject({
        code: 'PRECONDITION',
        message: expect.stringMatching(new RegExp(`holds privileges beyond the enablement reads in ${TENANT_DB}.*t044b_tenant_rows`)),
      })
      expect(await row()).toEqual(before)
      expect(before.lim).toBe(33)
      expect(before.cfg).toBeNull()
    } finally {
      await t.end()
      await admin.unsafe(`DROP DATABASE IF EXISTS ${TENANT_DB} WITH (FORCE)`)
      const p = connect('gremion_platform', { max: 1 })
      await p.unsafe(`DROP OWNED BY ${VICTIM}`).catch(() => {})
      await p.end()
      await admin.unsafe(`DROP ROLE IF EXISTS ${VICTIM}`)
    }
  })

  it('a PUBLIC grant on a table the role must not read is caught by the post-condition on a freshly created role (POSTCONDITION)', async () => {
    const FRESH = 't044b_fresh_reader'
    await admin.unsafe(`DROP ROLE IF EXISTS ${FRESH}`)
    const p = connect('gremion_platform', { max: 1 })
    try {
      await p.unsafe('GRANT SELECT ON plt.provisioning_step TO PUBLIC')
      await expect(ensureEnablementReader({ ...deps(), role: FRESH })).rejects.toMatchObject({ code: 'POSTCONDITION', message: expect.stringMatching(/plt\.provisioning_step/) })
    } finally {
      await p.unsafe('REVOKE SELECT ON plt.provisioning_step FROM PUBLIC')
      await p.unsafe(`DROP OWNED BY ${FRESH}`).catch(() => {})
      await p.end()
      await admin.unsafe(`DROP ROLE IF EXISTS ${FRESH}`)
    }
  })

  it('a missing table or column is a PRECONDITION naming it, before the role is created', async () => {
    const lonely = 't044b_lonely_reader'
    const p = connect('gremion_platform', { max: 1 })
    try {
      await p.unsafe('ALTER TABLE plt.module RENAME COLUMN module_key TO module_key_old')
      await expect(ensureEnablementReader({ ...deps(), role: lonely })).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringMatching(/plt\.module\.module_key/) })
      expect((await admin`SELECT 1 FROM pg_roles WHERE rolname = ${lonely}`).length).toBe(0)
    } finally {
      await p.unsafe('ALTER TABLE plt.module RENAME COLUMN module_key_old TO module_key')
      await p.end()
    }
  })
})
