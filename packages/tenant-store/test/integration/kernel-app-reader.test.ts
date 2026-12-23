// User management, U3, on the scratch stack: the app role's EXPLICIT access to the kernel model (idt.*).
// The app role is also a member of the owner and so inherits the owner's access to idt
// (kernel.ts, "named deviation until TASK-192"). ensureKernelAppReader grants it what gremion-ui's roster
// access needs on its own, so removing that membership leaves that access as it is: SELECT on twelve tables,
// INSERT and UPDATE on nine of them, DELETE and TRUNCATE nowhere, nothing to PUBLIC. The kernel API uses the
// same role and needs its own grants before the membership is removed.
import { randomBytes } from 'node:crypto'
import type { Sql } from '@gremion/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  dropKernelDatabase,
  ensureKernelAppReader,
  ensureKernelAppReaderFor,
  ensureKernelDatabase,
  KERNEL_APP_INSERT_UPDATE,
  KERNEL_APP_SELECT,
  kernelAppReaderPrivilegeProblems,
  kernelAppReaderProblemsFor,
  kernelDbName,
  kernelRoles,
} from '../../src/lifecycle/index.js'
import type { PurgeServer } from '../../src/lifecycle/index.js'
import { connect, connectAs } from '../harness/db.js'
import { uuidv7 } from '../harness/lifecycle.js'

function kernelServer(): PurgeServer & { close(): Promise<void> } {
  const admin = connect('t020_test_admin', { max: 2 })
  const pools: Sql[] = []
  return {
    admin,
    open(database) {
      const sql = connect(database, { max: 2, connection: { search_path: 'pg_catalog' } })
      pools.push(sql)
      return sql
    },
    login(database, user, password) {
      const sql = connectAs(database, user, password, { connection: { search_path: 'pg_catalog' } })
      pools.push(sql)
      return sql
    },
    async close() {
      await Promise.all([admin, ...pools].map((s) => s.end({ timeout: 5 }).catch(() => {})))
    },
  }
}

const sqlState = (e: unknown) => (e as { code?: string }).code
const code = async (p: PromiseLike<unknown>) => {
  try {
    await p
    return 'ok'
  } catch (e) {
    return sqlState(e)
  }
}

/** every table of the contract except the ones in `skip`, as stubs the owner creates (the real chain's shape is not what is under test) */
const TABLES = [...new Set([...KERNEL_APP_SELECT, ...KERNEL_APP_INSERT_UPDATE])]

describe('ensureKernelAppReader (user management U3: the explicit set of the app role on idt.*)', () => {
  let server: ReturnType<typeof kernelServer>
  const pw = randomBytes(24).toString('base64url')
  const pools: Sql[] = []
  const tenants: string[] = []
  const as = (t: string, user: string) => {
    const s = connectAs(kernelDbName(t), user, pw, { connection: { search_path: 'pg_catalog' }, max: 1 })
    pools.push(s)
    return s
  }

  /** a kernel database with the idt tables of the contract as owner-created stubs */
  async function seed(opts: { skip?: string[]; extra?: string[] } = {}) {
    const T = uuidv7()
    const { owner } = kernelRoles(T)
    await ensureKernelDatabase(server, T, pw)
    tenants.push(T)
    const d = connect(kernelDbName(T), { max: 1 })
    try {
      await d.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE ${owner}`)
        await tx.unsafe('CREATE SCHEMA IF NOT EXISTS idt')
        for (const t of [...TABLES, ...(opts.extra ?? [])]) {
          if (opts.skip?.includes(t)) continue
          await tx.unsafe(`CREATE TABLE idt.${t} (id int PRIMARY KEY, v text)`)
          await tx.unsafe(`INSERT INTO idt.${t} (id, v) VALUES (1, 'a')`)
        }
      })
    } finally {
      await d.end({ timeout: 5 })
    }
    return T
  }
  /** an admin connection on the customer's kernel database, as customer-adapters opens it */
  const adminOn = async (T: string) => await server.open(kernelDbName(T))

  beforeAll(() => {
    server = kernelServer()
  })
  afterAll(async () => {
    for (const t of tenants) await dropKernelDatabase(server, t).catch((e: unknown) => console.error('[kernel-app-reader] teardown', e))
    await Promise.all(pools.map((s) => s.end({ timeout: 5 }).catch(() => {})))
    await server.close()
  })

  it('declares the contract: SELECT on twelve tables, INSERT and UPDATE on nine, a subset', () => {
    expect([...KERNEL_APP_SELECT].sort()).toEqual(
      ['authz_grant', 'body', 'capability', 'database_binding', 'membership', 'org_unit', 'org_unit_kind', 'person', 'role', 'roster_change', 'seat', 'tenure'].sort(),
    )
    expect([...KERNEL_APP_INSERT_UPDATE].sort()).toEqual(['authz_grant', 'body', 'membership', 'org_unit', 'person', 'role', 'roster_change', 'seat', 'tenure'].sort())
    for (const t of KERNEL_APP_INSERT_UPDATE) expect(KERNEL_APP_SELECT).toContain(t)
  })

  it('after ensure the scan returns []; the app holds the explicit set and nothing else', async () => {
    const T = await seed()
    const { app } = kernelRoles(T)
    const db = await adminOn(T)
    // before: the app holds no explicit grant on the idt tables (it only inherits the owner's), and the scan says so
    const before = await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)
    expect(before.length).toBeGreaterThan(0)
    expect(before.join('\n')).toMatch(/idt\.membership: .* lacks .*SELECT/)

    await ensureKernelAppReader(db, kernelDbName(T), app)
    expect(await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)).toEqual([])
    const acl = await db<{ t: string; privs: string[] }[]>`
      SELECT c.relname::text AS t,
             coalesce(array_agg(DISTINCT a.privilege_type::text ORDER BY a.privilege_type::text) FILTER (WHERE a.privilege_type IS NOT NULL), '{}') AS privs
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN LATERAL pg_catalog.aclexplode(c.relacl) a ON a.grantee = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = ${app})
       WHERE n.nspname = 'idt' AND c.relkind = 'r'
       GROUP BY c.relname`
    const privs = new Map(acl.map((r) => [r.t, r.privs]))
    for (const t of KERNEL_APP_SELECT) {
      expect(privs.get(t), t).toEqual(KERNEL_APP_INSERT_UPDATE.includes(t as never) ? ['INSERT', 'SELECT', 'UPDATE'] : ['SELECT'])
    }
    await db.end({ timeout: 5 })
  })

  it('the explicit set is enough for gremion-ui\'s roster access on its own: with the owner membership gone the app role still reads and writes what the roster needs, and still cannot DELETE or TRUNCATE', async () => {
    const T = await seed()
    const { app, owner } = kernelRoles(T)
    const db = await adminOn(T)
    await ensureKernelAppReader(db, kernelDbName(T), app)
    await db.unsafe(`REVOKE ${owner} FROM ${app}`) // what TASK-192 does
    const a = as(T, app)
    expect(await code(a`SELECT count(*)::int FROM idt.person`)).toBe('ok')
    expect(await code(a`SELECT count(*)::int FROM idt.org_unit_kind`)).toBe('ok')
    expect(await code(a`SELECT count(*)::int FROM idt.database_binding`)).toBe('ok')
    expect(await code(a`INSERT INTO idt.membership (id, v) VALUES (2, 'b')`)).toBe('ok')
    expect(await code(a`UPDATE idt.membership SET v = 'c' WHERE id = 2`)).toBe('ok')
    expect(await code(a`INSERT INTO idt.authz_grant (id, v) VALUES (2, 'b')`)).toBe('ok')
    // read-only tables of the contract
    expect(await code(a`INSERT INTO idt.capability (id, v) VALUES (2, 'b')`)).toBe('42501')
    expect(await code(a`UPDATE idt.org_unit_kind SET v = 'x'`)).toBe('42501')
    // never DELETE or TRUNCATE
    expect(await code(a`DELETE FROM idt.membership WHERE id = 2`)).toBe('42501')
    expect(await code(a`TRUNCATE idt.membership`)).toBe('42501')
    expect(await code(a`DELETE FROM idt.person`)).toBe('42501')
    await db.end({ timeout: 5 })
  })

  it('a DELETE granted to the app role makes the scan return exactly that problem; ensure removes it', async () => {
    const T = await seed()
    const { app } = kernelRoles(T)
    const db = await adminOn(T)
    await ensureKernelAppReader(db, kernelDbName(T), app)
    await db.unsafe(`GRANT DELETE ON idt.membership TO ${app}`)
    const problems = await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/idt\.membership: .*DELETE/)
    await ensureKernelAppReader(db, kernelDbName(T), app)
    expect(await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)).toEqual([])
    await db.end({ timeout: 5 })
  })

  it('TRUNCATE for the app, an extra INSERT on a read-only table and any grant to PUBLIC are each reported', async () => {
    const T = await seed()
    const { app } = kernelRoles(T)
    const db = await adminOn(T)
    await ensureKernelAppReader(db, kernelDbName(T), app)
    await db.unsafe(`GRANT TRUNCATE ON idt.tenure TO ${app}; GRANT INSERT ON idt.capability TO ${app}; GRANT SELECT ON idt.person TO PUBLIC`)
    const problems = (await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)).join('\n')
    expect(problems).toMatch(/idt\.tenure: .*TRUNCATE/)
    expect(problems).toMatch(/idt\.capability: .*INSERT/)
    expect(problems).toMatch(/idt\.person: PUBLIC/)
    await ensureKernelAppReader(db, kernelDbName(T), app)
    expect(await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)).toEqual([])
    await db.end({ timeout: 5 })
  })

  it('column grants to the app role or to PUBLIC are reported (the scan reads column ACLs too); ensure clears them with the table REVOKE', async () => {
    const T = await seed()
    const { app } = kernelRoles(T)
    const db = await adminOn(T)
    await ensureKernelAppReader(db, kernelDbName(T), app)
    await db.unsafe(`GRANT UPDATE (v) ON idt.capability TO ${app}; GRANT SELECT (v) ON idt.role TO PUBLIC; GRANT SELECT (v) ON idt.person TO ${app}`)
    const problems = await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)
    const text = problems.join('\n')
    expect(text).toMatch(/idt\.capability: .*column.*UPDATE\(v\)/)
    expect(text).toMatch(/idt\.role: PUBLIC .*column.*SELECT\(v\)/)
    // a column grant is a problem even where the table grant already holds the same privilege
    expect(text).toMatch(/idt\.person: .*column.*SELECT\(v\)/)
    expect(problems).toHaveLength(3)
    await ensureKernelAppReader(db, kernelDbName(T), app)
    expect(await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)).toEqual([])
    // the REVOKE ALL ON TABLE of ensure left no column ACL behind, not even an empty one on a contract table
    const left = await db<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_catalog.pg_attribute at JOIN pg_catalog.pg_class c ON c.oid = at.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'idt' AND at.attnum > 0 AND NOT at.attisdropped AND at.attacl IS NOT NULL`
    expect(left[0]!.n).toBe(0)
    await db.end({ timeout: 5 })
  })

  it('is idempotent: a second call changes no ACL', async () => {
    const T = await seed()
    const { app } = kernelRoles(T)
    const db = await adminOn(T)
    const acls = async () => (await db<{ t: string; acl: string | null }[]>`
      SELECT c.relname::text AS t, c.relacl::text AS acl FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'idt' AND c.relkind = 'r' ORDER BY 1`)
    await ensureKernelAppReader(db, kernelDbName(T), app)
    const first = await acls()
    await ensureKernelAppReader(db, kernelDbName(T), app)
    expect(await acls()).toEqual(first)
    await db.end({ timeout: 5 })
  })

  it('a role that lost SELECT is repaired', async () => {
    const T = await seed()
    const { app, owner } = kernelRoles(T)
    const db = await adminOn(T)
    await ensureKernelAppReader(db, kernelDbName(T), app)
    await db.unsafe(`REVOKE SELECT ON idt.person FROM ${app}`)
    expect((await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)).join('\n')).toMatch(/idt\.person: .* lacks .*SELECT/)
    await ensureKernelAppReader(db, kernelDbName(T), app)
    expect(await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)).toEqual([])
    await db.unsafe(`REVOKE ${owner} FROM ${app}`)
    expect(await code(as(T, app)`SELECT count(*)::int FROM idt.person`)).toBe('ok')
    await db.end({ timeout: 5 })
  })

  it('a table of the contract that does not exist yet is `absent`: no problem by default, a problem when required, and granted once it exists', async () => {
    const T = await seed({ skip: ['roster_change'] })
    const { app, owner } = kernelRoles(T)
    const db = await adminOn(T)
    expect(await ensureKernelAppReader(db, kernelDbName(T), app)).toEqual({ absent: ['roster_change'] })
    expect(await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)).toEqual([])
    expect((await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app, { requirePresent: true })).join('\n')).toMatch(/idt\.roster_change: table is absent/)
    // a later migration creates it; the next ensure (reconcile) grants it
    await db.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE ${owner}`)
      await tx.unsafe('CREATE TABLE idt.roster_change (id int PRIMARY KEY, v text)')
    })
    expect((await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)).join('\n')).toMatch(/idt\.roster_change: .* lacks .*SELECT/)
    expect(await ensureKernelAppReader(db, kernelDbName(T), app)).toEqual({ absent: [] })
    expect(await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app, { requirePresent: true })).toEqual([])
    await db.end({ timeout: 5 })
  })

  it('leaves the tables the contract does not name alone (the kernel API\'s own tables keep what they have)', async () => {
    const T = await seed({ extra: ['outbox'] })
    const { app } = kernelRoles(T)
    const db = await adminOn(T)
    await db.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON idt.outbox TO ${app}`)
    await ensureKernelAppReader(db, kernelDbName(T), app)
    expect(await kernelAppReaderPrivilegeProblems(db, kernelDbName(T), app)).toEqual([])
    const [row] = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_catalog.pg_class c, pg_catalog.aclexplode(c.relacl) a
        WHERE c.oid = 'idt.outbox'::pg_catalog.regclass AND a.grantee = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = ${app}) AND a.privilege_type = 'DELETE'`
    expect(row!.n).toBe(1)
    await db.end({ timeout: 5 })
  })

  it('refuses a connection that is not on the named database, and a role name that is not a plain identifier', async () => {
    const T = await seed()
    const { app } = kernelRoles(T)
    const wrong = await server.open('control')
    await expect(ensureKernelAppReader(wrong, kernelDbName(T), app)).rejects.toThrow(/not t_/)
    await expect(kernelAppReaderPrivilegeProblems(wrong, kernelDbName(T), app)).rejects.toThrow(/not t_/)
    const db = await adminOn(T)
    await expect(ensureKernelAppReader(db, kernelDbName(T), 'app"; DROP ROLE x; --')).rejects.toThrow(/plain identifier/)
    await expect(ensureKernelAppReader(db, kernelDbName(T), 'k_ffffffffffffffffffffffffffffffff_app')).rejects.toThrow(/does not exist/)
    await db.end({ timeout: 5 })
  })

  it('the tenant-id forms (the ones customer-adapters and reconcile call) agree with the connection form', async () => {
    const T = await seed()
    expect((await kernelAppReaderProblemsFor(server, T)).length).toBeGreaterThan(0)
    expect(await ensureKernelAppReaderFor(server, T)).toEqual({ absent: [] })
    expect(await kernelAppReaderProblemsFor(server, T)).toEqual([])
  })

  it('a table of the contract that is missing is RED, not a skip, once roster.source is kernel: the app then reads and writes those tables (user management, U7)', async () => {
    const T = await seed({ skip: ['roster_change'] })
    const { owner } = kernelRoles(T)
    expect(await ensureKernelAppReaderFor(server, T)).toEqual({ absent: ['roster_change'] })
    // the roster is still in the app tables (no flag table yet, then the flag says app): a table the chain has not made yet is no problem
    expect(await kernelAppReaderProblemsFor(server, T)).toEqual([])
    const setFlag = async (sql: string) => {
      const db = await adminOn(T)
      try {
        await db.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE ${owner}`)
          await tx.unsafe(sql)
        })
      } finally {
        await db.end({ timeout: 5 })
      }
    }
    await setFlag("CREATE TABLE public.rollout_flag (key text PRIMARY KEY, value text NOT NULL); INSERT INTO public.rollout_flag (key, value) VALUES ('roster.source', 'app')")
    // the flag is read through the customer's app login
    const appPassword = () => pw
    expect(await kernelAppReaderProblemsFor(server, T, { appPassword })).toEqual([])
    expect((await kernelAppReaderProblemsFor(server, T)).join('\n')).toMatch(/roster\.source was not read/)
    await setFlag("UPDATE public.rollout_flag SET value = 'kernel' WHERE key = 'roster.source'")
    const red = (await kernelAppReaderProblemsFor(server, T, { appPassword })).join('\n')
    expect(red).toMatch(/idt\.roster_change: table is absent/)
    expect(red).not.toMatch(/was not read/)
    // an explicit answer still wins over the flag
    expect(await kernelAppReaderProblemsFor(server, T, { requirePresent: false })).toEqual([])
  })
})
