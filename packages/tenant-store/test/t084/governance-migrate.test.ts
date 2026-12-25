// The governance-migrate one-shot on the scratch server (it plays the governance server and also holds a made-up
// control registry). A customer database that has 0001 is upgraded with a small expand file 0002: the dump is taken
// first, a second run changes and dumps nothing, an active customer without a database fails, and a customer whose
// apply fails does not keep the one after it from being migrated.
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Sql } from '@gremion/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dumpTools } from '../../src/dump/cli.js'
import { runCli } from '../../src/governance-migrate/cli.js'
import {
  dropGovernanceDatabase,
  ensureGovernanceDatabase,
  governanceDbName,
  migrateGovernanceDatabase,
} from '../../src/lifecycle/governance.js'
import type { ModuleServer } from '../../src/lifecycle/types.js'
import { admin as openAdmin, adminOn, dbUrlFor, genPassword, state, uuidv7 } from '../harness/t084.js'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
const SHIPPED_DIR = join(REPO, 'services', 'governance', 'migrations')
const FIRST = '0001_gov_setup.sql'
const SECOND = '0002_t084_expand.sql'
const SECOND_SQL = `-- gremion:phase expand
CREATE TABLE gov.t084_expand (customer_id uuid NOT NULL, note text);
ALTER TABLE gov.t084_expand ENABLE ROW LEVEL SECURITY;
ALTER TABLE gov.t084_expand FORCE ROW LEVEL SECURITY;
`
const CONTROL_DB = 't084_gov_migrate_control'
const RELEASE = 'dist-t084-next'
const SCRATCH = fileURLToPath(new URL('../../../../.scratch/gov-migrate-t084/', import.meta.url))

describe('governance-migrate over a database that has 0001', () => {
  let a: Sql
  let control: Sql
  const pools: Sql[] = []
  const X = uuidv7()
  const Y = uuidv7()
  // the run goes through the customers by id: the broken one is met before the good one
  const [BROKEN, AFTER] = [uuidv7(), uuidv7()].sort() as [string, string]
  let firstDir: string
  let root: string
  let dumpDir: string
  let adminFile: string
  let nextDir: string
  const server = (): ModuleServer => ({
    admin: a,
    open: (d, o) => {
      const p = adminOn(d, o?.role ? { role: o.role } : {})
      pools.push(p)
      return p
    },
  })

  /** A migrations directory holding these files and their manifest. */
  function migrationsDir(name: string, files: Record<string, Buffer>): string {
    const dir = join(root, name)
    mkdirSync(dir)
    const manifest: Record<string, string> = {}
    for (const [file, bytes] of Object.entries(files)) {
      writeFileSync(join(dir, file), bytes)
      manifest[file] = createHash('sha256').update(bytes).digest('hex')
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
    return dir
  }

  const events = (): Record<string, unknown>[] => {
    const f = join(dumpDir, 'ledger.jsonl')
    return existsSync(f)
      ? readFileSync(f, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : []
  }

  const ledgerOf = async (customer: string): Promise<string[]> => {
    const db = adminOn(governanceDbName(customer))
    try {
      const rows = await db<{ filename: string }[]>`SELECT filename FROM gov.schema_migration ORDER BY filename`
      return rows.map((r) => r.filename)
    } finally {
      await db.end({ timeout: 5 })
    }
  }

  async function run(): Promise<{ code: number; out: string; err: string }> {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli(
      [],
      {
        GOVERNANCE_PG_ADMIN_FILE: adminFile,
        GOVERNANCE_MIGRATE_CONTROL_DB_URL: dbUrlFor(CONTROL_DB),
        GREMION_RELEASE_REF: RELEASE,
        GREMION_MIGRATION_DUMP_DIR: dumpDir,
      },
      { out: (l) => out.push(l), err: (l) => err.push(l) },
      // the temporary directory with 0002, and the dump program of the harness container
      { options: { dir: nextDir, tools: dumpTools(new URL(dbUrlFor('postgres')), state().container) } },
    )
    return { code, out: out.join('\n'), err: err.join('\n') }
  }

  beforeAll(async () => {
    mkdirSync(SCRATCH, { recursive: true })
    root = mkdtempSync(join(SCRATCH, 'run-'))
    dumpDir = join(root, 'dumps')
    mkdirSync(dumpDir, { mode: 0o700 })
    chmodSync(dumpDir, 0o700)
    adminFile = join(root, 'governance_pg_admin')
    writeFileSync(adminFile, `${dbUrlFor('postgres')}\n`, { mode: 0o600 })
    const firstBytes = readFileSync(join(SHIPPED_DIR, FIRST))
    firstDir = migrationsDir('has-0001', { [FIRST]: firstBytes })
    nextDir = migrationsDir('ships-0002', { [FIRST]: firstBytes, [SECOND]: Buffer.from(SECOND_SQL) })

    a = openAdmin(4)
    await ensureGovernanceDatabase(server(), X, genPassword())
    await migrateGovernanceDatabase(server(), X, { dir: firstDir, releaseRef: 'dist-t084-first', log: () => {} })

    await a.unsafe(`DROP DATABASE IF EXISTS ${CONTROL_DB} WITH (FORCE)`)
    await a.unsafe(`CREATE DATABASE ${CONTROL_DB}`)
    control = adminOn(CONTROL_DB)
    await control`CREATE TABLE public.tenant (id uuid PRIMARY KEY, status text NOT NULL)`
    await control`INSERT INTO public.tenant (id, status) VALUES (${X}, 'active')`
  })

  afterAll(async () => {
    await control?.end({ timeout: 5 }).catch(() => {})
    await Promise.all(pools.map((p) => p.end({ timeout: 5 }).catch(() => {})))
    try {
      for (const customer of [X, BROKEN, AFTER]) await dropGovernanceDatabase(server(), customer)
      await a.unsafe(`DROP DATABASE IF EXISTS ${CONTROL_DB} WITH (FORCE)`)
    } catch (e) {
      console.error('[t084] drop failed', e)
    }
    await a?.end({ timeout: 5 }).catch(() => {})
    if (root) rmSync(root, { recursive: true, force: true })
  })

  it('applies 0002 after taking the dump, with one ledger line naming the server and its admin user', async () => {
    expect(await ledgerOf(X)).toEqual([FIRST])
    const r = await run()
    expect(r.code, r.err).toBe(0)
    expect(r.out).toMatch(new RegExp(`^MIGRATE-RESULT customer=${X} applied=1 already=1`, 'm'))
    expect(await ledgerOf(X)).toEqual([FIRST, SECOND])
    const lines = events()
    expect(lines).toEqual([
      expect.objectContaining({
        event: 'created',
        release: RELEASE,
        database: governanceDbName(X),
        scope: 'customer',
        customer_id: X,
        module_id: 'governance',
        pg_service: 'governance-postgres',
        pg_user: state().user,
      }),
    ])
    expect(existsSync(join(dumpDir, String(lines[0]?.file)))).toBe(true)
  })

  it('a second run applies nothing and dumps nothing', async () => {
    const r = await run()
    expect(r.code, r.err).toBe(0)
    expect(r.out).toMatch(new RegExp(`^MIGRATE-RESULT customer=${X} applied=0 already=2`, 'm'))
    expect(events()).toHaveLength(1)
  })

  it('an active customer without a database fails, and the others are still reported', async () => {
    await control`INSERT INTO public.tenant (id, status) VALUES (${Y}, 'active')`
    const r = await run()
    expect(r.code).toBe(1)
    expect(r.err).toMatch(new RegExp(`^MIGRATE-FAILED customer=${Y} `, 'm'))
    expect(r.out).toMatch(new RegExp(`^MIGRATE-RESULT customer=${X} applied=0 already=2`, 'm'))
    expect(r.out).toMatch(/^MIGRATE-SUMMARY migrated=1 skipped=0 failed=1$/m)
    expect((await a`SELECT 1 FROM pg_catalog.pg_database WHERE datname = ${governanceDbName(Y)}`).length).toBe(0)
  })

  it('a failing apply is reported after its dump, and the customer after it is migrated', async () => {
    for (const customer of [BROKEN, AFTER]) {
      await ensureGovernanceDatabase(server(), customer, genPassword())
      await migrateGovernanceDatabase(server(), customer, { dir: firstDir, releaseRef: 'dist-t084-first', log: () => {} })
      await control`INSERT INTO public.tenant (id, status) VALUES (${customer}, 'active')`
    }
    // 0002 creates this table, so its apply fails on this one database
    const db = adminOn(governanceDbName(BROKEN))
    try {
      await db.unsafe('CREATE TABLE gov.t084_expand (made_up int)')
    } finally {
      await db.end({ timeout: 5 })
    }
    const r = await run()
    expect(r.code).toBe(1)
    expect(r.err).toMatch(new RegExp(`^MIGRATE-FAILED customer=${BROKEN} .*${SECOND} failed and was rolled back`, 'm'))
    expect(r.out).toMatch(new RegExp(`^MIGRATE-RESULT customer=${AFTER} applied=1 already=1`, 'm'))
    expect(r.out).toMatch(/^MIGRATE-SUMMARY migrated=2 skipped=0 failed=2$/m)
    expect(await ledgerOf(BROKEN)).toEqual([FIRST])
    expect(await ledgerOf(AFTER)).toEqual([FIRST, SECOND])
    expect(events().map((e) => e.database)).toEqual([X, BROKEN, AFTER].map((customer) => governanceDbName(customer)))
  })
})
