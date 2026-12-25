// The governance-migrate one-shot, without a database. The database half is test/t084/governance-migrate.test.ts.
//
// The surface these specs use:
//
//   src/governance-migrate/migrate.ts
//     migrateAllGovernance(o): Promise<{ migrated: { customerId, applied, alreadyApplied }[];
//                                        skipped: { customerId, status }[]; failed: { customerId, error }[] }>
//     MigrateAllGovernanceOptions:
//       control (Sql), adminUrl, dir, kernelRoot, releaseRef, dumpDir, log(line), audit(line)
//       seams, each optional, each defaulting to the real thing:
//         openServer(adminUrl): ModuleServer, tools: { exporter, pgDumpMajor() }, dumpFs,
//         migrate (migrateGovernanceDatabase), postCondition (governancePostCondition)
//   src/governance-migrate/cli.ts
//     runCli(argv, env, io, deps?: { openControl?(url): Sql; options?: Partial<MigrateAllGovernanceOptions> }): Promise<number>
//
// The fakes below: the control connection answers every query with all rows (the status is decided in code). The
// server's admin connection answers a query naming pg_database with one row { datname, present, exists, owner } per
// existing database among the query's parameters (every existing one when no parameter names a database).
// The shipped files of the post-condition are those of manifest.json in options.dir.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { runCli } from '../../src/governance-migrate/cli.js'
import { errorLine, migrateAllGovernance, type MigrateAllGovernanceOptions } from '../../src/governance-migrate/migrate.js'
import { takeDump, type DumpFs } from '../../src/dump/take.js'
import { governanceDbName, migrateGovernanceDatabase, type MigrateGovernanceOptions } from '../../src/lifecycle/governance.js'
import type { Exporter, ModuleServer } from '../../src/lifecycle/types.js'
import type { PreApplyContext } from '../../src/runner.js'

const PKG = fileURLToPath(new URL('../../', import.meta.url))
const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
const MIGRATIONS = join(REPO, 'services', 'governance', 'migrations')
const SHIPPED = Object.entries(JSON.parse(readFileSync(join(MIGRATIONS, 'manifest.json'), 'utf8')) as Record<string, string>).map(
  ([filename, sha256]) => ({ filename, sha256 }),
)
const FIRST_FILE = '0001_gov_setup.sql'
const RELEASE = 'dist-v1.2.0'
const ADMIN_URL = 'postgres://gov_admin:not-a-real-password@governance-postgres:5432/postgres'
const CONTROL_URL = 'postgres://reader@control:5432/control'

const SCRATCH = fileURLToPath(new URL('../../../../.scratch/gov-migrate-unit/', import.meta.url))
const made: string[] = []
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})
function freshDir(): string {
  mkdirSync(SCRATCH, { recursive: true })
  const d = mkdtempSync(join(SCRATCH, 'run-'))
  made.push(d)
  return d
}

const customer = (n: number): string => `0192f0c1-2b3c-7d4e-8f00-${String(n).padStart(12, '0')}`
interface Row {
  id: string
  status: string
  /** Whether t_<hex32>__governance exists on the governance server. */
  db: boolean
}

function fakeControl(rows: readonly Row[]) {
  const answer = rows.map((r) => ({ id: r.id, status: r.status, slug: 'made-up-slug' }))
  const sql = (first: unknown) => (Array.isArray(first) && 'raw' in first ? Promise.resolve(answer) : first)
  return Object.assign(sql, { end: async () => {} }) as never
}

function fakeServer(rows: readonly Row[], ended: number[] = []): ModuleServer {
  const existing = rows.filter((r) => r.db).map((r) => governanceDbName(r.id))
  const answer = (query: string, params: unknown[]) => {
    if (!query.includes('pg_database') || query.includes('aclexplode')) return []
    const named = params.flat().filter((v): v is string => typeof v === 'string' && v.startsWith('t_'))
    return (named.length ? named : existing)
      .filter((n) => existing.includes(n))
      .map((datname) => ({ datname, present: true, exists: true, owner: `g_${datname.slice(2, 34)}_owner` }))
  }
  const admin = Object.assign(
    (first: unknown, ...values: unknown[]) =>
      Array.isArray(first) && 'raw' in first ? Promise.resolve(answer(first.join('?'), values)) : first,
    { unsafe: async (q: string, p: unknown[] = []) => answer(q, p), end: async () => void ended.push(1) },
  )
  return {
    admin: admin as never,
    open: () => {
      throw new Error('this spec replaces migrate and postCondition: no database pool is opened')
    },
  }
}

const posixFs: DumpFs = { statDir: () => ({ isDirectory: true, mode: 0o700, uid: 1000 }), freeBytes: () => 10 ** 12, uid: 1000 }

function fakeExporter(database: string) {
  const targets: { service: string; database: string }[] = []
  const exporter: Exporter = {
    async dump(target, file, sink) {
      targets.push({ service: target.service, database: target.database })
      writeFileSync(sink?.fd ?? file, `PGDMP fake dump of ${target.database}`)
    },
    async list() {
      return `;\n; Archive created at 2026-01-01 00:00:00 UTC\n;     dbname: ${database}\n`
    },
  }
  return { exporter, targets }
}

interface WorldOptions {
  /** Customers whose migrate throws. */
  throwing?: string[]
  /** What the post-condition reports for one customer, over the good state. */
  state?: Record<string, { ledger?: { filename: string; sha256: string }[]; unforcedRlsTables?: string[]; currentDatabase?: string }>
  /** The customer whose database the fake exporter describes. */
  dumpOf?: string
}

/** One run: its control rows, its governance server, a dump directory, and recorders behind every seam. */
function world(rows: readonly Row[], o: WorldOptions = {}) {
  const dumpDir = freshDir()
  const lines: string[] = []
  const ended: number[] = []
  const server = fakeServer(rows, ended)
  const calls: { server: ModuleServer; customerId: string; opts: MigrateGovernanceOptions }[] = []
  const dumps = fakeExporter(governanceDbName(o.dumpOf ?? rows[0]!.id))
  const opened: string[] = []
  const options: MigrateAllGovernanceOptions = {
    control: fakeControl(rows),
    adminUrl: ADMIN_URL,
    dir: MIGRATIONS,
    kernelRoot: REPO,
    releaseRef: RELEASE,
    dumpDir,
    log: (l) => lines.push(l),
    audit: (l) => lines.push(l),
    openServer: (url) => {
      opened.push(url)
      return server
    },
    tools: { exporter: dumps.exporter, pgDumpMajor: async () => 18 },
    dumpFs: posixFs,
    migrate: async (s, customerId, opts) => {
      calls.push({ server: s, customerId, opts })
      if (o.throwing?.includes(customerId)) throw new Error('made-up migration failure')
      return { applied: [FIRST_FILE], alreadyApplied: 0 }
    },
    postCondition: async (_s, customerId) => ({
      binding: null,
      ledger: SHIPPED,
      unforcedRlsTables: [],
      connectGrantees: [],
      currentDatabase: governanceDbName(customerId),
      ...o.state?.[customerId],
    }),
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
  return { options, dumpDir, lines, server, calls, dumps, opened, ended, events }
}

const ids = (list: { customerId: string }[]): string[] => list.map((x) => x.customerId).sort()

describe('which customers are migrated', () => {
  const rows: Row[] = [
    { id: customer(1), status: 'active', db: true },
    { id: customer(2), status: 'suspended', db: true },
    { id: customer(3), status: 'provisioning', db: true },
    { id: customer(4), status: 'active', db: false },
    { id: customer(5), status: 'suspended', db: false },
    { id: customer(6), status: 'provisioning', db: false },
    { id: customer(7), status: 'deleting', db: true },
    { id: customer(8), status: 'deleted', db: true },
  ]

  it('migrates active, suspended and provisioning, fails an active one without a database, skips the rest and logs them', async () => {
    const w = world(rows)
    const out = await migrateAllGovernance(w.options)
    expect(ids(out.migrated)).toEqual([customer(1), customer(2), customer(3)])
    expect(ids(out.failed)).toEqual([customer(4)])
    expect(ids(out.skipped)).toEqual([customer(5), customer(6), customer(7), customer(8)])
    expect(w.calls.map((c) => c.customerId).sort()).toEqual([customer(1), customer(2), customer(3)])
    expect(w.opened).toEqual([ADMIN_URL])
    const said = w.lines.join('\n')
    expect(said).toContain(customer(5))
    expect(said).toContain(customer(6))
    expect(said).not.toContain('made-up-slug')
    // no preApply was run by the fake, so the program itself took no dump
    expect(w.dumps.targets).toEqual([])
  })

  it('hands each migration the server, the migrations directory, the release and a preApply', async () => {
    const w = world([{ id: customer(1), status: 'active', db: true }])
    const out = await migrateAllGovernance(w.options)
    expect(out.migrated).toEqual([{ customerId: customer(1), applied: [FIRST_FILE], alreadyApplied: 0 }])
    expect(w.calls).toHaveLength(1)
    expect(w.calls[0]?.server).toBe(w.server)
    expect(w.calls[0]?.opts).toMatchObject({ dir: MIGRATIONS, releaseRef: RELEASE })
    expect(typeof w.calls[0]?.opts.preApply).toBe('function')
  })

  it('goes on past a failing customer and reports it', async () => {
    const all: Row[] = [1, 2, 3].map((n) => ({ id: customer(n), status: 'active', db: true }))
    const w = world(all, { throwing: [customer(2)] })
    const out = await migrateAllGovernance(w.options)
    expect(ids(out.migrated)).toEqual([customer(1), customer(3)])
    expect(out.failed).toEqual([{ customerId: customer(2), error: expect.stringContaining('made-up migration failure') }])
  })

  it('names the customer on every line of the runner, and a failure at once', async () => {
    const all: Row[] = [1, 2].map((n) => ({ id: customer(n), status: 'active', db: true }))
    const w = world(all)
    const seenBySecond: string[] = []
    await migrateAllGovernance({
      ...w.options,
      migrate: async (_s, customerId, opts) => {
        if (customerId === customer(2)) seenBySecond.push(...w.lines)
        opts.log?.('waiting for the migration lock')
        throw new Error('made-up migration failure')
      },
    })
    expect(w.lines).toContain(`customer=${customer(1)} waiting for the migration lock`)
    expect(w.lines).toContain(`customer=${customer(2)} waiting for the migration lock`)
    expect(seenBySecond).toContain(`failed customer=${customer(1)}: made-up migration failure`)
  })

  it('reports the reason a migration keeps in its cause, on one line', async () => {
    const w = world([{ id: customer(1), status: 'active', db: true }])
    const out = await migrateAllGovernance({
      ...w.options,
      migrate: async () => {
        throw new Error('made-up refusal', { cause: new Error('made-up reason\nsecond line') })
      },
    })
    expect(out.failed).toEqual([{ customerId: customer(1), error: 'made-up refusal: made-up reason second line' }])
  })

  it('closes the admin connection it opened, also when a customer failed', async () => {
    const w = world([{ id: customer(1), status: 'active', db: true }], { throwing: [customer(1)] })
    await migrateAllGovernance(w.options)
    expect(w.ended).toEqual([1])
  })

  it.each([
    ['the ledger lacks a shipped file', { ledger: [] }],
    ['the ledger lists a file that is not shipped', { ledger: [...SHIPPED, { filename: '0099_extra.sql', sha256: 'a'.repeat(64) }] }],
    ['the ledger holds another hash', { ledger: SHIPPED.map((r) => ({ ...r, sha256: 'b'.repeat(64) })) }],
    ['a table lacks forced row protection', { unforcedRlsTables: ['made_up_table'] }],
    ['the connection sits on another database', { currentDatabase: 'postgres' }],
  ])('fails the customer after an apply when %s', async (_what, bad) => {
    const all: Row[] = [1, 2].map((n) => ({ id: customer(n), status: 'active', db: true }))
    const w = world(all, { state: { [customer(1)]: bad } })
    const out = await migrateAllGovernance(w.options)
    expect(ids(out.failed)).toEqual([customer(1)])
    expect(ids(out.migrated)).toEqual([customer(2)])
  })
})

describe('the shipped files', () => {
  it('are those of the manifest in the migrations directory given, not of the repository', async () => {
    const dir = freshDir()
    const files: Record<string, Buffer> = {
      [FIRST_FILE]: readFileSync(join(MIGRATIONS, FIRST_FILE)),
      '0002_made_up.sql': Buffer.from('-- gremion:phase expand\nSELECT 1;\n'),
    }
    const manifest: Record<string, string> = {}
    for (const [file, bytes] of Object.entries(files)) {
      writeFileSync(join(dir, file), bytes)
      manifest[file] = createHash('sha256').update(bytes).digest('hex')
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
    const ledger = Object.entries(manifest).map(([filename, sha256]) => ({ filename, sha256 }))
    const all: Row[] = [1, 2].map((n) => ({ id: customer(n), status: 'active', db: true }))
    // customer 1 holds the directory's two files, customer 2 only what the repository ships
    const w = world(all, { state: { [customer(1)]: { ledger } } })
    const out = await migrateAllGovernance({ ...w.options, dir })
    expect(ids(out.migrated)).toEqual([customer(1)])
    expect(ids(out.failed)).toEqual([customer(2)])
  })
})

describe('the preApply each migration gets', () => {
  const ID = customer(1)
  const DB = governanceDbName(ID)

  /** Runs the program for one customer and returns the preApply it handed to the migration. */
  async function handed(status = 'active') {
    const w = world([{ id: ID, status, db: true }])
    await migrateAllGovernance(w.options)
    return { w, preApply: w.calls[0]!.opts.preApply! }
  }
  const ctx = (applied: string[]): PreApplyContext => ({
    sql: (async () => [{ db: DB, major: 18, bytes: '1000' }]) as never,
    dir: MIGRATIONS,
    applied,
    pending: ['0002_made_up.sql'],
  })

  it.each(['active', 'suspended', 'provisioning'])('%s: takes one dump whose ledger line names the governance server and its admin user', async (status) => {
    const { w, preApply } = await handed(status)
    const run = ctx([FIRST_FILE])
    await preApply('0002_made_up.sql', run)
    await preApply('0003_made_up.sql', run)
    expect(w.dumps.targets).toEqual([{ service: 'governance-postgres', database: DB }])
    expect(w.events()).toEqual([
      expect.objectContaining({
        event: 'created',
        release: RELEASE,
        database: DB,
        scope: 'customer',
        customer_id: ID,
        module_id: 'governance',
        pg_service: 'governance-postgres',
        pg_user: 'gov_admin',
      }),
    ])
    expect(w.lines.some((l) => l.startsWith('premigration-dump created '))).toBe(true)
  })

  it('checks the chain before the dump: a refused chain takes none', async () => {
    const { w, preApply } = await handed()
    await expect((async () => preApply('0002_made_up.sql', ctx(['0001_renamed_away.sql'])))()).rejects.toThrow(/LEDGER_NAME_NOT_IN_CHAIN/)
    expect(w.dumps.targets).toEqual([])
    expect(w.events()).toEqual([])
  })

  it('reuses the live dump of the same release and database that the host program took', async () => {
    const { w, preApply } = await handed()
    const host = fakeExporter(DB)
    await takeDump({
      dir: w.dumpDir,
      release: RELEASE,
      database: DB,
      scope: 'customer',
      customerId: ID,
      moduleId: 'governance',
      service: 'governance-postgres',
      pgUser: 'gov_admin',
      exporter: host.exporter,
      probe: { serverMajor: async () => 18, pgDumpMajor: async () => 18, databaseBytes: async () => 1000 },
      fs: posixFs,
      audit: () => {},
    })
    await preApply('0002_made_up.sql', ctx([FIRST_FILE]))
    expect(w.dumps.targets).toEqual([])
    expect(w.events()).toHaveLength(1)
  })
})

describe('migrateGovernanceDatabase preApply', () => {
  it('is passed to the runner: it is called with the first pending file and a refusal stops the run', async () => {
    const id = customer(1)
    const database = governanceDbName(id)
    const owner = `g_${id.replaceAll('-', '')}_owner`
    const statements: string[] = []
    const answer = (q: string): unknown[] => {
      if (q.includes('current_user AS usr')) return [{ db: database, usr: owner }]
      if (q.includes('pg_backend_pid() AS pid')) return [{ pid: 7 }]
      if (/pg_try_advisory_lock|pg_advisory_unlock|pg_locks/.test(q)) return [{ ok: true }]
      if (q.includes('to_regclass')) return [{ present: false }]
      return []
    }
    const sql = ((s: TemplateStringsArray) => Promise.resolve(Object.assign(answer(s.join('?')), { state: { pid: 7 } }))) as unknown as Record<string, unknown>
    sql.unsafe = async (text: string) => {
      statements.push(text)
      if (text === 'SHOW pool_mode') throw Object.assign(new Error('unrecognized configuration parameter "pool_mode"'), { code: '42704' })
      return []
    }
    sql.reserve = async () => sql
    sql.release = () => {}
    sql.end = async () => {}
    sql.options = { max: 2 }
    const server: ModuleServer = { admin: sql as never, open: () => sql as never }
    const seen: string[] = []
    const run = migrateGovernanceDatabase(server, id, {
      dir: MIGRATIONS,
      releaseRef: RELEASE,
      log: () => {},
      preApply: (file) => {
        seen.push(file)
        throw new Error('made-up refusal')
      },
    })
    await expect(run).rejects.toMatchObject({ code: 'PRE_APPLY_FAILED' })
    expect(seen).toEqual([FIRST_FILE])
    expect(statements.filter((s) => s === 'BEGIN')).toEqual([])
  })
})

describe('the command line', () => {
  const rows: Row[] = [
    { id: customer(1), status: 'active', db: true },
    { id: customer(2), status: 'suspended', db: false },
  ]

  /** runCli over the fakes of one world, with a complete environment unless a variable is overridden. */
  function cli(list: readonly Row[], o: WorldOptions & { env?: Record<string, string | undefined>; adminUrl?: string; argv?: string[] } = {}) {
    const w = world(list, o)
    const adminFile = join(freshDir(), 'governance_pg_admin')
    writeFileSync(adminFile, `${o.adminUrl ?? ADMIN_URL}\n`)
    const controls: string[] = []
    const out: string[] = []
    const err: string[] = []
    const env = {
      GOVERNANCE_PG_ADMIN_FILE: adminFile,
      GOVERNANCE_MIGRATE_CONTROL_DB_URL: CONTROL_URL,
      GREMION_RELEASE_REF: RELEASE,
      GREMION_MIGRATION_DUMP_DIR: w.dumpDir,
      ...o.env,
    }
    const { openServer, tools, dumpFs, migrate, postCondition } = w.options
    const run = () =>
      runCli(
        o.argv ?? [],
        env,
        { out: (l) => out.push(l), err: (l) => err.push(l) },
        {
          openControl: (url) => {
            controls.push(url)
            return fakeControl(list)
          },
          options: { openServer, tools, dumpFs, migrate, postCondition },
        },
      )
    return { w, out, err, controls, run }
  }

  it('reads the environment and the admin file, applies the shipped directory, prints results and exits 0', async () => {
    const c = cli(rows)
    expect(await c.run()).toBe(0)
    expect(c.controls).toEqual([CONTROL_URL])
    expect(c.w.opened).toEqual([ADMIN_URL])
    expect(c.w.calls).toHaveLength(1)
    expect(resolve(c.w.calls[0]!.opts.dir)).toBe(resolve(MIGRATIONS))
    expect(c.w.calls[0]?.opts.releaseRef).toBe(RELEASE)
    const said = c.out.join('\n')
    expect(said).toMatch(new RegExp(`^MIGRATE-RESULT customer=${customer(1)} applied=1 already=0`, 'm'))
    expect(said).toMatch(new RegExp(`^MIGRATE-SKIPPED customer=${customer(2)}`, 'm'))
    expect(said).toMatch(/^MIGRATE-SUMMARY migrated=1 skipped=1 failed=0$/m)
    expect([...c.out, ...c.err].join('\n')).not.toMatch(/made-up-slug|not-a-real-password/)
  })

  it('exits 1 when any customer failed and names it', async () => {
    const two: Row[] = [1, 2].map((n) => ({ id: customer(n), status: 'active', db: true }))
    const c = cli(two, { throwing: [customer(1)] })
    expect(await c.run()).toBe(1)
    expect(c.err.join('\n')).toMatch(new RegExp(`^MIGRATE-FAILED customer=${customer(1)} .*made-up migration failure`, 'm'))
    expect(c.out.join('\n')).toMatch(new RegExp(`^MIGRATE-RESULT customer=${customer(2)} `, 'm'))
    expect(c.out.join('\n')).toMatch(/^MIGRATE-SUMMARY migrated=1 skipped=0 failed=1$/m)
  })

  it.each(['GOVERNANCE_PG_ADMIN_FILE', 'GOVERNANCE_MIGRATE_CONTROL_DB_URL', 'GREMION_RELEASE_REF', 'GREMION_MIGRATION_DUMP_DIR'])(
    'exits 2 and connects nothing when %s is missing',
    async (name) => {
      const c = cli(rows, { env: { [name]: undefined } })
      expect(await c.run()).toBe(2)
      expect(c.err.join('\n')).toContain(name)
      expect(c.controls).toEqual([])
      expect(c.w.opened).toEqual([])
    },
  )

  it('takes no arguments: any argument is a usage error and connects nothing', async () => {
    const c = cli(rows, { argv: ['--admin-url', ADMIN_URL] })
    expect(await c.run()).toBe(2)
    expect(c.controls).toEqual([])
    expect(c.w.opened).toEqual([])
    expect([...c.out, ...c.err].join('\n')).not.toContain('not-a-real-password')
  })

  it.each([
    ['a pooler host name', 'postgres://gov_admin:not-a-real-password@pgbouncer:5432/postgres'],
    ['the pooler port', 'postgres://gov_admin:not-a-real-password@governance-postgres:6432/postgres'],
  ])('refuses %s in the admin file and connects nothing', async (_what, adminUrl) => {
    const c = cli(rows, { adminUrl })
    expect(await c.run()).not.toBe(0)
    expect(c.controls).toEqual([])
    expect(c.w.opened).toEqual([])
    expect(c.err.join('\n')).toMatch(/pooler/i)
    expect([...c.out, ...c.err].join('\n')).not.toContain('not-a-real-password')
  })

  it('refuses an admin file that cannot be read and connects nothing', async () => {
    const c = cli(rows, { env: { GOVERNANCE_PG_ADMIN_FILE: join(SCRATCH, 'no-such-file') } })
    expect(await c.run()).not.toBe(0)
    expect(c.controls).toEqual([])
    expect(c.w.opened).toEqual([])
  })

  it('refuses an admin file that holds no postgres URL without repeating its content', async () => {
    for (const content of ['not-a-real-password is all it holds', 'https://gov_admin:not-a-real-password@governance-postgres/']) {
      const c = cli(rows, { adminUrl: content })
      expect(await c.run()).toBe(2)
      expect(c.controls).toEqual([])
      expect(c.w.opened).toEqual([])
      expect(c.err.join('\n')).toContain('GOVERNANCE_PG_ADMIN_FILE')
      expect([...c.out, ...c.err].join('\n')).not.toContain('not-a-real-password')
    }
  })

  it('names only the reason when the admin file cannot be read, not what the variable holds', async () => {
    const c = cli(rows, { env: { GOVERNANCE_PG_ADMIN_FILE: 'postgres://gov_admin:not-a-real-password@governance-postgres/postgres' } })
    expect(await c.run()).toBe(2)
    expect(c.err.join('\n')).toContain('GOVERNANCE_PG_ADMIN_FILE cannot be read: ENOENT')
    expect([...c.out, ...c.err].join('\n')).not.toContain('not-a-real-password')
  })

  it('an error without a message is reported by its code, then by its name', () => {
    expect(errorLine(Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }))).toBe('ECONNREFUSED')
    expect(errorLine(new AggregateError([]))).toBe('AggregateError')
  })

  it('exits 1 with one line when the control database cannot be read, and closes that connection', async () => {
    const c = cli(rows)
    const err: string[] = []
    let ended = 0
    const failing = Object.assign(() => Promise.reject(new Error('made-up outage\nsecond line')), { end: async () => void ended++ })
    const file = join(freshDir(), 'governance_pg_admin')
    writeFileSync(file, ADMIN_URL)
    const code = await runCli(
      [],
      { GOVERNANCE_PG_ADMIN_FILE: file, GOVERNANCE_MIGRATE_CONTROL_DB_URL: CONTROL_URL, GREMION_RELEASE_REF: RELEASE, GREMION_MIGRATION_DUMP_DIR: c.w.dumpDir },
      { out: () => {}, err: (l) => err.push(l) },
      { openControl: () => failing as never, options: { openServer: c.w.options.openServer! } },
    )
    expect(code).toBe(1)
    expect(err).toEqual(['made-up outage second line'])
    expect(ended).toBe(1)
    expect(c.w.opened).toEqual([])
  })

  it('runs as a program: with no variables it exits 2 and names one', () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/governance-migrate/cli.ts'], {
      cwd: PKG,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      timeout: 60_000,
    })
    expect(r.status, r.stderr).toBe(2)
    expect(r.stderr).toContain('GOVERNANCE_PG_ADMIN_FILE')
  }, 90_000)
})
