// Unit: the export's file names (MED-1). The database half is test/integration/export.test.ts.
import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportTenant, ExportError, fileSafeName, fileStem } from './export.js'

describe('a module in a transitional state (MED)', () => {
  const exportable = { kind: 'pg_dump', retentionProfile: 'rp-fin-module-data' }
  it.each(['enabling', 'disabling'])('fails the export naming the module, before anything is read or written (%s)', async (state) => {
    const parent = mkdtempSync(join(tmpdir(), 'trd149-trans-'))
    const out = join(parent, 'out')
    try {
      const modules = [{ id: 'finance', runtimeExport: exportable, enabled: false, transitional: state }]
      const err = await exportTenant({ slug: 'acme', outDir: out, kernel: {} as never, modules }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(ExportError)
      expect((err as Error).message).toMatch(new RegExp(`finance.*${state}`))
      expect(existsSync(out)).toBe(false)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it('does not trouble a module that declares no export', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'trd149-trans-'))
    try {
      // reaches the kernel read (the fake connection throws there), i.e. it got past the transitional check
      const err = await exportTenant({ slug: 'acme', outDir: join(parent, 'out'), kernel: {} as never, modules: [{ id: 'files', runtimeExport: null, enabled: false, transitional: 'disabling' }] }).catch((e: unknown) => e)
      expect(err).not.toBeInstanceOf(ExportError)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })
})

describe('export file names (MED-1)', () => {
  it('keep [a-z0-9_] and encode every other byte, so no name is a path', () => {
    expect(fileSafeName('org_units')).toBe('org_units')
    expect(fileSafeName('Members')).toBe('-4dembers')
    expect(fileSafeName('../../../escaped')).toBe('-2e-2e-2f-2e-2e-2f-2e-2e-2fescaped')
    expect(fileSafeName('ä')).toBe('-c3-a4')
    for (const n of ['../x', 'a/b', '.', '..', 'A B', 'x\u0000y']) expect(fileSafeName(n)).toMatch(/^[a-z0-9_-]+$/)
  })

  it('public tables are <table>, others <schema>.<table>; distinct names stay distinct; overlong names fall back to a hash', () => {
    expect(fileStem('public', 'invoices')).toBe('invoices')
    expect(fileStem('finance', 'receipt')).toBe('finance.receipt')
    expect(fileStem('public', 'A')).not.toBe(fileStem('public', 'a'))
    const long = fileStem('S'.repeat(63), 'T'.repeat(63))
    expect(long.length).toBeLessThanOrEqual(200)
    expect(long).toMatch(/^[a-z0-9_-]+-h[0-9a-f]{16}$/)
    expect(long).not.toBe(fileStem('S'.repeat(63), 'T'.repeat(62) + 'U'))
  })
})

// User management: the roster of a customer may live in the kernel model (schema idt). The export names the roster
// tables one by one, so a table a later migration adds must be put on one of the two lists, or this fails.
describe('IDT_EXPORT_TABLES matches the kernel-api migration chain', () => {
  it('pins the exported roster tables, and every other idt table of the chain is named with a reason', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const { IDT_EXPORT_TABLES, IDT_UNEXPORTED_TABLES } = await import('./export.js')
    const root = join(__dirname, '..', '..', '..', '..')
    const register = JSON.parse(readFileSync(join(root, 'scripts', 'migrations', 'ranges.json'), 'utf-8')) as { chains: { id: string; dirs: string[] }[] }
    const tables = new Set<string>()
    for (const dir of register.chains.find((c) => c.id === 'kernel-api')!.dirs) {
      const abs = join(root, dir)
      for (const f of existsSync(abs) ? readdirSync(abs).filter((n) => n.endsWith('.sql')) : []) {
        const sql = readFileSync(join(abs, f), 'utf-8').replace(/--[^\n]*/g, '')
        for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?idt\.([a-z_][a-z0-9_]*)/gi)) tables.add(m[1]!.toLowerCase())
      }
    }
    expect(tables.size, 'the migration scan found the kernel model').toBeGreaterThan(10)
    expect([...IDT_EXPORT_TABLES]).toEqual(['person', 'body', 'org_unit', 'seat', 'membership', 'tenure', 'role', 'authz_grant', 'roster_change'])
    expect([...IDT_EXPORT_TABLES, ...IDT_UNEXPORTED_TABLES.map((t) => t.table)].sort()).toEqual([...tables].sort())
    for (const t of IDT_UNEXPORTED_TABLES) expect(t.reason.length, t.table).toBeGreaterThan(10)
  })
})

// The purge keeps the roster records of the kernel model: no timer rule names an idt table, and the reason says so.
describe('the purge and the kernel model', () => {
  it('no purge rule touches an idt table; the RC-IDT-GRANT residual covers the grants of the kernel model', async () => {
    const { PURGE_RESIDUAL, PURGE_RULES } = await import('../lifecycle/purge.js')
    expect(PURGE_RULES.filter((r) => r.table.startsWith('idt.'))).toEqual([])
    expect(PURGE_RESIDUAL.find((r) => r.catalogueRow === 'RC-IDT-GRANT')?.reason).toContain('idt.authz_grant')
  })
})

// Linux customer proof: KERNEL_EXPORT_TABLES still named committee_groups (dropped in 0010) and
// committee_members (renamed to org_unit_members in 0010), so every export of a real customer failed
// "table public.committee_groups does not exist". The list must name only tables the kernel chain
// (gremion-ui/migrations, in file order) leaves in place.
describe('KERNEL_EXPORT_TABLES matches the kernel migration chain', () => {
  it('names only tables that exist after the last kernel migration', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const { KERNEL_EXPORT_TABLES, KERNEL_EXCLUDED_TABLES } = await import('./export.js')
    const dir = join(__dirname, '..', '..', '..', '..', 'gremion-ui', 'migrations')
    const tables = new Set<string>()
    const ident = '"?([a-z_][a-z0-9_]*)"?'
    for (const f of readdirSync(dir).filter((n) => /^\d{4}_.*\.sql$/.test(n)).sort()) {
      const sql = readFileSync(join(dir, f), 'utf-8').replace(/--[^\n]*/g, '')
      const re = new RegExp(
        // A template literal swallows a lone backslash (`\.` is `.`, `\s` is
        // `s`), so every regex escape here is doubled.
        `CREATE TABLE (?:IF NOT EXISTS )?(?:public\\.)?${ident}|ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(?:public\\.)?${ident} RENAME TO ${ident}|DROP TABLE (?:IF EXISTS )?((?:(?:public\\.)?"?[a-z_][a-z0-9_]*"?\\s*,\\s*)*(?:public\\.)?"?[a-z_][a-z0-9_]*"?)`,
        'gi',
      )
      for (const m of sql.matchAll(re)) {
        if (m[1]) tables.add(m[1].toLowerCase())
        else if (m[2] && m[3]) {
          tables.delete(m[2].toLowerCase())
          tables.add(m[3].toLowerCase())
        } else if (m[4]) for (const t of m[4].split(',')) tables.delete(t.trim().replace(/^public\./i, '').replace(/"/g, '').toLowerCase())
      }
    }
    expect(tables.size, 'the migration scan found the kernel tables').toBeGreaterThan(10)
    const missing = [...KERNEL_EXPORT_TABLES, ...KERNEL_EXCLUDED_TABLES.map((t) => t.table)].filter((t) => !tables.has(t))
    expect(missing).toEqual([])
    expect(KERNEL_EXPORT_TABLES).toContain('org_unit_members')
  })

  it('decides about the reminder record: term_reminder_sent is left out on purpose, with a reason', async () => {
    const { KERNEL_EXPORT_TABLES, KERNEL_UNEXPORTED_TABLES } = await import('./export.js')
    expect([...KERNEL_EXPORT_TABLES]).not.toContain('term_reminder_sent')
    expect(KERNEL_UNEXPORTED_TABLES.find((t) => t.table === 'term_reminder_sent')?.reason).toContain('kernel/idt.')
  })

  it('decides about the waiting chat polls: poll_action is left out on purpose, with a reason', async () => {
    const { KERNEL_EXPORT_TABLES, KERNEL_UNEXPORTED_TABLES } = await import('./export.js')
    expect([...KERNEL_EXPORT_TABLES]).not.toContain('poll_action')
    expect(KERNEL_UNEXPORTED_TABLES.find((t) => t.table === 'poll_action')?.reason).toContain('chat polls')
  })

  it('decides about the internal part of the minutes: protocol_internal is part of the export', async () => {
    const { KERNEL_EXPORT_TABLES, KERNEL_UNEXPORTED_TABLES } = await import('./export.js')
    expect([...KERNEL_EXPORT_TABLES]).toContain('protocol_internal')
    expect(KERNEL_UNEXPORTED_TABLES.find((t) => t.table === 'protocol_internal')).toBeUndefined()
  })

  // standing, the pointers between resolutions and the time of release are held in no other table
  it('decides about the released copy for the portal: portal_resolutions is part of the export', async () => {
    const { KERNEL_EXPORT_TABLES, KERNEL_UNEXPORTED_TABLES } = await import('./export.js')
    expect([...KERNEL_EXPORT_TABLES]).toContain('portal_resolutions')
    expect(KERNEL_UNEXPORTED_TABLES.find((t) => t.table === 'portal_resolutions')).toBeUndefined()
  })

  it('decides about the invitations: member_invite is left out on purpose, with a reason for the database that has it', async () => {
    const { KERNEL_EXPORT_TABLES, KERNEL_EXCLUDED_TABLES, KERNEL_UNEXPORTED_TABLES } = await import('./export.js')
    expect([...KERNEL_EXPORT_TABLES]).not.toContain('member_invite')
    expect(KERNEL_UNEXPORTED_TABLES.find((t) => t.table === 'member_invite')?.reason).toContain('kernel/idt.')
    // the fixed list is written into every manifest, also of a database that has no such table
    expect(KERNEL_EXCLUDED_TABLES.map((t) => t.table)).not.toContain('member_invite')
  })
})

// Which of the two rosters in the files is the current one. A stand-in for the kernel database (no rows); the real read is in
// test/integration/export.test.ts.
describe('the manifest names the roster source', () => {
  const LEGACY = ['committee_roles', 'role_assignments', 'role_assignment_history', 'org_unit_members']
  const TABLES = ['org_units', ...LEGACY]

  /** `flag`: the value of roster.source; null: the database has no rollout_flag table. */
  function kernelDb(flag: string | null) {
    const run = (text: string): unknown[] => {
      if (text.includes('session_user::text')) return [{ session: 'reader', current: 'reader' }]
      if (text.includes('pg_has_role')) return [{ bad: false }]
      if (text.includes('c.relispartition')) return [...TABLES, ...(flag === null ? [] : ['rollout_flag'])].map((table) => ({ schema: 'public', table }))
      if (text.includes('FROM public.rollout_flag')) return [{ key: 'rights.mode.board', value: 'kernel' }, { key: 'roster.source', value: flag }]
      if (text.includes('pg_catalog.pg_attribute')) return [{ name: 'id', typ: 25, pk: 1 }]
      if (text.includes('c.oid::int')) return [{ oid: 1 }]
      return []
    }
    const tx = Object.assign(async (strings: TemplateStringsArray) => run(strings.join('?')), {
      unsafe: (text: string) => Object.assign(Promise.resolve(run(text)), { cursor: async () => {} }),
    })
    return { begin: async (_mode: string, body: (t: unknown) => Promise<unknown>) => body(tx) } as never
  }

  async function manifestFor(flag: string | null) {
    const parent = mkdtempSync(join(tmpdir(), 'trd149-roster-'))
    try {
      const { manifest, verify } = await exportTenant({ slug: 'acme', outDir: join(parent, 'out'), kernel: kernelDb(flag), modules: [], kernelTables: TABLES })
      expect(verify.problems).toEqual([])
      return manifest
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  }

  it.each([
    ['the flag says app', 'app'],
    ['there is no flag table', null],
  ])('%s: the source is app and no file carries a note', async (_what, flag) => {
    const manifest = await manifestFor(flag)
    expect(manifest.roster_source).toBe('app')
    expect(manifest.files.filter((f) => f.note !== undefined)).toEqual([])
  })

  it('the flag says kernel: the files of the four app roster tables are marked as the state at the switch, no other file is', async () => {
    const manifest = await manifestFor('kernel')
    expect(manifest.roster_source).toBe('kernel')
    const noted = manifest.files.filter((f) => f.note !== undefined)
    expect(noted.map((f) => f.path).sort()).toEqual(LEGACY.flatMap((t) => [`kernel/${t}.csv`, `kernel/${t}.json`]).sort())
    for (const f of noted) expect(f.note).toMatch(/at the switch.*kernel\/idt\./)
  })
})
