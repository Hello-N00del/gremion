// The database roles `gremion-tenant init` makes for the control panel and for
// gremion-ui, against a recording stand-in for the admin connection (no
// database). The refusals against a real server are in
// integration/pg-roles.int.test.ts.
import type { Sql } from '@gremion/db'
import { describe, expect, it } from 'vitest'
import { ensureAccessReader, ensureCouncilRequester, ensurePanelRequester } from '../src/index.ts'

/** Ends a run at the statement the test asks for: what follows needs a real server. */
class Stop extends Error {}

/** A role the stand-in server already holds under the wanted name. */
interface Held {
  superuser?: boolean
  owned?: number
  members?: number
  memberOf?: string[]
}

const ROLE_STATEMENT = /^(CREATE|ALTER) ROLE .* PASSWORD /

function server(held?: Held, stopAt: RegExp = ROLE_STATEMENT) {
  const sent: { text: string; params: unknown[]; inTx: boolean }[] = []
  const answer = async (text: string, params: unknown[], inTx: boolean): Promise<unknown[]> => {
    const q = text.replace(/\s+/g, ' ').trim()
    sent.push({ text: q, params, inTx })
    if (/to_reg(class|procedure)/.test(q)) return [{ present: true }]
    if (q.startsWith('SELECT format($1')) {
      let i = 1
      return [{ q: String(params[0]).replace(/%([IL])/g, (_, k) => (k === 'L' ? `'${String(params[i++])}'` : `"${String(params[i++])}"`)) }]
    }
    if (stopAt.test(q)) throw new Stop()
    if (q.startsWith('SELECT r.rolname AS r FROM pg_auth_members')) return (held?.memberOf ?? []).map((r) => ({ r }))
    if (/FROM (pg_catalog\.)?pg_roles/.test(q)) {
      // only the wanted role is held; a marker role is always there already
      if (params.some((p) => String(p).startsWith('plt_'))) return [{ '?column?': 1 }]
      return held ? [{ su: held.superuser ?? false, owned: held.owned ?? 0, members: held.members ?? 0 }] : []
    }
    return []
  }
  // the pool and a transaction are two handles, so that each statement says which one sent it
  const handle = (inTx: boolean) => {
    const h = ((strings: TemplateStringsArray, ...values: unknown[]) =>
      answer(strings.reduce((a, s, i) => `${a}$${i}${s}`), values, inTx)) as unknown as Record<string, unknown>
    h.unsafe = (text: string, params: unknown[] = []) => answer(text, params, inTx)
    h.end = async () => {}
    return h
  }
  const sql = handle(false)
  sql.begin = async (fn: (tx: unknown) => Promise<unknown>) => {
    sent.push({ text: 'BEGIN', params: [], inTx: false })
    const out = await fn(handle(true))
    sent.push({ text: 'COMMIT', params: [], inTx: false })
    return out
  }
  return { sql: sql as unknown as Sql, sent }
}

const PASSWORD = 'generated-password-0123456789'

const MAKERS = [
  {
    name: 'ensurePanelRequester',
    memberOf: ['plt_panel_requester'],
    setting: 'PANEL_DB_PASSWORD',
    run: (sql: Sql, password = PASSWORD) =>
      ensurePanelRequester({ kernelAdmin: sql, openAdminOn: () => sql, role: 'panel_role', password, controlDatabase: 'control' }),
  },
  {
    name: 'ensureAccessReader',
    memberOf: [],
    setting: 'UI_OAC_DB_PASSWORD',
    run: (sql: Sql, password = PASSWORD) => ensureAccessReader({ kernelAdmin: sql, openAdminOn: () => sql, password }),
  },
  {
    name: 'ensureCouncilRequester',
    memberOf: ['plt_council_requester'],
    setting: 'UI_MODULES_DB_PASSWORD',
    run: (sql: Sql, password = PASSWORD) => ensureCouncilRequester({ kernelAdmin: sql, openAdminOn: () => sql, password }),
  },
]

describe.each(MAKERS)('$name', ({ run, setting }) => {
  it('sends a SCRAM-SHA-256 verifier, and the password in no statement and no parameter', async () => {
    const s = server()
    await expect(run(s.sql)).rejects.toBeInstanceOf(Stop)
    expect(s.sent.at(-1)!.text).toMatch(/^CREATE ROLE .* PASSWORD 'SCRAM-SHA-256\$4096:/)
    expect(JSON.stringify(s.sent)).not.toContain(PASSWORD)
  })

  it('refuses a password it cannot hash, naming the setting, before it asks the server anything', async () => {
    for (const password of ['sixteen chars with spaces', `ü${PASSWORD}`]) {
      const s = server()
      await expect(run(s.sql, password)).rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining(setting) })
      expect(s.sent).toEqual([])
    }
  })
})

describe.each(MAKERS)('$name checks a role before it changes it', ({ run, memberOf }) => {
  const own = { memberOf }
  const foreign: [string, Held][] = [
    ['owns something', { ...own, owned: 1 }],
    ['has a member', { ...own, members: 1 }],
    ['is a superuser', { ...own, superuser: true }],
    ['is a member of another role', { memberOf: [...memberOf, 'k_0123_owner'] }],
    // a reader of another kind has neither marker
    ...(memberOf.length ? [['has no membership at all', { memberOf: [] }] as [string, Held]] : []),
  ]

  it.each(foreign)('refuses an existing role that %s, names a setting and only reads', async (_what, held) => {
    const s = server(held)
    await expect(run(s.sql)).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringContaining('PANEL_DB_USER') })
    expect(s.sent.filter((x) => !x.text.startsWith('SELECT '))).toEqual([])
  })

  it('points a refusal to the page that says what makes a role its own', async () => {
    await expect(run(server({ ...own, owned: 1 }).sql)).rejects.toMatchObject({ message: expect.stringContaining('docs/ops/pooled-stack-layout.md') })
  })

  it('takes its own role again on a second run', async () => {
    // pg_auth_members may hold more than one row for one pair of roles
    const s = server({ memberOf: [...memberOf, ...memberOf] })
    await expect(run(s.sql)).rejects.toBeInstanceOf(Stop)
    expect(s.sent.at(-1)!.text).toMatch(/^ALTER ROLE .* PASSWORD 'SCRAM-SHA-256\$/)
  })
})

describe.each(MAKERS.filter((m) => m.name !== 'ensurePanelRequester'))('$name, whose role name is fixed', ({ run, memberOf }) => {
  it('names every setting that can give the name to another role of the server', async () => {
    const refusal = (await run(server({ memberOf, owned: 1 }).sql).catch((e: unknown) => e)) as Error
    for (const setting of ['PLATFORM_DB_USER', 'GREMION_DB_USER', 'CONTROL_DB_USER', 'KEYCLOAK_DB_USER', 'PANEL_DB_USER', 'KERNEL_API_DB_USER', 'UI_ENABLEMENT_DB_USER']) {
      expect(refusal.message).toContain(setting)
    }
  })
})

describe.each(MAKERS.filter((m) => m.memberOf.length))('$name', ({ run }) => {
  it('makes a new role and its marker membership in one transaction', async () => {
    // a role left without its marker would be refused by every later run
    const s = server(undefined, /^GRANT "plt_/)
    await expect(run(s.sql)).rejects.toBeInstanceOf(Stop)
    const the = (re: RegExp) => s.sent.filter((x) => re.test(x.text))
    expect(the(/^CREATE ROLE .* PASSWORD /)).toEqual([expect.objectContaining({ inTx: true })])
    expect(the(/^GRANT "plt_/)).toEqual([expect.objectContaining({ inTx: true })])
    expect(the(/^COMMIT$/)).toEqual([])
  })
})
