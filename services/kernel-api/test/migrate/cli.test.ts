// `kernel-api migrate --customer <id>` through the real runner over a scripted connection (the seams: openControl,
// openSql, tools, dumpFs): the customer's own status decides about the pre-migration dump, and --retire-dump settles
// the dump of its run, or names one an earlier run left.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { KERNEL_API_MIGRATION_DIRS } from '../../src/migrate/chain.ts'
import { runMigrateCli } from '../../src/migrate/cli.ts'
import { migrateKernelDb, type MigrateOptions } from '../../src/migrate/migrate.ts'

const SERVICE_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const DIRS = KERNEL_API_MIGRATION_DIRS.map((d) => join(SERVICE_ROOT, d))
const roots = { dirs: DIRS, kernelRoot: join(SERVICE_ROOT, '..', '..') }
const CUSTOMER = '0192f0c1-2b3c-7d4e-8f00-112233445566'
const HEX = CUSTOMER.replaceAll('-', '')
const DATABASE = `t_${HEX}__kernel`
/** Every file the chain ships, as a ledger holds it after a full run. */
const CHAIN = DIRS.flatMap((d) =>
  Object.entries(JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8')) as Record<string, string>).map(([filename, sha256]) => ({ filename, sha256 })),
)

/** A connection that answers what a migration run asks; `current`: the ledger already holds the whole chain. */
function scriptedDb(current: boolean) {
  let ledger = current
  const answer = (q: string): unknown[] => {
    if (q.includes('pg_database_size')) return [{ db: DATABASE, major: 17, bytes: '1000' }]
    if (q.includes('current_database() AS db')) return [{ db: DATABASE }]
    if (q.includes('pg_backend_pid() AS pid')) return [{ pid: 7 }]
    if (/pg_locks|pg_try_advisory_lock|pg_advisory_unlock/.test(q)) return [{ ok: true }]
    if (q.includes('to_regclass')) return [{ present: ledger }]
    if (q.includes('to_regnamespace')) return [{ present: true }]
    if (q.includes('pg_attribute')) return ['phase', 'release_ref', 'contract_after'].map((attname) => ({ attname }))
    if (q.includes('current_user AS who')) return [{ who: `k_${HEX}_owner` }]
    if (q.includes('pg_current_xact_id')) return [{ xid: '1' }]
    if (/^SELECT (m\.)?filename, /.test(q)) return CHAIN
    if (q.includes('FROM idt.database_binding')) return [{ customer_id: CUSTOMER, context_code: 'idt' }]
    return []
  }
  const sql = ((s: TemplateStringsArray) => Promise.resolve(Object.assign(answer(s.join('?')), { state: { pid: 7 } }))) as unknown as Record<string, unknown>
  sql.unsafe = async (text: string) => {
    if (text === 'SHOW pool_mode') throw Object.assign(new Error('unrecognized configuration parameter "pool_mode"'), { code: '42704' })
    if (text === 'COMMIT') ledger = true
    return answer(text)
  }
  sql.begin = async (a: unknown, b?: unknown) => ((typeof a === 'function' ? a : b) as (tx: unknown) => Promise<unknown>)(sql)
  sql.reserve = async () => sql
  sql.release = () => {}
  sql.end = async () => {}
  sql.options = { max: 2 }
  return sql as never
}

const made: string[] = []
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** One customer's run: its control row, its database, a scratch dump directory and a fake exporter. */
function world(o: { status?: string; current?: boolean } = {}) {
  const dumpDir = mkdtempSync(join(tmpdir(), 'migrate-cli-'))
  made.push(dumpDir)
  const dumps: string[] = []
  const lines: string[] = []
  const control = Object.assign(async () => [{ id: CUSTOMER, slug: 'alpha-rat', status: o.status ?? 'active', db_conn_ref: 'ref' }], { end: async () => {} })
  const options = {
    resolveSecret: () => `postgres://app@pooler:6432/${DATABASE}`,
    openSql: () => scriptedDb(o.current ?? false),
    tools: {
      pgDumpMajor: async () => 17,
      exporter: {
        async dump(_target: unknown, file: string, sink?: { fd?: number }) {
          dumps.push(file)
          writeFileSync(sink?.fd ?? file, 'PGDMP fake dump')
        },
        async list() {
          return `;\n; Archive created at 2026-01-01 00:00:00 UTC\n;     dbname: ${DATABASE}\n`
        },
      } as never,
    },
    dumpFs: { statDir: () => ({ isDirectory: true, mode: 0o700, uid: 1000 }), freeBytes: () => 10 ** 12, uid: 1000 },
  } satisfies Partial<MigrateOptions>
  const events = (): { event: string; migration_dump_id: string }[] => {
    const f = join(dumpDir, 'ledger.jsonl')
    return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { event: string; migration_dump_id: string }) : []
  }
  const direct = (): Promise<unknown> =>
    migrateKernelDb(CUSTOMER, {
      ...options,
      control: control as never,
      directBase: 'postgres://db:5432',
      dirs: DIRS,
      kernelRoot: roots.kernelRoot,
      releaseRef: 'dist-v1.0.0',
      dumpDir,
      log: (l) => lines.push(l),
      audit: (l) => lines.push(l),
    })
  const cli = (...more: string[]) =>
    runMigrateCli(
      ['migrate', '--customer', CUSTOMER, ...more],
      { KERNEL_API_CONTROL_DB_URL: 'postgres://reader@control/c', GREMION_KERNEL_PG_DIRECT_URL: 'postgres://db:5432', GREMION_RELEASE_REF: 'dist-v1.0.0', GREMION_MIGRATION_DUMP_DIR: dumpDir },
      { out: (l) => lines.push(l), err: (l) => lines.push(l) },
      roots,
      { openControl: () => control as never, options },
    )
  return { dumpDir, dumps, lines, events, direct, cli }
}

describe("the customer's own status decides about the dump", () => {
  it.each(['active', 'suspended'])('%s: a pre-migration dump is taken', async (status) => {
    const w = world({ status })
    await w.direct()
    expect(w.dumps).toHaveLength(1)
    expect(w.events().map((e) => e.event)).toEqual(['created'])
  })

  it('provisioning: no dump', async () => {
    const w = world({ status: 'provisioning' })
    await w.direct()
    expect(w.dumps).toHaveLength(0)
    expect(w.events()).toEqual([])
    expect(w.lines.join('\n')).toMatch(/no pre-migration dump: the customer is still being created/)
  })
})

describe('migrate --customer <id> [--retire-dump]: the dump of the run', () => {
  it('with the flag the dump this run took is retired', async () => {
    const w = world()
    expect(await w.cli('--retire-dump'), w.lines.join('\n')).toBe(0)
    expect(w.events().map((e) => e.event)).toEqual(['created', 'deleted'])
  })

  it('without the flag it stays', async () => {
    const w = world()
    expect(await w.cli(), w.lines.join('\n')).toBe(0)
    expect(w.events().map((e) => e.event)).toEqual(['created'])
  })

  it('a repeat with nothing pending names the dump an earlier run left and the command that discards it', async () => {
    // the earlier run: it took a dump and did not retire it
    const first = world()
    expect(await first.cli(), first.lines.join('\n')).toBe(0)
    const id = first.events()[0]!.migration_dump_id
    const repeat = world({ current: true })
    writeFileSync(join(repeat.dumpDir, 'ledger.jsonl'), readFileSync(join(first.dumpDir, 'ledger.jsonl')))
    expect(await repeat.cli('--retire-dump'), repeat.lines.join('\n')).toBe(0)
    expect(repeat.dumps).toHaveLength(0)
    expect(repeat.lines.join('\n')).toContain(id)
    expect(repeat.lines.join('\n')).toContain('gremion-migration-dump discard --release dist-v1.0.0 --reason')
    expect(repeat.events().map((e) => e.event)).toEqual(['created'])
  })
})
