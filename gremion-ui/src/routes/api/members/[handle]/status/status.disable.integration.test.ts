// U15a (user management, Review Focus 2): the status route against the real kernel model. A disabled person holds the floor on the very
// next can(); a failure after the first step leaves them without access; a re-enabled admin is NOT an admin again. Keycloak is a stand-in
// that remembers (its transport is the fake: the sessions that were ended are asserted on it).
import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { can } from '$lib/rights/can'
import { getDb } from '$lib/server/db'
import { resetRolloutCacheForTest, setRollout } from '$lib/server/rollout'
import { kernelWrite, systemWriter } from '$lib/server/roster/system-writer'
import { inKernel } from '$lib/server/roster/testing/idt-fixture'
import { realmKc, resetRosterWorld } from '$lib/server/roster/testing/backfill-world'

const h = vi.hoisted(() => ({ kc: null as unknown, handles: new Map<string, string>() }))
vi.mock('$lib/server/keycloak-admin', async (original) => ({ ...(await original<typeof import('$lib/server/keycloak-admin')>()), getKeycloakAdminClient: () => h.kc }))
vi.mock('$lib/server/members/resolve-handle', () => ({ resolveHandle: async (handle: string) => h.handles.get(handle) ?? null }))

import { PATCH } from './+server'

let customerId: string
beforeEach(async () => {
  customerId = (await resetRosterWorld()).customerId
  h.handles = new Map()
  // the roster lives in the kernel model (resetRosterWorld clears every flag)
  await setRollout('roster.source', 'kernel', 'test')
  resetRolloutCacheForTest()
}, 120_000)

// the shared database: later files read the flags (a roster in the kernel model, a mode), so none is left behind
afterAll(async () => {
  await getDb()`DELETE FROM rollout_flag`
  resetRolloutCacheForTest()
})

interface Person { personId: string; sub: string }
const person = async (): Promise<Person> => {
  const sub = randomUUID()
  return { sub, personId: await kernelWrite((tx) => systemWriter(tx).ensurePerson(sub, { name: 'P', email: `${sub.slice(0, 8)}@example.org` })) }
}
const grant = (personId: string, role: string) =>
  kernelWrite(async (tx) => {
    const w = systemWriter(tx)
    return w.grantCustomerRole(personId, role, await w.ensureAdministrationBody())
  })
const place = (personId: string) =>
  kernelWrite(async (tx) => {
    const w = systemWriter(tx)
    const bodyId = await w.ensureBody({ appRootId: randomUUID(), kindKey: 'referat', name: `B ${randomUUID().slice(0, 6)}` })
    const unitId = await w.ensureOrgUnit({ appUnitId: randomUUID(), bodyId, parentOrgUnitId: null, kindKey: 'committee', name: 'U' })
    await w.startMembership({ bodyId, unitId, personId, kind: 'elected_member', voting: true, validFrom: '2026-01-01' })
  })
const stateOf = async (personId: string) =>
  ((await inKernel(getDb(), customerId, (tx) => tx`SELECT account_state FROM idt.person WHERE person_id = ${personId}`)) as unknown as { account_state: string }[])[0]!.account_state
const adminBody = async () => ((await inKernel(getDb(), customerId, (tx) => tx`SELECT body_id::text AS id FROM idt.body WHERE kind_key = 'verwaltung'`)) as unknown as { id: string }[])[0]!.id
const audits = async (field: string) => (await getDb()`SELECT user_id, new_value FROM audit_log WHERE field = ${field} ORDER BY id DESC LIMIT 5`) as unknown as { user_id: string; new_value: string }[]

/** Keycloak as a stand-in that remembers; `roles` are the direct realm roles by subject. */
function keycloak(roles: Record<string, string[]> = {}) {
  const world = realmKc(roles, { otp: Object.keys(roles) })
  const enabled = new Map<string, boolean>()
  const names = new Map<string, string>()
  const kc = {
    ...world.kc,
    updateUser: async (id: string, d: { enabled: boolean }) => void enabled.set(id, d.enabled),
    getUser: async (id: string) => ({ username: names.get(id) ?? `user-${id.slice(0, 4)}` }),
  }
  h.kc = kc
  return { ...world, enabled }
}

const call = (actor: { sub: string; role: 'it-admin' | 'council-admin' }, target: Person, enabled: boolean) => {
  h.handles.set(`h-${target.sub}`, target.sub)
  return PATCH({
    params: { handle: `h-${target.sub}` },
    request: new Request('http://x', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled }) }),
    locals: { auth: async () => ({ user: { id: actor.sub, roles: [actor.role], groups: [] } }), tenant: { id: customerId } },
  } as never)
}
const asUser = (p: Person) => ({ id: p.sub })

/** Two admins and a placed member: the guard of the database needs a second council admin to let an admin go. */
async function world() {
  const council = await person()
  await grant(council.personId, 'council_admin')
  const it = await person()
  await grant(it.personId, 'it_admin')
  const second = await person()
  await grant(second.personId, 'council_admin')
  const member = await person()
  await place(member.personId)
  return { council, it, second, member }
}

describe('disable', () => {
  it('sets the account state, ends the sessions once, and the very next can() of the person is the floor', async () => {
    const w = await world()
    const { enabled, log } = keycloak()
    expect(await can(asUser(w.member), 'files.use', 'customer')).toBe(true)
    const res = await call({ sub: w.council.sub, role: 'council-admin' }, w.member, false)
    expect(res.status).toBe(200)
    expect(await stateOf(w.member.personId)).toBe('disabled')
    expect(log.logouts.filter((s) => s === w.member.sub)).toEqual([w.member.sub])
    expect(enabled.get(w.member.sub)).toBe(false)
    expect(await can(asUser(w.member), 'files.use', 'customer')).toBe(false)
    expect(await can(asUser(w.member), 'idt.public.read', 'customer')).toBe(true)
    const body = await adminBody()
    expect((await audits('member.status.disable'))[0]).toEqual({ user_id: w.council.sub, new_value: `${body}:${w.member.personId}:ok` })
  })

  it('enabling brings back what memberships and offices give (no grant is restored)', async () => {
    const w = await world()
    keycloak()
    await call({ sub: w.council.sub, role: 'council-admin' }, w.member, false)
    expect(await can(asUser(w.member), 'files.use', 'customer')).toBe(false)
    expect((await call({ sub: w.council.sub, role: 'council-admin' }, w.member, true)).status).toBe(200)
    expect(await stateOf(w.member.personId)).toBe('active')
    expect(await can(asUser(w.member), 'files.use', 'customer')).toBe(true)
  })

  it('a second disable of the same person is repeatable and does not turn into a 409 (the person is no council admin any more)', async () => {
    const w = await world()
    keycloak()
    expect((await call({ sub: w.it.sub, role: 'it-admin' }, w.second, false)).status).toBe(200)
    expect((await call({ sub: w.it.sub, role: 'it-admin' }, w.second, false)).status).toBe(200)
    expect(await stateOf(w.second.personId)).toBe('disabled')
  })

  it('the last council admin: a stable 409, the person stays active, no session is ended', async () => {
    const w = await world()
    const { log } = keycloak()
    // the second council admin goes first (allowed), the first is now the last one
    expect((await call({ sub: w.it.sub, role: 'it-admin' }, w.second, false)).status).toBe(200)
    log.logouts.length = 0
    const res = await call({ sub: w.it.sub, role: 'it-admin' }, w.council, false)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ success: false, code: 'last_council_admin' })
    expect(await stateOf(w.council.personId)).toBe('active')
    expect(log.logouts).toEqual([])
  })

  it('a Keycloak that is down after the first step: 502 naming the step, and the person already holds the floor only', async () => {
    const w = await world()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const world2 = keycloak()
    ;(h.kc as { updateUser: unknown }).updateUser = async () => { throw new Error('Keycloak is down') }
    const res = await call({ sub: w.council.sub, role: 'council-admin' }, w.member, false)
    spy.mockRestore()
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ success: false, step: 'keycloak' })
    expect(await stateOf(w.member.personId)).toBe('disabled')
    expect(await can(asUser(w.member), 'files.use', 'customer')).toBe(false)
    expect(world2.log.logouts).toContain(w.member.sub)
  })
})

describe('an admin who is disabled and enabled again is NOT an admin again (named residual: made admin again by hand)', () => {
  it('the direct admin grant is revoked by the disable and not restored by the enable', async () => {
    const w = await world()
    keycloak({ [w.second.sub]: ['council-admin'] })
    expect(await can(asUser(w.second), 'idt.person.manage', 'customer')).toBe(true)
    await call({ sub: w.it.sub, role: 'it-admin' }, w.second, false)
    expect(await can(asUser(w.second), 'idt.person.manage', 'customer')).toBe(false)
    await call({ sub: w.it.sub, role: 'it-admin' }, w.second, true)
    expect(await stateOf(w.second.personId)).toBe('active')
    expect(await can(asUser(w.second), 'idt.person.manage', 'customer')).toBe(false)
  })

  it('an account disabled at the cutover still holds its admin realm role: enabling takes the role away FIRST and the person is not an admin afterwards (rights.mode.kernel = shadow)', async () => {
    const w = await world()
    const stale = await person()
    // what the backfill leaves: a disabled person, no admin grant, and the admin realm role still mapped in Keycloak
    await kernelWrite((tx) => systemWriter(tx).setPersonState(stale.personId, 'disabled'))
    const { held, enabled, log } = keycloak({ [stale.sub]: ['it-admin'] })
    expect((await call({ sub: w.it.sub, role: 'it-admin' }, stale, true)).status).toBe(200)
    expect(await stateOf(stale.personId)).toBe('active')
    expect([...(held.get(stale.sub) ?? [])]).not.toContain('it-admin')
    expect(enabled.get(stale.sub)).toBe(true)
    expect(log.logouts).toContain(stale.sub)
    expect(await can(asUser(stale), 'idt.settings.manage', 'customer')).toBe(false)
  })

  it('an admin realm role the person holds through a group is not taken away, and the account is NOT enabled', async () => {
    const w = await world()
    const stale = await person()
    await kernelWrite((tx) => systemWriter(tx).setPersonState(stale.personId, 'disabled'))
    const world2 = realmKc({}, { inherited: { [stale.sub]: ['it-admin'] } })
    const enabled = new Map<string, boolean>()
    h.kc = { ...world2.kc, updateUser: async (id: string, d: { enabled: boolean }) => void enabled.set(id, d.enabled), getUser: async () => ({ username: 'x' }) }
    const res = await call({ sub: w.it.sub, role: 'it-admin' }, stale, true)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'admin_role_inherited' })
    expect(enabled.has(stale.sub)).toBe(false)
  })
})

describe('who may change whom, with the real rights', () => {
  for (const mode of ['shadow', 'decide'] as const) {
    it(`rights.mode.kernel = ${mode}: an it-admin can disable a council admin, a council admin cannot disable an it-admin`, async () => {
      const w = await world()
      keycloak({ [w.it.sub]: ['it-admin'], [w.second.sub]: ['council-admin'] })
      // the old rank loop reads the roles of the target in Keycloak (shadow); the kernel rule reads the grants (decide)
      ;(h.kc as { listUserRoles: unknown }).listUserRoles = async (id: string) => [{ id: 'r', name: id === w.it.sub ? 'it-admin' : id === w.second.sub ? 'council-admin' : 'member' }]
      await setRollout('roster.source', 'kernel', 'test')
      await setRollout('rights.mode.kernel', mode, 'test')
      resetRolloutCacheForTest()
      expect((await call({ sub: w.council.sub, role: 'council-admin' }, w.it, false)).status).toBe(403)
      expect(await stateOf(w.it.personId)).toBe('active')
      expect((await call({ sub: w.it.sub, role: 'it-admin' }, w.second, false)).status).toBe(200)
      expect(await stateOf(w.second.personId)).toBe('disabled')
    })
  }

  it('decide: an actor without idt.person.manage is refused although the old role says council-admin', async () => {
    const w = await world()
    keycloak()
    await setRollout('roster.source', 'kernel', 'test')
    await setRollout('rights.mode.kernel', 'decide', 'test')
    resetRolloutCacheForTest()
    const nobody = await person()
    expect((await call({ sub: nobody.sub, role: 'council-admin' }, w.member, false)).status).toBe(403)
    expect(await stateOf(w.member.personId)).toBe('active')
  })
})
