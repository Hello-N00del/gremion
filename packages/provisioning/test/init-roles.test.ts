// The database roles `gremion-tenant init` makes for the control panel and for
// gremion-ui, against a recording stand-in for the admin connection (no
// database). The refusals against a real server are in
// integration/pg-roles.int.test.ts.
import type { Sql } from '@gremion/db'
import { describe, expect, it } from 'vitest'
import { ensureAccessReader, ensureCouncilRequester, ensurePanelRequester } from '../src/index.ts'

/** Ends a run at the first role statement: what follows it needs a real server. */
class Stop extends Error {}

/** A role the stand-in server already holds under the wanted name. */
interface Held {
  superuser?: boolean
  owned?: number
  members?: number
  memberOf?: string[]
}

function server(held?: Held) {
  const sent: { text: string; params: unknown[] }[] = []
  const answer = async (text: string, params: unknown[]): Promise<unknown[]> => {
    const q = text.replace(/\s+/g, ' ').trim()
    sent.push({ text: q, params })
    if (/to_reg(class|procedure)/.test(q)) return [{ present: true }]
    if (q.startsWith('SELECT format($1')) {
      let i = 1
      return [{ q: String(params[0]).replace(/%([IL])/g, (_, k) => (k === 'L' ? `'${params[i++]}'` : `"${params[i++]}"`)) }]
    }
    if (/^(CREATE|ALTER) ROLE .* PASSWORD /.test(q)) throw new Stop()
    if (q.startsWith('SELECT r.rolname AS r FROM pg_auth_members')) return (held?.memberOf ?? []).map((r) => ({ r }))
    if (/FROM (pg_catalog\.)?pg_roles/.test(q)) {
      // only the wanted role is held; a marker role is always there already
      if (params.some((p) => String(p).startsWith('plt_'))) return [{ '?column?': 1 }]
      return held ? [{ su: held.superuser ?? false, owned: held.owned ?? 0, members: held.members ?? 0 }] : []
    }
    return []
  }
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) =>
    answer(strings.reduce((a, s, i) => `${a}$${i}${s}`), values)) as unknown as Record<string, unknown>
  sql.unsafe = (text: string, params: unknown[] = []) => answer(text, params)
  sql.end = async () => {}
  sql.begin = async (fn: (tx: unknown) => Promise<unknown>) => {
    sent.push({ text: 'BEGIN', params: [] })
    const out = await fn(sql)
    sent.push({ text: 'COMMIT', params: [] })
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
