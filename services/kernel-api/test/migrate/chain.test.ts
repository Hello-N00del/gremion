// The kernel-api chain as this image ships it: the dirs it applies and gates
// on equal the register's manifestDirs (TASK-029 ranges.json, G9), 0001 is
// what the TASK-080 Q2 amendment says (C8), the boot refuses an altered
// shipped file and boots once it is restored (TDD 18 first half, TRD-353), and
// the migrate CLI's usage / environment refusals (Q10).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { assertShippedMigrations, ShippedMigrationsError } from '../../src/migrate/boot-check.ts'
import { KERNEL_API_CHAIN, KERNEL_API_LEDGER, KERNEL_API_MIGRATION_DIRS } from '../../src/migrate/chain.ts'
import { runMigrateCli, settleDump } from '../../src/migrate/cli.ts'
import { kernelPreApply, MigrateError, migrateKernelDb, setRoleHook } from '../../src/migrate/migrate.ts'
import { chainFileNames } from '../../../../scripts/migrations/pre-apply.mjs'

const SERVICE_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const KERNEL_ROOT = join(SERVICE_ROOT, '..', '..')
const DIRS = KERNEL_API_MIGRATION_DIRS.map((d) => join(SERVICE_ROOT, d))
const register = JSON.parse(readFileSync(join(KERNEL_ROOT, 'scripts', 'migrations', 'ranges.json'), 'utf8')) as { chains: Array<{ id: string; database: string; dirs: string[]; manifestDirs?: string[] }> }
const runners = JSON.parse(readFileSync(join(KERNEL_ROOT, 'scripts', 'migrations', 'runner', 'chain-runners.json'), 'utf8')) as { chains: Record<string, string> }

describe('the kernel-api chain (G9, G10)', () => {
  const chain = register.chains.find((c) => c.id === KERNEL_API_CHAIN)!

  it("KERNEL_API_MIGRATION_DIRS equal the register's manifestDirs (both grow together, TASK-080/081)", () => {
    expect(chain.manifestDirs?.map((d) => d.replace(/^services\/kernel-api\//, ''))).toEqual([...KERNEL_API_MIGRATION_DIRS])
    for (const d of chain.manifestDirs ?? []) expect(chain.dirs).toContain(d)
  })

  it('the authz migrations ship: their dir is applied and their manifest names every file (a dir left out of the image would never create idt.authz_grant)', () => {
    expect(KERNEL_API_MIGRATION_DIRS).toContain('migrations/authz')
    // authz_grant's foreign keys name idt.person / idt.body / idt.membership / idt.tenure: bodies applies first
    expect(KERNEL_API_MIGRATION_DIRS.indexOf('migrations/bodies')).toBeGreaterThanOrEqual(0)
    expect(KERNEL_API_MIGRATION_DIRS.indexOf('migrations/bodies')).toBeLessThan(KERNEL_API_MIGRATION_DIRS.indexOf('migrations/authz'))
    const manifest = JSON.parse(readFileSync(join(SERVICE_ROOT, 'migrations', 'authz', 'manifest.json'), 'utf8')) as Record<string, string>
    expect(Object.keys(manifest)).toEqual(['0004_idt_role_capability.sql', '0005_idt_authz_grant.sql', '0007_idt_rights_guards.sql', '0008_idt_derived_grants.sql', '0009_idt_admin_guards.sql'])
  })

  it('the chain database stays service:kernel-api (Q2 "kernel" rejected, C9) and its class is tenant-store (G10)', () => {
    expect(chain.database).toBe('service:kernel-api')
    expect(runners.chains[KERNEL_API_CHAIN]).toBe('tenant-store')
    expect(KERNEL_API_LEDGER).toBe('idt.schema_migration')
  })

  it('0001_idt_setup: expand, lock_timeout, schema idt, idt.refuse_update -- and NO touch_row, REVOKE, DO or ALTER DATABASE (C8)', () => {
    const sql = readFileSync(join(SERVICE_ROOT, 'migrations', 'core', '0001_idt_setup.sql'), 'utf8')
    const body = sql.split('\n').filter((l) => !l.startsWith('--')).join('\n')
    expect(sql.split('\n')[0]).toBe('-- gremion:phase expand')
    expect(body).toMatch(/SET lock_timeout/)
    expect(body).toMatch(/CREATE SCHEMA IF NOT EXISTS idt;/)
    expect(body).toMatch(/CREATE FUNCTION idt\.refuse_update\(\)/)
    expect(body).not.toMatch(/touch_row|REVOKE|\bDO\b|ALTER DATABASE|OR REPLACE/i)
  })
})

describe('TRD-353 boot check (TDD 18, Q18)', () => {
  it('the shipped files match their manifest: boots', () => {
    expect(assertShippedMigrations(DIRS)).toBeGreaterThanOrEqual(1)
  })

  it('an altered shipped file refuses the boot; restored, it boots', () => {
    const copy = mkdtempSync(join(tmpdir(), 't077-boot-'))
    try {
      cpSync(DIRS[0]!, copy, { recursive: true })
      const file = join(copy, '0001_idt_setup.sql')
      const original = readFileSync(file)
      writeFileSync(file, Buffer.concat([original, Buffer.from('\n-- tampered\n')]))
      expect(() => assertShippedMigrations([copy])).toThrow(ShippedMigrationsError)
      expect(() => assertShippedMigrations([copy])).toThrow(/HASH_MISMATCH 0001_idt_setup\.sql/)
      writeFileSync(file, original)
      expect(assertShippedMigrations([copy])).toBe(1)
    } finally {
      rmSync(copy, { recursive: true, force: true })
    }
  })
})

describe('kernel-api migrate: refusals before any database (Q10)', () => {
  const io = () => ({ lines: [] as string[], out(l: string) { this.lines.push(l) }, err(l: string) { this.lines.push(l) } })
  const roots = { dirs: DIRS, kernelRoot: KERNEL_ROOT }

  it('usage errors are exit 2', async () => {
    for (const argv of [
      ['migrate', '--customer'],
      ['migrate', '--all'],
      ['migrate', 'x', 'y'],
      // --retire-dump belongs to one customer, and --customer stays first (the catalogue sync after it reads it there)
      ['migrate', '--retire-dump'],
      ['migrate', '--retire-dump', '--customer', 'x'],
      ['migrate', '--customer', 'x', '--retire-dump', 'y'],
    ]) {
      const o = io()
      expect(await runMigrateCli(argv, {}, o, roots)).toBe(2)
      expect(o.lines.join()).toMatch(/usage: kernel-api migrate/)
    }
  })

  it('a missing environment is exit 1, naming every variable, nothing opened', async () => {
    const o = io()
    let opened = 0
    expect(await runMigrateCli(['migrate'], {}, o, roots, { openControl: () => (opened++, {} as never) })).toBe(1)
    expect(o.lines.join()).toMatch(/KERNEL_API_CONTROL_DB_URL, GREMION_KERNEL_PG_DIRECT_URL, GREMION_RELEASE_REF not set/)
    expect(opened).toBe(0)
  })

  it('a malformed customer id is refused before the control registry is read', async () => {
    let read = 0
    const control = (() => (read++, Promise.resolve([]))) as never
    await expect(migrateKernelDb('nope', { control, resolveSecret: () => '', directBase: '', dirs: DIRS, kernelRoot: KERNEL_ROOT, releaseRef: 'dist-v1.0.0', dumpDir: undefined, log: () => {}, audit: () => {} })).rejects.toBeInstanceOf(MigrateError)
    expect(read).toBe(0)
  })

  it('setRoleHook refuses anything but a k_<hex32>_owner role name', () => {
    expect(() => setRoleHook('postgres')).toThrow(/refusing owner role/)
    expect(() => setRoleHook('k_0192f0c12b3c7d4e8f001122334455aa_owner"; DROP')).toThrow(/refusing owner role/)
    expect(typeof setRoleHook('k_0192f0c12b3c7d4e8f001122334455aa_owner')).toBe('function')
  })
})

describe('kernel-api migrate --retire-dump: arguments', () => {
  const io = () => ({ lines: [] as string[], out(l: string) { this.lines.push(l) }, err(l: string) { this.lines.push(l) } })

  it('is accepted after --customer <id>', async () => {
    const o = io()
    // no environment: exit 1 is the environment refusal, reached only when the arguments parsed
    expect(await runMigrateCli(['migrate', '--customer', 'x', '--retire-dump'], {}, o, { dirs: DIRS, kernelRoot: KERNEL_ROOT })).toBe(1)
    expect(o.lines.join()).toMatch(/not set; nothing was migrated/)
  })
})

describe('the pre-apply hook by customer status', () => {
  const chainFiles = chainFileNames(KERNEL_API_CHAIN, { root: KERNEL_ROOT })
  // the dump is the first thing that asks the database: a connection that refuses shows whether one was about to be taken
  const ctx = (applied: string[] = []) => ({ sql: (() => Promise.reject(new Error('DUMP_ASKED'))) as never, applied, pending: ['0001_idt_setup.sql'] })
  const hook = (status: string, lines: string[] = []) =>
    kernelPreApply(status, {
      chainFiles,
      log: (l) => lines.push(l),
      dump: { dir: '/nonexistent', release: 'dist-v1.0.0', exporter: {} as never, pgDumpMajor: async () => 17 },
    })

  it('provisioning: no dump, said once per run', async () => {
    const lines: string[] = []
    const h = hook('provisioning', lines)
    const run = ctx()
    await h('0001_idt_setup.sql', run as never)
    await h('0002_next.sql', run as never)
    expect(lines.filter((l) => /no pre-migration dump: the customer is still being created/.test(l))).toHaveLength(1)
  })

  it.each(['active', 'suspended'])('%s: the dump is taken first', async (status) => {
    await expect(Promise.resolve(hook(status)('0001_idt_setup.sql', ctx() as never))).rejects.toThrow('DUMP_ASKED')
  })

  it('provisioning keeps the chain check: an applied name the chain lacks refuses the run', async () => {
    await expect(Promise.resolve(hook('provisioning')('0001_idt_setup.sql', ctx(['9999_gone.sql']) as never))).rejects.toThrow(/LEDGER_NAME_NOT_IN_CHAIN/)
  })
})

describe('what --retire-dump does with the dump of its own run', () => {
  const io = () => ({ lines: [] as string[], out(l: string) { this.lines.push(l) }, err(l: string) { this.lines.push(l) } })
  const o = { dumpDir: '/dumps', releaseRef: 'dist-v1.0.0', database: 't_0192__kernel', audit: () => {} }
  const dump = (status: 'created' | 'reused') => ({ status, id: 'dump-1', path: '/dumps/x', sha256: 'aa', bytes: 1 })

  it('created by this run: retired, by release and database', async () => {
    const calls: unknown[][] = []
    const out = io()
    expect(await settleDump(dump('created'), { ...o, retire: async (...a) => (calls.push(a.slice(0, 3)), { retired: ['dump-1'], left: [] }) }, out)).toBe(true)
    expect(calls).toEqual([['/dumps', 'dist-v1.0.0', 't_0192__kernel']])
  })

  it('reused from an earlier run: left, with its id and the command that discards it', async () => {
    let called = 0
    const out = io()
    expect(await settleDump(dump('reused'), { ...o, retire: async () => (called++, { retired: [], left: [] }) }, out)).toBe(true)
    expect(called).toBe(0)
    expect(out.lines.join('\n')).toContain('dump-1')
    expect(out.lines.join('\n')).toContain('gremion-migration-dump discard --release dist-v1.0.0 --reason')
  })

  // no dump taken: nothing was pending, so what an earlier run left is only in the ledger
  const fs = { statDir: () => ({ isDirectory: true, mode: 0o700, uid: 1000 }), freeBytes: () => 10 ** 12, uid: 1000 }
  const line = (event: string, id: string, release: string, database: string) =>
    `${JSON.stringify({ v: 1, event, at: '2026-01-01T00:00:00.000Z', migration_dump_id: id, release, database, file: `${release}/${database}.${id}.dump` })}\n`
  async function untaken(ledger: string) {
    const dumpDir = mkdtempSync(join(tmpdir(), 'settle-'))
    try {
      writeFileSync(join(dumpDir, 'ledger.jsonl'), ledger)
      const out = io()
      const ok = await settleDump(undefined, { ...o, dumpDir, fs, retire: async () => { throw new Error('not called') } }, out)
      return { ok, lines: out.lines }
    } finally {
      rmSync(dumpDir, { recursive: true, force: true })
    }
  }

  it('no dump was taken and none of this database is live: nothing is said', async () => {
    const ledger =
      line('created', 'dump-0', 'dist-v1.0.0', 't_0192__kernel') +
      line('deleted', 'dump-0', 'dist-v1.0.0', 't_0192__kernel') +
      line('created', 'dump-9', 'dist-v1.0.0', 't_other__kernel')
    expect(await untaken(ledger)).toEqual({ ok: true, lines: [] })
  })

  it('no dump was taken but an earlier run left one live: named with its id and the command for ITS release', async () => {
    const r = await untaken(line('created', 'dump-7', 'dist-v0.9.0', 't_0192__kernel'))
    expect(r.ok).toBe(true)
    expect(r.lines).toHaveLength(1)
    expect(r.lines[0]).toContain('dump-7')
    expect(r.lines[0]).toContain('gremion-migration-dump discard --release dist-v0.9.0 --reason')
  })

  it('no dump was taken and the ledger cannot be read: said, never taken as no dump', async () => {
    const r = await untaken('not json\n')
    expect(r.ok).toBe(true)
    expect(r.lines.join('\n')).toMatch(/could not be checked.*gremion-migration-dump status/)
  })

  it('a retire that fails is reported with the command, never swallowed', async () => {
    const out = io()
    expect(await settleDump(dump('created'), { ...o, retire: async () => { throw new Error('LEDGER_LOCKED') } }, out)).toBe(false)
    expect(out.lines.join('\n')).toMatch(/LEDGER_LOCKED/)
    expect(out.lines.join('\n')).toContain('gremion-migration-dump discard --release dist-v1.0.0 --reason')
  })
})
