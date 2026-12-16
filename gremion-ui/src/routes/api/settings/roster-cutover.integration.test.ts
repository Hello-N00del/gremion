// The roster cutover route (user management, U7) against the app database and the kernel model: who may call it, the second factor, what each
// action answers and audits, and that a body never carries a name or an address.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'
import { getDb } from '$lib/server/db'
import { accounts, fakeKc, legacy, realmKc, resetRosterWorld, sub } from '$lib/server/roster/testing/backfill-world'

const h = vi.hoisted(() => ({ kc: null as unknown }))

// the Keycloak of the customer: a stand-in that serves both the backfill's reads and the realm projection's writes
vi.mock('$lib/server/keycloak-admin', async (orig) => ({ ...(await orig<typeof import('$lib/server/keycloak-admin')>()), getKeycloakAdminClientForCurrentTenant: () => h.kc }))
// the wrapper is tested on its own (shadow.test.ts): here the old gate (it-admin) stands for it, as it does before the first backfill
vi.mock('$lib/rights/check', async (orig) => {
  const real = await orig<typeof import('$lib/rights/check')>()
  return { ...real, checkRight: async (_e: unknown, user: { roles: string[] }) => user.roles.includes('it-admin') }
})

import { GET, POST } from './roster-cutover/+server'

const USER = '0192f3e0-1a2b-7c3d-8e4f-0123456789a1'
const now = () => Math.floor(Date.now() / 1000)
const user = (roles: Role[], loa = 2, authTime = now()) => ({ id: USER, roles, groups: [], loa, authTime })
const post = (u: ReturnType<typeof user> | null, body: unknown) =>
  POST({ locals: { user: u }, request: new Request('http://localhost/api/settings/roster-cutover', { method: 'POST', body: JSON.stringify(body) }), url: new URL('http://localhost/api/settings/roster-cutover') } as never)
const get = (u: ReturnType<typeof user> | null) => GET({ locals: { user: u }, url: new URL('http://localhost/api/settings/roster-cutover') } as never)
const audits = async (field: string) => (await getDb()`SELECT user_id, new_value FROM audit_log WHERE field = ${field} ORDER BY id`) as unknown as { user_id: string; new_value: string }[]

beforeEach(async () => {
  await resetRosterWorld()
  const admin = sub()
  const member = sub()
  const council = await legacy.unit({ name: 'Council', kind: 'council' })
  await legacy.member({ unit: council, sub: member, type: 'elected', voting: true })
  h.kc = { ...fakeKc({ users: accounts(admin, member), roles: { 'council-admin': [admin] } }), ...realmKc().kc }
}, 120_000)

describe('who may call it', () => {
  it('a caller who is not allowed gets 403 (GET and POST) and nothing happens', async () => {
    expect((await get(user([Role.Member]))).status).toBe(403)
    expect((await post(user([Role.CouncilAdmin]), { action: 'preview' })).status).toBe(403)
    expect((await post(null, { action: 'preview' })).status).toBe(403)
  })

  it('POST without a fresh second factor is 401 STEP_UP_REQUIRED', async () => {
    const res = await post(user([Role.ITAdmin], 1), { action: 'preview' })
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ error: 'STEP_UP_REQUIRED' })
    expect((await post(user([Role.ITAdmin], 2, now() - 3600), { action: 'preview' })).status).toBe(401)
  })

  it('an it-admin who holds no grant (nothing is backfilled yet) can read the state and preview: the bootstrap', async () => {
    const s = await get(user([Role.ITAdmin]))
    expect(s.status).toBe(200)
    expect(await s.json()).toMatchObject({ success: true, source: 'app', lastRun: null })
    const p = await post(user([Role.ITAdmin]), { action: 'preview' })
    expect(p.status).toBe(200)
    expect(await p.json()).toMatchObject({ success: true, action: 'preview', result: 'ok' })
  })
})

describe('the actions', () => {
  it('refuses an action that is not one, and force-rollback without confirm (400)', async () => {
    for (const body of [{ action: 'nope' }, {}, 'x', { action: 'force-rollback' }, { action: 'force-rollback', confirm: 'yes' }]) {
      expect((await post(user([Role.ITAdmin]), body)).status, JSON.stringify(body)).toBe(400)
    }
  })

  it('each action writes one roster.cutover.<action> audit entry: the administration body, the run, the result; no address in the entry or the response', async () => {
    const seen: string[] = []
    for (const [body, field, result] of [
      [{ action: 'preview' }, 'roster.cutover.preview', 'ok'],
      [{ action: 'run' }, 'roster.cutover.run', 'ok'],
      [{ action: 'flip' }, 'roster.cutover.flip', 'ok'],
      [{ action: 'rollback' }, 'roster.cutover.rollback', 'ok'],
      [{ action: 'flip' }, 'roster.cutover.flip', 'ok'],
      [{ action: 'force-rollback', confirm: 'restored' }, 'roster.cutover.rollback', 'forced'],
    ] as const) {
      const before = (await audits(field)).length
      const res = await post(user([Role.ITAdmin]), body)
      const text = await res.text()
      expect(res.status, `${body.action}: ${text.slice(0, 200)}`).toBe(200)
      const json = JSON.parse(text)
      expect(json).toMatchObject({ success: true, result })
      expect(text).not.toContain('@')
      expect(json.report?.adminSubjects).toBeUndefined()
      const rows = await audits(field)
      expect(rows.length).toBe(before + 1)
      const last = rows.at(-1)!
      expect(last.user_id).toBe(USER)
      expect(last.new_value).toMatch(new RegExp(`^[0-9a-f-]{36}:${json.runId}:${result}$`))
      seen.push(body.action)
    }
    expect(seen).toEqual(['preview', 'run', 'flip', 'rollback', 'flip', 'force-rollback'])
  })

  it('a refusal is a 409 with its code; the second flip says already_flipped', async () => {
    expect((await post(user([Role.ITAdmin]), { action: 'flip' })).status).toBe(200)
    const again = await post(user([Role.ITAdmin]), { action: 'flip' })
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ success: false, code: 'already_flipped', result: 'refused:already_flipped' })
  })

  it('a failure that is not a refusal is 503 cutover_failed and names nothing', async () => {
    h.kc = { ...(h.kc as object), getUser: async () => Promise.reject(new Error('boom: user@example.org')), listRealmRoleMembers: async () => [] }
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await post(user([Role.ITAdmin]), { action: 'run' })
      expect(res.status).toBe(503)
      const text = await res.text()
      expect(text).toContain('cutover_failed')
      expect(text).not.toContain('@')
    } finally {
      err.mockRestore()
    }
  })
})
