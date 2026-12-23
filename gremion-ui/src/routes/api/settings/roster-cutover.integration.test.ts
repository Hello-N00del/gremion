// The roster cutover route (user management, U7) against the app database and the kernel model: who may call it, the second factor, what each
// action answers and audits, and that a body never carries a name or an address.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'
import { getDb } from '$lib/server/db'
import { KcAdminError, KeycloakAdminClient } from '$lib/server/keycloak-admin'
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

// A realm without the finance module has no `finance` and no `auditor` role, and Keycloak answers 404 for the holders and the carrying groups of a role the
// realm does not have. The route hands the tenant's own KeycloakAdminClient to the cutover as it is: the 404 comes out of the client's request path as a
// KcAdminError and is read as "nobody holds it" where the holders are gathered, for preview, run and flip alike. Everything else still fails (503, nothing claimed).
describe('a realm without the finance and auditor roles', () => {
  const realFetch = globalThis.fetch
  /** The stand-in the outer beforeEach made: the source of every answer the real client is not made to give (a client built from a client would answer from itself). */
  let standIn: Record<string, (...a: unknown[]) => Promise<unknown>>
  beforeEach(() => {
    standIn = h.kc as typeof standIn
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    globalThis.fetch = realFetch
  })

  /**
   * The route's own client type: a real KeycloakAdminClient whose role reads (`GET /roles/<role>/users|groups`) go through its own request path to a
   * stubbed Keycloak; `answers` gives a status for a role (404: the realm does not have it), any other role is answered from the stand-in's data.
   * Everything else the cutover calls is served by the stand-in (the accounts, the groups, the realm projection).
   */
  function routeClient(answers: Record<string, number>, over: Partial<Record<'getGroupMembers' | 'listSubGroups', (id: string) => Promise<never>>> = {}) {
    const base = standIn
    const real = new KeycloakAdminClient('http://kc-test:8080', 'r1', 'cid', 'secret')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/protocol/openid-connect/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 300 }), { status: 200 })
        const m = /\/roles\/([^/]+)\/(users|groups)\?/.exec(url)
        if (!m) return realFetch(input, init)
        const status = answers[`${m[1]}/${m[2]}`] ?? answers[m[1]!]
        if (status !== undefined) return new Response('{"error":"role not found"}', { status })
        const rows = m[2] === 'users' ? await base.listRealmRoleMembers!(m[1]) : await base.listRealmRoleGroups!(m[1])
        return new Response(JSON.stringify(rows), { status: 200 })
      }),
    )
    for (const key of ['getUser', 'listGroups', 'getGroupMembers', 'listSubGroups', 'listRealmRoles', 'listUserRoles', 'listDirectRealmRoles', 'assignRoles', 'removeRealmRoles', 'addRequiredActions', 'logoutUser', 'hasOtpCredential']) {
      const fn = over[key as 'getGroupMembers'] ?? base[key]
      vi.spyOn(real as unknown as Record<string, (...a: unknown[]) => unknown>, key).mockImplementation(fn as (...a: unknown[]) => unknown)
    }
    return real
  }

  const ABSENT = { finance: 404, auditor: 404 }
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})
  const sourceNow = async () => ((await getDb()`SELECT value FROM rollout_flag WHERE key = 'roster.source'`) as unknown as { value: string }[])[0]?.value ?? 'app'

  it('preview answers ok: nobody holds finance or auditor', async () => {
    h.kc = routeClient(ABSENT)
    const res = await post(user([Role.ITAdmin]), { action: 'preview' })
    const text = await res.text()
    expect(res.status, text.slice(0, 200)).toBe(200)
    expect(JSON.parse(text)).toMatchObject({ success: true, action: 'preview', result: 'ok', report: { admins: { council_admin: 1, finance: 0, auditor: 0 } } })
  })

  it('run answers ok', async () => {
    h.kc = routeClient(ABSENT)
    const res = await post(user([Role.ITAdmin]), { action: 'run' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, action: 'run', result: 'ok' })
  })

  it('flip answers ok and moves the roster; rollback and a second flip behave as on any realm', async () => {
    h.kc = routeClient(ABSENT)
    const flip = await post(user([Role.ITAdmin]), { action: 'flip' })
    const text = await flip.text()
    expect(flip.status, text.slice(0, 200)).toBe(200)
    expect(JSON.parse(text)).toMatchObject({ success: true, action: 'flip', result: 'ok', report: { admins: { council_admin: 1, finance: 0, auditor: 0 } } })
    expect(await sourceNow()).toBe('kernel')
    expect((await post(user([Role.ITAdmin]), { action: 'rollback' })).status).toBe(200)
    expect(await sourceNow()).toBe('app')
    expect((await post(user([Role.ITAdmin]), { action: 'flip' })).status).toBe(200)
  })

  it('only the role that is absent is read as none: the other roles of the realm are read as before', async () => {
    h.kc = routeClient({ finance: 404 })
    const res = await post(user([Role.ITAdmin]), { action: 'preview' })
    expect(res.status).toBe(200)
    expect((await res.json()).report.admins).toMatchObject({ council_admin: 1, it_admin: 0, finance: 0, auditor: 0 })
  })

  it.each([403, 500, 503])('a %i for the holders of a role stops preview, run and flip: 503 cutover_failed, the flag untouched', async (status) => {
    const err = quiet()
    try {
      for (const action of ['preview', 'run', 'flip']) {
        h.kc = routeClient({ 'finance/users': status })
        const res = await post(user([Role.ITAdmin]), { action })
        expect(res.status, action).toBe(503)
        expect(await res.json()).toMatchObject({ success: false, code: 'cutover_failed' })
      }
      expect(await sourceNow()).toBe('app')
    } finally {
      err.mockRestore()
    }
  })

  it('a 403 or a 500 for the groups that carry a role stops the flip too', async () => {
    const err = quiet()
    try {
      for (const status of [403, 500]) {
        h.kc = routeClient({ 'auditor/groups': status })
        expect((await post(user([Role.ITAdmin]), { action: 'flip' })).status).toBe(503)
      }
      expect(await sourceNow()).toBe('app')
    } finally {
      err.mockRestore()
    }
  })

  it('a 404 for the members of a group that carries a role is a failure, not an empty group', async () => {
    const err = quiet()
    try {
      // the council admin role is carried by one realm group, and the read of that group's members answers 404
      standIn.listRealmRoleGroups = async (role) => (role === 'council-admin' ? [{ id: 'g-rat', name: 'rat', path: '/rat' }] : [])
      h.kc = routeClient(ABSENT, { getGroupMembers: async () => Promise.reject(new KcAdminError(404, '')) })
      for (const action of ['preview', 'flip']) {
        const res = await post(user([Role.ITAdmin]), { action })
        expect(res.status, action).toBe(503)
        expect(await res.json()).toMatchObject({ success: false, code: 'cutover_failed' })
      }
      expect(await sourceNow()).toBe('app')
    } finally {
      err.mockRestore()
    }
  })
})
