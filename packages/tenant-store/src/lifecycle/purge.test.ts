// TRD-144/TRD-145 (purge runner), unit half: the rule table is the machine form of
// docs/compliance/retention-catalogue.md and may not drift from it. No database.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Sql } from '@gremion/db'
import { dbWindowDays, parseLogRows } from '@gremion/retention'
import { describe, expect, it } from 'vitest'
import { KERNEL_APP_INSERT_UPDATE, KERNEL_APP_SELECT, kernelAppReaderProblemsFor } from './kernel-app-reader.js'
import { kernelDbName, kernelRoles } from './kernel.js'
import { PURGE_DEADLINE_MS, PURGE_RESIDUAL, PURGE_RULES, deleteBatchSql, purgeCutoff, refusalOf, type PurgeTableShape } from './purge.js'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
const CATALOGUE = readFileSync(join(REPO, 'docs/compliance/retention-catalogue.md'), 'utf8')
/** Spellings that delete from, truncate or purge the governance audit record (RC-GOV-CHAIN). */
const AUDIT_RECORD_WRITE = /audit_log_purge_before|DELETE\s+FROM\s+(?:public\.)?audit_log\b|TRUNCATE\s+(?:TABLE\s+)?(?:public\.)?audit_log\b/i
const rowLine = (id: string) => CATALOGUE.split('\n').find((l) => l.startsWith(`| ${id} `))

function migrationsText(dir: string): string {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('\n')
}
const KERNEL_SQL = migrationsText(join(REPO, 'gremion-ui/migrations'))
const PLATFORM_SQL = migrationsText(join(REPO, 'packages/tenant-store/src/lifecycle/platform-migrations'))

/** The `**N days**` / `**N d / ...**` figures a catalogue row states, in days. */
function windowDaysOf(line: string): number[] {
  return [...line.matchAll(/\*\*(\d+) (?:days|d)\b/g)].map((m) => Number(m[1]))
}

describe('PURGE_RULES against the retention catalogue', () => {
  it('covers five kernel tables and the platform job log (the categories with a window AND a table)', () => {
    expect(PURGE_RULES.map((r) => `${r.scope}:${r.table}`).sort()).toEqual([
      'kernel:event_consumption',
      'kernel:poll_action',
      'kernel:rights_shadow_log',
      'kernel:scheduled_notifications',
      'kernel:term_reminder_sent',
      'platform:plt.job_run',
    ])
  })

  it('the record of reminder mails goes 7 days after the end date it is about, never by the send time: a sent row must outlast its reminder', () => {
    const rule = PURGE_RULES.find((r) => r.table === 'term_reminder_sent')
    expect(rule).toMatchObject({ catalogueRow: 'RC-K1-PLUMB', windowDays: 7, startEvent: 'ends_on', columns: ['ends_on'] })
  })

  // give_up_at is a day after the job first took the row, or later by a late outcome, so it dates a closed row
  it('a chat poll action goes 90 days after its row closed; an open row, which the job still needs, has no start event', () => {
    const rule = PURGE_RULES.find((r) => r.table === 'poll_action')
    expect(rule).toMatchObject({ catalogueRow: 'RC-MSG-ACTION', windowDays: 90, startEvent: 'CASE WHEN run_at IS NULL THEN give_up_at END', columns: ['run_at', 'give_up_at'] })
    expect(rowLine('RC-MSG-ACTION')).toContain('operational default')
  })

  it('the shadow log of the rights check is kept 90 days, and its catalogue row calls that an operational default', () => {
    const rule = PURGE_RULES.find((r) => r.table === 'rights_shadow_log')
    expect(rule).toMatchObject({ catalogueRow: 'RC-K1-SHADOW', windowDays: 90, startEvent: 'at' })
    expect(rowLine('RC-K1-SHADOW')).toContain('operational default')
  })

  it.each(PURGE_RULES.map((r) => [r.id, r] as const))('%s: its window is the one the catalogue row states', (_id, rule) => {
    const line = rowLine(rule.catalogueRow)
    expect(line, `${rule.catalogueRow} is a row of the catalogue`).toBeDefined()
    // RC-OPS-RUN says "with RC-LOG-APP": the window is that row's regular window
    const source = rule.windowFrom ? rowLine(rule.windowFrom) : line
    expect(source, `${rule.windowFrom ?? rule.catalogueRow} is a row of the catalogue`).toBeDefined()
    // a window that follows a LOG class row is derived by the registry's one rule (no second copy of the figure)
    const logRow = rule.windowFrom ? parseLogRows(CATALOGUE.replace(/\r\n/g, '\n')).find((r) => r.row === rule.windowFrom) : undefined
    expect(rule.windowFrom === undefined || logRow !== undefined, `${rule.windowFrom} states regular / cap days`).toBe(true)
    // one expectation for both arms, so neither compares the window with itself: the registry-derived window, or the figures the catalogue row states
    const stated = logRow ? [dbWindowDays(logRow)] : windowDaysOf(source!)
    expect(stated, `${rule.id}: ${logRow ? `min(regular ${logRow.regularDays}, cap ${logRow.capDays} - one daily tick)` : 'the days the catalogue row states'}`).toContain(rule.windowDays)
    expect(Number.isInteger(rule.windowDays) && rule.windowDays > 0).toBe(true)
  })

  it('plt.job_run purges at 29 d: the catalogue cap is 30 d and the run is daily, so 30 d would outlive the cap by up to a day', () => {
    const jobRun = PURGE_RULES.find((r) => r.id === 'RC-OPS-RUN/plt.job_run')
    expect(jobRun?.windowDays).toBe(29)
  })

  it.each(PURGE_RULES.map((r) => [r.id, r] as const))('%s: its table and columns exist in the migrations of its scope', (_id, rule) => {
    const sql = rule.scope === 'kernel' ? KERNEL_SQL : PLATFORM_SQL
    const create = new RegExp(`CREATE TABLE (?:IF NOT EXISTS )?${rule.table.replace('.', '\\.')}\\s*\\(([\\s\\S]*?)\\n\\);`).exec(sql)
    expect(create, `CREATE TABLE ${rule.table}`).not.toBeNull()
    for (const col of rule.columns) expect(create![1], `${rule.table}.${col}`).toMatch(new RegExp(`^\\s*${col}\\s`, 'm'))
  })

  it('audit_log is a governance record (RC-GOV-CHAIN): no rule purges it and no runtime source calls audit_log_purge_before or deletes from it', () => {
    expect(PURGE_RULES.filter((r) => /audit_log/.test(r.table) || /audit_log/.test(r.id))).toEqual([])
    // every place runtime code lives: all packages and feature modules, not only the two that once held a purge
    const roots = ['packages', 'modules', 'apps', 'services', 'gremion-ui/src', 'gremion-ui/scripts', 'infra/host']
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const e of readdirSync(join(REPO, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) {
          if (e.name !== 'node_modules') walk(rel)
        } else if (/\.(ts|svelte|mjs|js|sh)$/.test(e.name) && !/\.test\.|\.spec\.|\.bats$/.test(e.name)) {
          const text = readFileSync(join(REPO, rel), 'utf8')
          if (AUDIT_RECORD_WRITE.test(text)) offenders.push(rel)
        }
      }
    }
    for (const r of roots) walk(r)
    expect(offenders, 'the audit record is append-only: only the 0059 migration defines the (unused) purge function').toEqual([])
  })

  it('the audit-record scan pattern matches every forbidden spelling and none of the allowed ones (a pattern that cannot match guards nothing)', () => {
    for (const bad of [
      'SELECT audit_log_purge_before(now())',
      'DELETE FROM audit_log WHERE created_at < $1',
      'delete from public.audit_log',
      'DELETE\n  FROM audit_log',
      'TRUNCATE audit_log',
      'TRUNCATE TABLE public.audit_log;',
    ]) expect(AUDIT_RECORD_WRITE.test(bad), bad).toBe(true)
    for (const ok of ['SELECT * FROM audit_log', 'INSERT INTO audit_log (id) VALUES (1)', 'DELETE FROM audit_log_chain_anchor_shadow', 'REVOKE DELETE ON public.audit_log FROM PUBLIC']) {
      expect(AUDIT_RECORD_WRITE.test(ok), ok).toBe(false)
    }
  })

  it('rule ids are unique, identifiers are plain, and the SQL never embeds the window or a date', () => {
    expect(new Set(PURGE_RULES.map((r) => r.id)).size).toBe(PURGE_RULES.length)
    for (const r of PURGE_RULES) {
      expect(r.table).toMatch(/^(plt\.)?[a-z_]+$/)
      for (const c of r.columns) expect(c).toMatch(/^[a-z_]+$/)
      const sql = deleteBatchSql(r)
      expect(sql).toContain(r.table)
      expect(sql).toContain('$1')
      expect(sql).not.toMatch(new RegExp(`\\b${r.windowDays}\\b`))
    }
  })

  it('every residual names a catalogue row, and none of them is also a rule', () => {
    expect(PURGE_RESIDUAL.length).toBeGreaterThan(5)
    const ruleRows = new Set(PURGE_RULES.map((r) => r.catalogueRow))
    for (const res of PURGE_RESIDUAL) {
      expect(rowLine(res.catalogueRow), res.catalogueRow).toBeDefined()
      expect(res.reason.length).toBeGreaterThan(10)
      expect(ruleRows.has(res.catalogueRow) && !res.partOf, `${res.catalogueRow} is a rule and a whole-row residual`).toBe(false)
    }
  })
})

describe('the module Karenz residuals', () => {
  it('the RC-MOD-EXPORT and RC-MOD-DATA residual reasons name the Karenz job (karenz-run) and do not say provisional', () => {
    for (const id of ['RC-MOD-EXPORT', 'RC-MOD-DATA']) {
      const res = PURGE_RESIDUAL.find((r) => r.catalogueRow === id)
      expect(res, id).toBeDefined()
      expect(res?.reason, id).toContain('karenz-run')
      // the job is in this tree (gremion-karenz.timer): the ledger must say so, not "planned" or "not in this tree yet"
      expect(res?.reason, id).toContain('gremion-karenz.timer')
      expect(res?.reason, id).not.toMatch(/planned|not in this tree/i)
      expect(res?.reason, id).not.toMatch(/provisional/i)
    }
  })
})

describe('the tenant-code refusal (defence in depth under the purger login)', () => {
  const kernelRules = PURGE_RULES.filter((r) => r.scope === 'kernel')
  const on = (table: string) => `(?:public\\.)?"?${table}"?\\b`

  it.each(kernelRules.map((r) => [r.id, r] as const))('%s: kernelTriggers is exactly what the kernel migrations create; no policy, rule, RLS or foreign key into it', (_id, rule) => {
    expect(rule.kernelTriggers, `${rule.id} states its kernel triggers`).toBeDefined()
    const triggers = [...KERNEL_SQL.matchAll(new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?TRIGGER\\s+"?(\\w+)"?[^;]*?\\bON\\s+${on(rule.table)}`, 'gi'))].map((m) => m[1])
    const byName = (a: string | undefined, b: string | undefined) => String(a).localeCompare(String(b))
    expect(triggers.sort(byName)).toEqual([...rule.kernelTriggers!].sort(byName))
    expect(KERNEL_SQL).not.toMatch(new RegExp(`CREATE\\s+POLICY[^;]*\\bON\\s+${on(rule.table)}`, 'i'))
    expect(KERNEL_SQL).not.toMatch(new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?RULE[^;]*\\bTO\\s+${on(rule.table)}`, 'i'))
    expect(KERNEL_SQL).not.toMatch(new RegExp(`ALTER\\s+TABLE\\s+(?:ONLY\\s+)?${on(rule.table)}[^;]*ROW\\s+LEVEL\\s+SECURITY`, 'i'))
    expect(KERNEL_SQL).not.toMatch(new RegExp(`REFERENCES\\s+${on(rule.table)}`, 'i'))
  })

  it('the trigger scan finds a trigger the kernel does create (audit_log, 0043), so an empty list is a real finding', () => {
    const m = [...KERNEL_SQL.matchAll(new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?TRIGGER\\s+"?(\\w+)"?[^;]*?\\bON\\s+${on('audit_log')}`, 'gi'))].map((x) => x[1])
    expect(m).toContain('audit_log_hash_chain_trg')
  })

  const plain: PurgeTableShape = { kind: 'r', children: 0, rls: false, granted: true, triggers: [], policies: [], rules: [], referencedBy: [] }
  const ec = kernelRules.find((r) => r.table === 'event_consumption')!

  it('a plain, granted table with no tenant code is not refused', () => {
    expect(refusalOf(ec, plain)).toBeNull()
  })
  it.each([
    ['a trigger the kernel does not create', { triggers: ['esc'] }, /trigger esc/],
    ['row-level security', { rls: true }, /row-level security/],
    ['a policy', { policies: ['p'] }, /policy p/],
    ['a rewrite rule', { rules: ['r'] }, /rewrite rule r/],
    ['a foreign key into it (ON DELETE CASCADE runs the referencing table\'s triggers)', { referencedBy: ['fk'] }, /foreign key fk/],
    ['a child table (DELETE without ONLY would reach it)', { children: 1 }, /child table/],
    ['a view in its place', { kind: 'v' }, /not a plain table/],
    ['a missing grant', { granted: false }, /lacks SELECT, DELETE/],
  ] as const)('refuses %s', (_what, patch, msg) => {
    expect(refusalOf(ec, { ...plain, ...patch })).toMatch(msg)
  })

  it('the batch SQL is ONLY (no child table) and schema-qualifies what name resolution could shadow', () => {
    for (const r of PURGE_RULES) {
      const sql = deleteBatchSql(r)
      expect(sql).toMatch(/DELETE FROM ONLY /)
      expect(sql).toMatch(/SELECT ctid FROM ONLY /)
      expect(sql).toContain('pg_catalog.count(*)')
      expect(sql).toContain('$1::pg_catalog.timestamptz')
    }
  })

  it('the deadline leaves room inside the unit\'s TimeoutStartSec (purge.bats checks the sum with the lock wait)', () => {
    expect(PURGE_DEADLINE_MS).toBeGreaterThan(0)
    expect(PURGE_DEADLINE_MS).toBeLessThanOrEqual(120_000)
  })
})

describe('purgeCutoff', () => {
  it('is exactly windowDays x 24 h before now, in UTC', () => {
    const now = new Date('2026-10-27T12:00:00.000Z')
    expect(purgeCutoff(now, 7).toISOString()).toBe('2026-10-20T12:00:00.000Z')
    expect(purgeCutoff(now, 30).toISOString()).toBe('2026-09-27T12:00:00.000Z')
  })
  it('refuses a window that is not a positive whole number of days (a window with no derivation is not applied)', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => purgeCutoff(new Date(), bad)).toThrow(/window/)
  })
})

describe('platform migration 0012', () => {
  it('bounds its locks with SET LOCAL lock_timeout: the runner applies each file in its own BEGIN/COMMIT, a session SET would outlive it', () => {
    const sql = readFileSync(join(REPO, 'packages/tenant-store/src/lifecycle/platform-migrations/0012_plt_purge_run.sql'), 'utf8')
    expect(sql).toMatch(/^SET LOCAL lock_timeout = '5s';$/m)
    expect(sql).not.toMatch(/^SET lock_timeout/m)
  })
})

// Linux customer proof: the purger's session read text[] columns as their literal ('{}'), so
// refusalOf saw a "policy" on every table and threw ".join is not a function" on every rule.
describe('readShape', () => {
  const row = { kind: 'r', children: 0, rls: false, granted: true, triggers: [], policies: [], rules: [], referencedBy: [] }
  it('passes real name lists through, and an empty one is no refusal reason', async () => {
    const { readShape, refusalOf } = await import('./purge.js')
    const s = readShape(row)!
    expect(s.policies).toEqual([])
    expect(refusalOf({ id: 'x', table: 't', scope: 'kernel' } as never, s)).toBeNull()
  })
  it('refuses a list that arrives as a Postgres array literal, never misreading it as a policy', async () => {
    const { readShape } = await import('./purge.js')
    expect(() => readShape({ ...row, policies: '{}' })).toThrow(/policies is not a list of names/)
    expect(() => readShape({ ...row, triggers: [1] })).toThrow(/triggers is not a list of names/)
  })
  it('an absent row stays absent (the table does not exist)', async () => {
    const { readShape } = await import('./purge.js')
    expect(readShape(undefined)).toBeUndefined()
  })
  it('the shape SQL returns every name list as json (no array-type fetching needed)', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('./purge.ts', import.meta.url), 'utf-8')
    const sql = src.slice(src.indexOf('const SHAPE_SQL = `'), src.indexOf('FROM pg_catalog.pg_class c WHERE'))
    expect(sql.match(/pg_catalog\.to_json\(ARRAY\(/g)?.length).toBe(4)
    expect(sql).not.toMatch(/^\s+ARRAY\(/m)
  })
})

// The purge header's rule, for the reconcile check of the app role (kernel-app-reader.ts): a superuser session inside a customer database reads
// the catalogue only. The one read of a customer's ROWS (the roster source) is made by the customer's own app login, and no server role is
// created or changed for it.
describe('kernelAppReaderProblemsFor reads the roster source through the customer\'s app login', () => {
  const TENANT = '0190a0a0-0000-7000-8000-0000000000aa'
  const DB = kernelDbName(TENANT)
  const APP = kernelRoles(TENANT).app
  const withPassword = { appPassword: () => 'app-pw' }
  type Seen = { session: 'admin' | 'open' | 'login'; text: string; args: unknown[] }

  function fake(opts: { absent?: string[]; flag?: string | null; noLogin?: boolean; superLogin?: boolean; loginFails?: boolean } = {}) {
    const seen: Seen[] = []
    const logins: { database: string; user: string; password: string }[] = []
    const rows = (session: Seen['session'], text: string): unknown[] => {
      if (text.includes('current_database()')) return [{ db: DB }]
      if (text.includes('pg_roles') && text.includes('AS ok')) return [{ ok: true }]
      if (text.includes('session_user::text')) return [{ session: 'reader', current: 'reader' }]
      if (text.includes('pg_has_role')) return [{ bad: session === 'login' && opts.superLogin === true }]
      if (text.includes('FROM public.rollout_flag')) return opts.flag == null ? [] : [{ key: 'rights.mode.board', value: 'kernel' }, { key: 'roster.source', value: opts.flag }]
      if (text.includes('to_regclass')) return [{ ok: opts.flag !== null }]
      if (text.includes('aclexplode(c.relacl)')) {
        return KERNEL_APP_SELECT.filter((t) => !opts.absent?.includes(t)).map((t) => ({ t, app: KERNEL_APP_INSERT_UPDATE.includes(t) ? ['INSERT', 'SELECT', 'UPDATE'] : ['SELECT'], pub: [], appCols: [], pubCols: [] }))
      }
      if (text.includes('n.nspacl')) return [{ usage: true }]
      return []
    }
    const session = (name: Seen['session']): Sql => {
      const run = async (text: string, args: unknown[]) => {
        seen.push({ session: name, text, args })
        return rows(name, text)
      }
      const sql = Object.assign((strings: TemplateStringsArray, ...args: unknown[]) => run(strings.join('?'), args), {
        unsafe: (text: string, args: unknown[] = []) => run(text, args),
        begin: async (a: unknown, b?: (tx: unknown) => Promise<unknown>) => (typeof a === 'function' ? (a as (tx: unknown) => Promise<unknown>)(sql) : b!(sql)),
        end: async () => {},
      })
      return sql as unknown as Sql
    }
    const server = {
      admin: session('admin'),
      open: () => session('open'),
      ...(opts.noLogin
        ? {}
        : {
            login: (database: string, user: string, password: string) => {
              logins.push({ database, user, password })
              if (opts.loginFails) throw Object.assign(new Error('password authentication failed for someone'), { name: 'PostgresError', code: '28P01' })
              return session('login')
            },
          }),
    }
    const flagReads = () => seen.filter((s) => /FROM\s+public\.rollout_flag/i.test(s.text))
    /** every statement that would change the server: none is made, by any session */
    const changes = () => seen.filter((s) => /^\s*(CREATE|ALTER|DROP|GRANT|REVOKE|INSERT|UPDATE|DELETE)\b|pg_terminate_backend|pg_catalog\.format/i.test(s.text))
    const byAdmin = () => seen.filter((s) => s.session === 'admin')
    return { server, seen, logins, flagReads, changes, byAdmin }
  }

  const absentLine = /idt\.roster_change: table is absent/

  it('a contract table is absent and the flag says kernel: red, only the app login reads the flag, and no role is touched', async () => {
    const f = fake({ absent: ['roster_change'], flag: 'kernel' })
    const problems = await kernelAppReaderProblemsFor(f.server, TENANT, withPassword)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(absentLine)
    expect(f.flagReads().map((s) => s.session)).toEqual(['login'])
    expect(f.logins).toEqual([{ database: DB, user: APP, password: 'app-pw' }])
    expect([f.byAdmin(), f.changes()]).toEqual([[], []])
  })

  it('the flag says app: a table the kernel chain has not created yet is no problem', async () => {
    const f = fake({ absent: ['roster_change'], flag: 'app' })
    expect(await kernelAppReaderProblemsFor(f.server, TENANT, withPassword)).toEqual([])
    expect(f.flagReads().map((s) => s.session)).toEqual(['login'])
    expect([f.byAdmin(), f.changes()]).toEqual([[], []])
  })

  it('two checks side by side read the same, and share nothing that either one changes', async () => {
    const f = fake({ absent: ['roster_change'], flag: 'app' })
    expect(await Promise.all([1, 2].map(() => kernelAppReaderProblemsFor(f.server, TENANT, withPassword)))).toEqual([[], []])
    expect([f.byAdmin(), f.changes()]).toEqual([[], []])
  })

  it.each([
    ['a login that can become a superuser', { superLogin: true }, withPassword, /can become a superuser/],
    ['a login that is refused', { loginFails: true }, withPassword, /PostgresError 28P01/],
    ['no password of the app login', {}, { appPassword: () => null }, /no password/],
    ['nothing that hands a password in', {}, {}, /no password/],
    ['a secret that cannot be read', {}, { appPassword: () => { throw new TypeError('secret content') } }, /TypeError/],
    ['a server that offers no login', { noLogin: true }, withPassword, /offers no login/],
  ])('%s: the absent table is reported with the source as unread, never taken as app', async (_what, server, opts, why) => {
    const f = fake({ absent: ['roster_change'], flag: 'app', ...server })
    const problems = await kernelAppReaderProblemsFor(f.server, TENANT, opts)
    expect(problems).toHaveLength(2)
    expect(problems[0]).toMatch(absentLine)
    expect(problems[1]).toMatch(/roster\.source was not read/)
    expect(problems[1]).toMatch(why)
    // the report carries the class and code of an error, not what it said
    expect(problems.join()).not.toMatch(/authentication failed|secret content/)
    expect(f.flagReads()).toEqual([])
    expect([f.byAdmin(), f.changes()]).toEqual([[], []])
  })

  it('nothing is absent, or the database has no flag table: no password is asked for and nothing logs in', async () => {
    for (const f of [fake({ flag: 'kernel' }), fake({ absent: ['roster_change'], flag: null })]) {
      expect(await kernelAppReaderProblemsFor(f.server, TENANT, { appPassword: () => { throw new Error('not asked') } })).toEqual([])
      expect(f.logins).toEqual([])
      expect(f.flagReads()).toEqual([])
      expect([f.byAdmin(), f.changes()]).toEqual([[], []])
    }
  })
})
