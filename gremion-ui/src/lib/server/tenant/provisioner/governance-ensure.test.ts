// The tenant-create `governance-ensure` verb: arguments, one line per customer
// on STDOUT, the exit code, and its dispatch in tenant-provision.ts. The order
// and the post-condition are @gremion/provisioning's (its governance-ensure spec).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { memoryLedger, type ControlRow, type CustomerRef, type CustomerStatus } from '@gremion/provisioning'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GOVERNANCE_ENSURE_USAGE, GOVERNANCE_ENSURE_VERBS, governanceEnsureVerb, type GovernanceEnsureVerbContext } from './governance-ensure'

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
})

const OPERATOR = '8d6b9c7e-1f2a-4b3c-9d4e-5f6a7b8c9d0e'
const KIND = 'governance_database_created'

const row = (n: number, slug: string, status: CustomerStatus = 'active'): ControlRow => ({
  id: `01927f00-0000-7000-8000-00000000000${n}`,
  slug,
  status,
  realm: slug,
  host: `rat.${slug}.example`,
})
const ALPHA = row(1, 'alpha-town')
const BETA = row(2, 'beta-town', 'suspended')
const GAMMA = row(3, 'gamma-town', 'provisioning')

/** `missing`: customer ids whose governance database cannot be read. */
function harness(rows: ControlRow[], args: string[], missing: readonly string[] = []) {
  const out: string[] = []
  const logged: string[] = []
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out.push(String(chunk))
    return true
  })
  vi.spyOn(console, 'log').mockImplementation((...parts) => void out.push(`${parts.join(' ')}\n`))

  const ledger = memoryLedger()
  const append = vi.spyOn(ledger, 'append')
  const shipped = [{ filename: '0001_gov_setup.sql', sha256: 'a'.repeat(64) }]
  const governance = {
    ensureDatabase: vi.fn(async (_c: CustomerRef) => {}),
    migrate: vi.fn(async (_c: CustomerRef) => {}),
    bind: vi.fn(async (_c: CustomerRef) => {}),
    postCondition: vi.fn(async (c: CustomerRef) => {
      if (missing.includes(c.id)) throw new Error('database does not exist')
      return {
        binding: { customerId: c.id, tenantToken: c.token, contextCode: 'gov' },
        ledger: shipped,
        shipped,
        unforcedRlsTables: [],
        connectGrantees: ['owner'],
        expectedConnectGrantees: ['owner'],
        currentDatabase: 'governance',
        expectedDatabase: 'governance',
      }
    }),
  }
  const deps = {
    control: { getBySlug: async (slug: string) => rows.find((r) => r.slug === slug) ?? null },
    governance,
    ledger,
    log: (line: string) => void logged.push(line),
  }
  const listSlugs = vi.fn(async () => rows.map((r) => r.slug))
  const withDeps = vi.fn(async (fn: (d: typeof deps) => Promise<unknown>) => fn(deps))
  const ctx: GovernanceEnsureVerbContext = {
    args,
    listSlugs,
    withDeps: withDeps as never,
    usage: (m) => new Error(`usage: ${m}`),
    log: (line) => void logged.push(line),
  }
  return {
    ctx,
    governance,
    ledger,
    append,
    listSlugs,
    withDeps,
    lines: () => out.join('').split('\n').filter((l) => l !== ''),
    everything: () => [...out, ...logged].join('\n'),
    lineOf: (r: ControlRow) => out.join('').split('\n').filter((l) => l.includes(r.id)),
    done: async (r: ControlRow) => (await ledger.rows(r.id)).filter((x) => x.kind === KIND && x.status === 'done'),
  }
}

describe('governance-ensure verb', () => {
  it('is the one verb of the file and is in the usage text with its arguments', () => {
    expect([...GOVERNANCE_ENSURE_VERBS]).toEqual(['governance-ensure'])
    expect(GOVERNANCE_ENSURE_USAGE).toContain('governance-ensure')
    expect(GOVERNANCE_ENSURE_USAGE).toContain('--all')
    expect(GOVERNANCE_ENSURE_USAGE).toContain('--operator')
    expect(GOVERNANCE_ENSURE_USAGE).toContain('--check')
  })

  it('--all prints one line per customer by id, never by slug, and exits 0', async () => {
    const h = harness([ALPHA, BETA, GAMMA], ['--all', '--operator', OPERATOR])

    await governanceEnsureVerb('governance-ensure', h.ctx)

    expect(h.lines()).toHaveLength(3)
    expect(h.lineOf(ALPHA)).toHaveLength(1)
    expect(h.lineOf(BETA)).toHaveLength(1)
    expect(h.lineOf(GAMMA)).toEqual([expect.stringMatching(/skip/i)])
    expect(h.lineOf(ALPHA)[0]).not.toMatch(/fail|skip/i)
    expect(h.lineOf(BETA)[0]).not.toMatch(/fail|skip/i)
    for (const r of [ALPHA, BETA, GAMMA]) expect(h.everything()).not.toContain(r.slug)
    expect(h.governance.ensureDatabase).toHaveBeenCalledTimes(2)
    expect(await h.done(ALPHA)).toHaveLength(1)
    expect(await h.done(BETA)).toHaveLength(1)
    expect(await h.done(GAMMA)).toEqual([])
    expect(process.exitCode ?? 0).toBe(0)
  })

  it('a slug handles that customer only', async () => {
    const h = harness([ALPHA, BETA], ['beta-town', '--operator', OPERATOR])

    await governanceEnsureVerb('governance-ensure', h.ctx)

    expect(h.lines()).toHaveLength(1)
    expect(h.lineOf(BETA)).toHaveLength(1)
    expect(h.governance.ensureDatabase).toHaveBeenCalledTimes(1)
    expect(await h.done(BETA)).toHaveLength(1)
    expect(await h.done(ALPHA)).toEqual([])
    expect(process.exitCode ?? 0).toBe(0)
  })

  it('--check before the slug reads only and reports pass', async () => {
    const h = harness([ALPHA, BETA], ['--check', 'alpha-town', '--operator', OPERATOR])

    await governanceEnsureVerb('governance-ensure', h.ctx)

    expect(h.lines()).toEqual([expect.stringMatching(/pass/i)])
    expect(h.lineOf(ALPHA)).toHaveLength(1)
    expect(h.governance.postCondition).toHaveBeenCalledTimes(1)
    expect(h.governance.ensureDatabase).not.toHaveBeenCalled()
    expect(h.governance.migrate).not.toHaveBeenCalled()
    expect(h.governance.bind).not.toHaveBeenCalled()
    expect(h.append).not.toHaveBeenCalled()
    expect(process.exitCode ?? 0).toBe(0)
  })

  it('--all --check reports a customer whose database cannot be read as fail, goes on and exits 1', async () => {
    const h = harness([ALPHA, BETA], ['--all', '--operator', OPERATOR, '--check'], [ALPHA.id])

    await governanceEnsureVerb('governance-ensure', h.ctx)

    expect(h.lineOf(ALPHA)).toEqual([expect.stringMatching(/fail/i)])
    expect(h.lineOf(BETA)).toEqual([expect.stringMatching(/pass/i)])
    for (const r of [ALPHA, BETA]) expect(h.everything()).not.toContain(r.slug)
    expect(h.governance.ensureDatabase).not.toHaveBeenCalled()
    expect(h.append).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
  })

  it('--all goes on after a failed customer and exits 1', async () => {
    const h = harness([ALPHA, BETA], ['--all', '--operator', OPERATOR], [ALPHA.id])

    await governanceEnsureVerb('governance-ensure', h.ctx)

    expect(h.lineOf(ALPHA)).toEqual([expect.stringMatching(/fail/i)])
    expect(h.lineOf(BETA)).toHaveLength(1)
    expect(await h.done(ALPHA)).toEqual([])
    expect(await h.done(BETA)).toHaveLength(1)
    expect(process.exitCode).toBe(1)
  })

  it('--all prints the error code only when the failure message carries the slug', async () => {
    const h = harness([ALPHA, BETA], ['--all', '--operator', OPERATOR])
    h.governance.ensureDatabase.mockImplementation(async (c) => {
      if (c.id === ALPHA.id) throw new Error(`the database of ${ALPHA.slug} cannot be created`)
    })

    await governanceEnsureVerb('governance-ensure', h.ctx)

    expect(h.lineOf(ALPHA)).toEqual([expect.stringContaining('fail (Error)')])
    expect(h.everything()).not.toContain(ALPHA.slug)
  })

  it('an unknown slug is a usage error and nothing is written', async () => {
    const h = harness([ALPHA], ['nobody-town', '--operator', OPERATOR])

    await expect(governanceEnsureVerb('governance-ensure', h.ctx)).rejects.toThrow('usage: unknown customer "nobody-town"')

    expect(h.governance.ensureDatabase).not.toHaveBeenCalled()
    expect(h.append).not.toHaveBeenCalled()
    expect(h.lines()).toEqual([])
  })

  it.each([
    ['--all with only customers that are skipped', ['--all'], [GAMMA, row(4, 'delta-town', 'deleting')]],
    ['a slug whose customer is skipped', ['gamma-town'], [GAMMA]],
  ] as const)('%s exits 1', async (_name, target, rows) => {
    const h = harness([...rows], [...target, '--operator', OPERATOR])

    await governanceEnsureVerb('governance-ensure', h.ctx)

    expect(h.lines()).toHaveLength(rows.length)
    for (const r of rows) expect(h.lineOf(r)).toEqual([expect.stringContaining('skipped')])
    expect(process.exitCode).toBe(1)
  })

  it.each([[[]], [['--check']]])('--all with no customer at all exits 1 (extra flags: %j)', async (extra) => {
    const h = harness([], ['--all', '--operator', OPERATOR, ...extra])

    await governanceEnsureVerb('governance-ensure', h.ctx)

    expect(process.exitCode).toBe(1)
  })

  it.each([
    ['neither a slug nor --all', ['--operator', OPERATOR]],
    ['a slug and --all', ['alpha-town', '--all', '--operator', OPERATOR]],
    ['two slugs', ['alpha-town', 'beta-town', '--operator', OPERATOR]],
    ['no --operator', ['--all']],
    ['--operator without a value', ['--all', '--operator']],
    ['an operator that is not a uuid', ['--all', '--operator', 'someone']],
    ['a misspelt flag', ['--all', '--operator', OPERATOR, '--chek']],
  ])('refuses %s as usage, before anything is opened', async (_name, args) => {
    const h = harness([ALPHA, BETA], args)

    await expect(governanceEnsureVerb('governance-ensure', h.ctx)).rejects.toThrow(/^usage: /)

    expect(h.withDeps).not.toHaveBeenCalled()
    expect(h.listSlugs).not.toHaveBeenCalled()
  })
})

describe('governance-ensure in tenant-provision.ts', () => {
  const source = () => readFileSync(join(process.cwd(), 'scripts', 'tenant-provision.ts'), 'utf8')

  it('main() dispatches the verb with the governance server required', () => {
    const src = source()
    const main = src.slice(src.indexOf('async function main()'))
    const arm = main.match(/case 'governance-ensure':[\s\S]*?(?=\n    (?:case |default:))/)
    expect(arm, 'a case arm for governance-ensure in main()').not.toBeNull()
    const body = arm![0]
    expect(body).toContain('return governanceEnsureVerb(verb')
    expect(body).toContain('needGovernance: true')
    expect(body).toContain('process.argv.slice(3)')
  })

  it('lists the verb in USAGE', () => {
    expect(source()).toContain('${GOVERNANCE_ENSURE_USAGE}')
  })
})
