// The two settings routes of the rights core (user management, U5) against the app database: the rights mode write (it-admin,
// fresh second factor, audited with the administration body's id) and the shadow log read (counts, `since`).
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'
import { getDb } from '$lib/server/db'
import { resetRolloutCacheForTest } from '$lib/server/rollout'

const VERWALTUNG = '0192f3e0-1a2b-7c3d-8e4f-0123456789d1'
const h = vi.hoisted(() => ({ body: null as string | null, failRead: false }))

// the kernel model is not part of the app test database: the administration body is what this stand-in answers
vi.mock('$lib/server/roster/kernel-read', () => ({ kernelRead: async (fn: (tx: unknown) => unknown) => (h.failRead ? Promise.reject(new Error('connection lost')) : fn(async () => (h.body === null ? [] : [{ body_id: h.body }]))) }))
// the wrapper is tested on its own (shadow.test.ts): here the old gate (it-admin) stands for it
vi.mock('$lib/rights/check', async (orig) => {
  const real = await orig<typeof import('$lib/rights/check')>()
  return { ...real, checkRight: async (_e: unknown, user: { roles: string[] }) => user.roles.includes('it-admin') }
})

import { POST } from './rights-mode/+server'
import { GET } from './rights-shadow/+server'

const USER = '0192f3e0-1a2b-7c3d-8e4f-0123456789a1'
const now = () => Math.floor(Date.now() / 1000)
const user = (roles: Role[], loa = 2, authTime = now()) => ({ id: USER, roles, groups: [], loa, authTime })
const post = (u: ReturnType<typeof user> | null, body: unknown) =>
  POST({ locals: { user: u }, request: new Request('http://localhost/api/settings/rights-mode', { method: 'POST', body: JSON.stringify(body) }), url: new URL('http://localhost/api/settings/rights-mode') } as never)
const get = (u: ReturnType<typeof user> | null, query = '') =>
  GET({ locals: { user: u }, url: new URL(`http://localhost/api/settings/rights-shadow${query}`) } as never)

const flag = async (key: string) => ((await getDb()`SELECT value, set_by FROM rollout_flag WHERE key = ${key}`) as unknown as { value: string; set_by: string }[])[0]
const audits = async (newValue: string) =>
  (await getDb()`SELECT user_id, field, old_value, new_value FROM audit_log WHERE field = 'rights.mode.set' AND new_value = ${newValue}`) as unknown as { user_id: string; old_value: string | null; new_value: string }[]

beforeEach(async () => {
  h.body = VERWALTUNG
  await getDb()`DELETE FROM rollout_flag WHERE key LIKE 'rights.mode.%'`
  await getDb()`DELETE FROM rights_shadow_log`
  resetRolloutCacheForTest()
})
afterAll(async () => {
  await getDb()`DELETE FROM rollout_flag WHERE key LIKE 'rights.mode.%'`
  await getDb()`DELETE FROM rights_shadow_log`
})

describe('POST /api/settings/rights-mode', () => {
  it('refuses a caller who is not allowed (403) and nobody (403)', async () => {
    expect((await post(user([Role.Member]), { module: 'kernel', mode: 'decide' })).status).toBe(403)
    expect((await post(null, { module: 'kernel', mode: 'decide' })).status).toBe(403)
    expect(await flag('rights.mode.kernel')).toBeUndefined()
  })

  it('without a fresh second factor: 401 STEP_UP_REQUIRED, nothing written', async () => {
    const res = await post(user([Role.ITAdmin], 1), { module: 'kernel', mode: 'decide' })
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ error: 'STEP_UP_REQUIRED' })
    const stale = await post(user([Role.ITAdmin], 2, now() - 3600), { module: 'kernel', mode: 'decide' })
    expect(stale.status).toBe(401)
    expect(await flag('rights.mode.kernel')).toBeUndefined()
  })

  it('with it: the flag is written and exactly one audit entry names the body, the module and the mode, and no address', async () => {
    // the audit trail is append-only and outlives a test run: count what this call adds
    const before = (await audits(`${VERWALTUNG}:kernel:decide`)).length
    const res = await post(user([Role.ITAdmin]), { module: 'kernel', mode: 'decide' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, module: 'kernel', mode: 'decide', previous: 'shadow' })
    expect(await flag('rights.mode.kernel')).toEqual({ value: 'decide', set_by: USER })
    const rows = await audits(`${VERWALTUNG}:kernel:decide`)
    expect(rows).toHaveLength(before + 1)
    expect(rows.at(-1)).toMatchObject({ user_id: USER, old_value: 'shadow' })
    expect(rows.at(-1)!.new_value).not.toContain('@')
    // and back: the previous value is the audited old value
    const beforeBack = (await audits(`${VERWALTUNG}:kernel:shadow`)).length
    expect((await post(user([Role.ITAdmin]), { module: 'kernel', mode: 'shadow' })).status).toBe(200)
    const back = await audits(`${VERWALTUNG}:kernel:shadow`)
    expect(back).toHaveLength(beforeBack + 1)
    expect(back.at(-1)).toMatchObject({ old_value: 'decide' })
  })

  it('refuses a module the check map does not know and a mode that is not one (400), writes nothing', async () => {
    for (const body of [{ module: 'nope', mode: 'decide' }, { module: 'kernel', mode: 'maybe' }, { module: 'kernel' }, {}, 'x']) {
      expect((await post(user([Role.ITAdmin]), body)).status, JSON.stringify(body)).toBe(400)
    }
    expect(await flag('rights.mode.kernel')).toBeUndefined()
  })

  it('refuses while there is no administration body (the roster is not in the kernel yet): 409, nothing written', async () => {
    h.body = null
    const res = await post(user([Role.ITAdmin]), { module: 'kernel', mode: 'decide' })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'no_administration_body' })
    expect(await flag('rights.mode.kernel')).toBeUndefined()
  })
})

describe('POST /api/settings/rights-mode when the roster cannot be read', () => {
  it('answers 503 roster_unreadable and writes nothing', async () => {
    h.failRead = true
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await post(user([Role.ITAdmin]), { module: 'kernel', mode: 'decide' })
      expect(res.status).toBe(503)
      expect(await res.json()).toMatchObject({ code: 'roster_unreadable' })
      expect(await flag('rights.mode.kernel')).toBeUndefined()
    } finally {
      h.failRead = false
      err.mockRestore()
    }
  })
})

describe('GET /api/settings/rights-shadow', () => {
  const row = (at: string, site: string, old: boolean, neu: boolean, tag = 'shadow') =>
    getDb()`INSERT INTO rights_shadow_log (at, site, module, right_key, scope_kind, user_id, old_allow, new_allow, tag)
            VALUES (${at}::timestamptz, ${site}, 'kernel', 'idt.portal.manage', 'customer', ${USER}::uuid, ${old}, ${neu}, ${tag})`

  it('refuses a caller who is not allowed', async () => {
    expect((await get(user([Role.Member]))).status).toBe(403)
  })

  it('counts the disagreements per module, site, right, answers and tag; `since` leaves out the older rows', async () => {
    await row('2026-01-01T00:00:00Z', 'a#load:load:1', true, false)
    await row('2026-03-01T00:00:00Z', 'a#load:load:1', true, false)
    await row('2026-03-01T00:00:00Z', 'a#load:load:1', true, false)
    await row('2026-03-02T00:00:00Z', 'a#load:load:1', false, true, 'legacy_or_can')
    const all = await (await get(user([Role.ITAdmin]))).json()
    expect(all.counts).toEqual([
      { module: 'kernel', site: 'a#load:load:1', right: 'idt.portal.manage', old: false, new: true, tag: 'legacy_or_can', count: 1 },
      { module: 'kernel', site: 'a#load:load:1', right: 'idt.portal.manage', old: true, new: false, tag: 'shadow', count: 3 },
    ])
    const since = await (await get(user([Role.ITAdmin]), '?since=2026-02-01T00:00:00Z')).json()
    expect(since.since).toBe('2026-02-01T00:00:00.000Z')
    expect(since.counts.map((c: { count: number }) => c.count)).toEqual([1, 2])
  })

  it('a since that is not a timestamp is a 400', async () => {
    expect((await get(user([Role.ITAdmin]), '?since=yesterday')).status).toBe(400)
  })
})
