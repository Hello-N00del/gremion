// The two settings routes of the rights core (user management, U5, U15a) against the app database AND the kernel model, with the REAL
// shared check (no mock of checkRight, canStrict or kernelRead): the rights mode write (it-admin, fresh second factor, audited with the
// administration body's id) and the shadow log read (counts, `since`).
//
// The caller is a person who holds the it_admin grant, so the old gate and can() agree and a call writes no shadow row of its own.
// The shared database: every file runs one after another against ONE database. resetRosterWorld rebuilds the kernel model and clears the
// roster flags; afterAll leaves no flag behind.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { Role } from '$lib/auth/types'
import { getDb } from '$lib/server/db'
import { resetRolloutCacheForTest, setRollout } from '$lib/server/rollout'
import { NIL_UUID } from '$lib/server/roster/cutover'
import { kernelWrite, systemWriter } from '$lib/server/roster/system-writer'
import { resetRosterWorld } from '$lib/server/roster/testing/backfill-world'

import { POST } from './rights-mode/+server'
import { GET } from './rights-shadow/+server'

let USER: string
let VERWALTUNG: string
const now = () => Math.floor(Date.now() / 1000)
const user = (roles: Role[], loa = 2, authTime = now(), id = USER) => ({ id, roles, groups: [], loa, authTime })
type U = ReturnType<typeof user>
const post = (u: U | null, body: unknown) =>
  POST({ locals: { user: u }, request: new Request('http://localhost/api/settings/rights-mode', { method: 'POST', body: JSON.stringify(body) }), url: new URL('http://localhost/api/settings/rights-mode') } as never)
const get = (u: U | null, query = '') =>
  GET({ locals: { user: u }, url: new URL(`http://localhost/api/settings/rights-shadow${query}`) } as never)

const flag = async (key: string) => ((await getDb()`SELECT value, set_by FROM rollout_flag WHERE key = ${key}`) as unknown as { value: string; set_by: string }[])[0]
const audits = async (newValue: string) =>
  (await getDb()`SELECT user_id, field, old_value, new_value FROM audit_log WHERE field = 'rights.mode.set' AND new_value = ${newValue}`) as unknown as { user_id: string; old_value: string | null; new_value: string }[]

/** A person who holds a customer-scoped role (or none), as an account with that Keycloak subject. */
async function person(role: string | null): Promise<string> {
  const sub = randomUUID()
  const personId = await kernelWrite((tx) => systemWriter(tx).ensurePerson(sub, { name: 'P', email: `${sub.slice(0, 8)}@example.org` }))
  if (role !== null) {
    await kernelWrite(async (tx) => {
      const w = systemWriter(tx)
      await w.grantCustomerRole(personId, role, await w.ensureAdministrationBody())
    })
  }
  return sub
}

beforeEach(async () => {
  await resetRosterWorld()
  await getDb()`DELETE FROM rights_shadow_log`
  // the roster lives in the kernel model; the administration body exists once someone holds a customer-scoped role in it
  await setRollout('roster.source', 'kernel', 'test')
  USER = await person('it_admin')
  VERWALTUNG = await kernelWrite((tx) => systemWriter(tx).ensureAdministrationBody())
  resetRolloutCacheForTest()
}, 120_000)
afterAll(async () => {
  await getDb()`DELETE FROM rollout_flag`
  await getDb()`DELETE FROM rights_shadow_log`
  resetRolloutCacheForTest()
})

describe('POST /api/settings/rights-mode', () => {
  it('refuses a caller who is not allowed (403) and nobody (403)', async () => {
    expect((await post(user([Role.Member]), { module: 'kernel', mode: 'decide' })).status).toBe(403)
    expect((await post(user([Role.Member]), { module: 'kernel', mode: 'shadow' })).status).toBe(403)
    expect((await post(null, { module: 'kernel', mode: 'decide' })).status).toBe(403)
    expect(await flag('rights.mode.kernel')).toBeUndefined()
  })

  it('without a fresh second factor: 401 STEP_UP_REQUIRED, nothing written, in both directions', async () => {
    for (const mode of ['decide', 'shadow']) {
      const res = await post(user([Role.ITAdmin], 1), { module: 'kernel', mode })
      expect(res.status, mode).toBe(401)
      expect(await res.json()).toMatchObject({ error: 'STEP_UP_REQUIRED' })
      expect((await post(user([Role.ITAdmin], 2, now() - 3600), { module: 'kernel', mode })).status, mode).toBe(401)
    }
    expect(await flag('rights.mode.kernel')).toBeUndefined()
  })

  it('with it: the flag is written and exactly one audit entry names the body, the module and the mode, and no address', async () => {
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

  it('refuses decide while there is no administration body (the roster is not in the kernel yet): 409, nothing written', async () => {
    await resetRosterWorld() // a kernel model with nobody in it
    await setRollout('roster.source', 'kernel', 'test')
    resetRolloutCacheForTest()
    const res = await post(user([Role.ITAdmin]), { module: 'kernel', mode: 'decide' })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'no_administration_body' })
    expect(await flag('rights.mode.kernel')).toBeUndefined()
  })

  it('refuses decide while there is no kernel model at all: 503 roster_unreadable, nothing written', async () => {
    await getDb().unsafe('DROP SCHEMA IF EXISTS idt CASCADE')
    const res = await post(user([Role.ITAdmin]), { module: 'kernel', mode: 'decide' })
    expect(res.status).toBe(503)
    expect(await flag('rights.mode.kernel')).toBeUndefined()
  })
})

describe('(a) decide needs roster.source = kernel, read fresh inside the writing transaction', () => {
  it('an administration body that outlives a rollback proves nothing: 409 roster_not_cut_over, nothing written, no audit entry', async () => {
    await setRollout('roster.source', 'app', 'test')
    resetRolloutCacheForTest()
    const before = (await audits(`${VERWALTUNG}:board:decide`)).length
    const res = await post(user([Role.ITAdmin]), { module: 'board', mode: 'decide' })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'roster_not_cut_over' })
    expect(await flag('rights.mode.board')).toBeUndefined()
    expect(await audits(`${VERWALTUNG}:board:decide`)).toHaveLength(before)
  })

  it('the flag in a stale process cache does not decide: a flip to app that committed a moment ago is seen (the fresh read)', async () => {
    // the cache says kernel (the beforeEach read it), the database says app
    expect((await post(user([Role.ITAdmin]), { module: 'board', mode: 'decide' })).status).toBe(200)
    await getDb()`UPDATE rollout_flag SET value = 'app' WHERE key = 'roster.source'`
    const res = await post(user([Role.ITAdmin]), { module: 'votes', mode: 'decide' })
    expect(res.status).toBe(409)
    expect(await flag('rights.mode.votes')).toBeUndefined()
  })

  it('with the roster in the kernel model a module other than kernel goes to decide', async () => {
    expect((await post(user([Role.ITAdmin]), { module: 'board', mode: 'decide' })).status).toBe(200)
    expect(await flag('rights.mode.board')).toMatchObject({ value: 'decide' })
  })

  it('shadow does not need the roster in the kernel model', async () => {
    await setRollout('roster.source', 'app', 'test')
    resetRolloutCacheForTest()
    expect((await post(user([Role.ITAdmin]), { module: 'board', mode: 'shadow' })).status).toBe(200)
  })
})

describe('(b) decide for the module kernel is refused when the caller would not pass idt.settings.manage', () => {
  it('an it-admin by role who holds no grant: 409 settings_right_missing, the flag stays shadow', async () => {
    const lockedOut = await person(null)
    const res = await post(user([Role.ITAdmin], 2, now(), lockedOut), { module: 'kernel', mode: 'decide' })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'settings_right_missing' })
    expect(await flag('rights.mode.kernel')).toBeUndefined()
  })

  it('a caller who is no person of the kernel model at all is refused the same way', async () => {
    const res = await post(user([Role.ITAdmin], 2, now(), randomUUID()), { module: 'kernel', mode: 'decide' })
    expect(res.status).toBe(409)
  })

  it('the same caller may flip another module (the settings routes do not depend on it)', async () => {
    const lockedOut = await person(null)
    expect((await post(user([Role.ITAdmin], 2, now(), lockedOut), { module: 'board', mode: 'decide' })).status).toBe(200)
  })

  it('a caller who holds the grant passes', async () => {
    expect((await post(user([Role.ITAdmin]), { module: 'kernel', mode: 'decide' })).status).toBe(200)
  })
})

describe('(c) switching back to shadow is always possible for an it-admin with a fresh login, by the OLD role gate', () => {
  it('in decide mode, the gate of the kernel module is can(): a caller who lost the grant is refused everything else but may go back', async () => {
    expect((await post(user([Role.ITAdmin]), { module: 'kernel', mode: 'decide' })).status).toBe(200)
    const lost = await person(null)
    const asLost = (mode: string, module = 'kernel') => post(user([Role.ITAdmin], 2, now(), lost), { module, mode })
    // can() decides now: another flip is refused
    expect((await asLost('decide', 'board')).status).toBe(403)
    expect(await flag('rights.mode.board')).toBeUndefined()
    // the way back is the old role alone
    const res = await asLost('shadow')
    expect(res.status).toBe(200)
    expect(await flag('rights.mode.kernel')).toMatchObject({ value: 'shadow', set_by: lost })
    expect(await audits(`${VERWALTUNG}:kernel:shadow`)).toHaveLength(1) // a new body id in every world
  })

  it('when the kernel model cannot be read: the way back goes through and the audit entry names the nil scope; the way forward answers 503', async () => {
    expect((await post(user([Role.ITAdmin]), { module: 'board', mode: 'decide' })).status).toBe(200)
    // the audit trail is append-only and outlives a test run: count what this call adds
    const before = (await audits(`${NIL_UUID}:board:shadow`)).length
    await getDb().unsafe('DROP SCHEMA IF EXISTS idt CASCADE')
    const forward = await post(user([Role.ITAdmin]), { module: 'votes', mode: 'decide' })
    expect(forward.status).toBe(503)
    const back = await post(user([Role.ITAdmin]), { module: 'board', mode: 'shadow' })
    expect(back.status).toBe(200)
    expect(await flag('rights.mode.board')).toMatchObject({ value: 'shadow' })
    const rows = await audits(`${NIL_UUID}:board:shadow`)
    expect(rows).toHaveLength(before + 1)
    expect(rows.at(-1)).toMatchObject({ old_value: 'decide', user_id: USER })
  })

  it('the literal lock-out: the kernel module decides and the kernel model cannot be read; the it-admin goes back to shadow, audited with the nil scope, and can() is the gate of nothing they need', async () => {
    expect((await post(user([Role.ITAdmin]), { module: 'kernel', mode: 'decide' })).status).toBe(200)
    await getDb().unsafe('DROP SCHEMA IF EXISTS idt CASCADE')
    const before = (await audits(`${NIL_UUID}:kernel:shadow`)).length
    // the shared check is closed (can() cannot be asked), so every other flip is refused ...
    expect((await post(user([Role.ITAdmin]), { module: 'board', mode: 'decide' })).status).toBe(403)
    // ... and the way back for the kernel module itself is open
    const back = await post(user([Role.ITAdmin]), { module: 'kernel', mode: 'shadow' })
    expect(back.status).toBe(200)
    expect(await flag('rights.mode.kernel')).toMatchObject({ value: 'shadow', set_by: USER })
    const rows = await audits(`${NIL_UUID}:kernel:shadow`)
    expect(rows).toHaveLength(before + 1)
    expect(rows.at(-1)).toMatchObject({ old_value: 'decide', user_id: USER })
  })

  it('still needs the old role and the step-up: a member and a stale login are refused', async () => {
    await setRollout('rights.mode.board', 'decide', 'test')
    expect((await post(user([Role.Member]), { module: 'board', mode: 'shadow' })).status).toBe(403)
    expect((await post(user([Role.CouncilAdmin]), { module: 'board', mode: 'shadow' })).status).toBe(403)
    expect((await post(user([Role.ITAdmin], 2, now() - 3600), { module: 'board', mode: 'shadow' })).status).toBe(401)
    expect(await flag('rights.mode.board')).toMatchObject({ value: 'decide' })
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
