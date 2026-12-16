// The realm-role projection (user management, U7): Keycloak realm roles follow the kernel model, never beyond the pinned managed set.
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { ProjectionError, projectRealmRoles } from './realm-projection'
import { kernelWrite, systemWriter } from './system-writer'
import { REALM, realmKc, resetRosterWorld } from './testing/backfill-world'

beforeEach(async () => {
  await resetRosterWorld()
}, 120_000)

async function person(): Promise<{ personId: string; sub: string }> {
  const sub = randomUUID()
  const personId = await kernelWrite((tx) => systemWriter(tx).ensurePerson(sub, { name: 'P', email: `${sub.slice(0, 8)}@example.org` }))
  return { personId, sub }
}

const grant = (personId: string, role: string) =>
  kernelWrite(async (tx) => {
    const w = systemWriter(tx)
    return w.grantCustomerRole(personId, role, await w.ensureAdministrationBody())
  })

/** Revokes the person's grant of a role the way an admin would (the database refuses the last council admin, so a second one must exist). */
const revoke = (personId: string, role: string) =>
  kernelWrite(async (tx) => {
    await tx`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'system', revoked_by = NULL, revoke_reason = 'manual', updated_by_kind = 'system'
              WHERE subject_person_id = ${personId} AND role_key = ${role} AND state = 'active'`
  })

const place = (personId: string) =>
  kernelWrite(async (tx) => {
    const w = systemWriter(tx)
    const bodyId = await w.ensureBody({ appRootId: randomUUID(), kindKey: 'referat', name: `B ${randomUUID().slice(0, 6)}` })
    const unitId = await w.ensureOrgUnit({ appUnitId: randomUUID(), bodyId, parentOrgUnitId: null, kindKey: 'committee', name: 'U' })
    return (await w.startMembership({ bodyId, unitId, personId, kind: 'elected_member', voting: true, validFrom: '2026-01-01' })).membershipId
  })

const unplace = (membershipId: string) => kernelWrite((tx) => systemWriter(tx).endMembership(membershipId, { reason: 'removed', now: true }))

describe('admin roles follow the customer-scoped grants', () => {
  it('a council_admin grant adds the realm role and CONFIGURE_TOTP', async () => {
    const a = await person()
    await grant(a.personId, 'council_admin')
    const { kc, held, log } = realmKc()
    const r = await projectRealmRoles(a.personId, { kc, mode: 'shadow' })
    expect([...held.get(a.sub)!]).toEqual(['council-admin'])
    expect(r).toMatchObject({ added: ['council-admin'], removed: [], totpRequired: true })
    expect(log.actions).toEqual([{ user: a.sub, actions: ['CONFIGURE_TOTP'] }])
  })

  it('is idempotent and asks for no second factor of a person who has one', async () => {
    const a = await person()
    await grant(a.personId, 'finance')
    const { kc, log } = realmKc({ [a.sub]: ['finance'] }, { otp: [a.sub] })
    const r = await projectRealmRoles(a.personId, { kc, mode: 'shadow' })
    expect(r).toMatchObject({ added: [], removed: [], totpRequired: false })
    expect(log.actions).toEqual([])
  })

  it('a revoked grant removes the role and ends the sessions; a role outside the managed set is left alone', async () => {
    const keep = await person()
    await grant(keep.personId, 'council_admin') // a second council admin, so the last-admin guard lets the first go
    const a = await person()
    await grant(a.personId, 'council_admin')
    await grant(a.personId, 'finance')
    const { kc, held, log } = realmKc({ [a.sub]: ['council-admin', 'finance', 'custom-role'] }, { otp: [a.sub] })
    await revoke(a.personId, 'finance')
    const r = await projectRealmRoles(a.personId, { kc, mode: 'shadow' })
    expect(r.removed).toEqual(['finance'])
    expect([...held.get(a.sub)!].sort()).toEqual(['council-admin', 'custom-role'])
    expect([...new Set(log.logouts)]).toEqual([a.sub])
  })

  it('a managed role the person holds through a group is not the projection\'s to take away: no removal, no logout, and it is reported', async () => {
    const a = await person()
    const { kc, log } = realmKc({}, { inherited: { [a.sub]: ['finance'] } })
    const r = await projectRealmRoles(a.personId, { kc, mode: 'shadow' })
    expect(r).toMatchObject({ removed: [], inheritedKept: ['finance'] })
    expect(log.logouts).toEqual([])
  })

  it('a role in the realm that the managed set does not name is never added or removed, whatever the kernel says', async () => {
    const a = await person()
    const { kc, held } = realmKc({ [a.sub]: ['custom-role'] })
    await projectRealmRoles(a.personId, { kc, mode: 'decide' })
    expect([...held.get(a.sub)!]).toEqual(['custom-role'])
  })
})

describe('the member role', () => {
  it('a placed person gets member; in shadow mode the last unplacement does NOT remove it, with decide it does', async () => {
    const a = await person()
    const m = await place(a.personId)
    const { kc, held } = realmKc()
    expect((await projectRealmRoles(a.personId, { kc, mode: 'shadow' })).added).toEqual(['member'])
    expect([...held.get(a.sub)!]).toEqual(['member'])
    await unplace(m)
    // shadow: the old ladder never removed it on unplacement, so a removal would change an old decision the shadow log cannot see
    expect((await projectRealmRoles(a.personId, { kc, mode: 'shadow' })).removed).toEqual([])
    expect([...held.get(a.sub)!]).toEqual(['member'])
    // decide: the roster is the truth
    expect((await projectRealmRoles(a.personId, { kc, mode: 'decide' })).removed).toEqual(['member'])
    expect(held.get(a.sub)!.size).toBe(0)
  })

  it('a helper counts as placed (the old ladder gave imported advisory members the role)', async () => {
    const a = await person()
    await kernelWrite(async (tx) => {
      const w = systemWriter(tx)
      const bodyId = await w.ensureBody({ appRootId: randomUUID(), kindKey: 'referat', name: `B ${randomUUID().slice(0, 6)}` })
      const unitId = await w.ensureOrgUnit({ appUnitId: randomUUID(), bodyId, parentOrgUnitId: null, kindKey: 'committee', name: 'U' })
      await w.startMembership({ bodyId, unitId, personId: a.personId, kind: 'non_voting_helper', voting: false, validFrom: '2026-01-01' })
    })
    const { kc, held } = realmKc()
    await projectRealmRoles(a.personId, { kc, mode: 'shadow' })
    expect([...held.get(a.sub)!]).toEqual(['member'])
  })
})

describe('failures', () => {
  it('Keycloak down is a ProjectionError, and nothing is claimed to be projected', async () => {
    const a = await person()
    await grant(a.personId, 'it_admin')
    const { kc } = realmKc({}, { down: true })
    await expect(projectRealmRoles(a.personId, { kc, mode: 'shadow' })).rejects.toBeInstanceOf(ProjectionError)
    // the grant stays: the next call retries
    expect((await getDb()`SELECT 1 FROM idt.authz_grant WHERE subject_person_id = ${a.personId} AND state = 'active'`).length).toBe(1)
  })

  it('a role the realm does not have is a ProjectionError that names it, and nobody is half projected', async () => {
    const a = await person()
    await grant(a.personId, 'auditor')
    const kc = { ...realmKc().kc, listRealmRoles: async () => REALM.filter((r) => r.name !== 'auditor') }
    await expect(projectRealmRoles(a.personId, { kc, mode: 'shadow' })).rejects.toMatchObject({ code: 'realm_role_missing' })
  })

  /** A person who lost `finance` in the kernel model and still holds it in the realm. */
  async function lostFinance(logoutUser: (real: (id: string) => Promise<void>, id: string) => Promise<void>) {
    const a = await person()
    const realm = realmKc({ [a.sub]: ['finance', 'custom-role'] })
    return { a, realm, kc: { ...realm.kc, logoutUser: (id: string) => logoutUser(realm.kc.logoutUser, id) } }
  }

  it('a logout that fails once is repeated: the role is gone, the sessions are ended after the removal, the call succeeds', async () => {
    let calls = 0
    const { a, realm, kc } = await lostFinance(async (real, id) => {
      if (++calls === 1) throw new Error('timeout')
      return real(id)
    })
    const order: string[] = []
    const tracked = { ...kc, removeRealmRoles: async (id: string, r: never) => (order.push('remove'), kc.removeRealmRoles(id, r)), logoutUser: async (id: string) => (await kc.logoutUser(id), void order.push('logout')) }
    expect((await projectRealmRoles(a.personId, { kc: tracked, mode: 'shadow', retryDelayMs: 1 })).removed).toEqual(['finance'])
    expect([...realm.held.get(a.sub)!]).toEqual(['custom-role'])
    expect(order.at(-1)).toBe('logout')
  })

  it('a logout that keeps failing: the call fails and nothing is half done, so the next call removes the role and ends the sessions', async () => {
    let down = true
    const { a, realm, kc } = await lostFinance(async (real, id) => {
      if (down) throw new Error('timeout')
      return real(id)
    })
    await expect(projectRealmRoles(a.personId, { kc, mode: 'shadow', retryDelayMs: 1 })).rejects.toBeInstanceOf(ProjectionError)
    expect(realm.log.logouts).toEqual([])
    down = false
    expect((await projectRealmRoles(a.personId, { kc, mode: 'shadow', retryDelayMs: 1 })).removed).toEqual(['finance'])
    expect(realm.log.logouts.length).toBeGreaterThan(0)
    expect([...realm.held.get(a.sub)!]).toEqual(['custom-role'])
  })

  it('a logout that fails for good only AFTER the removal has a code of its own, and the next call ends the sessions when it is told to', async () => {
    let removed = false
    let down = true
    const { a, realm, kc } = await lostFinance(async (real, id) => {
      if (removed && down) throw new Error('timeout')
      return real(id)
    })
    const once = { ...kc, removeRealmRoles: async (id: string, r: never) => (await kc.removeRealmRoles(id, r), void (removed = true)) }
    await expect(projectRealmRoles(a.personId, { kc: once, mode: 'shadow', retryDelayMs: 1 })).rejects.toMatchObject({ code: 'sessions_not_ended' })
    expect(realm.log.logouts).toEqual([a.sub]) // the sessions that carried the role were ended before it was taken away
    await expect(projectRealmRoles(a.personId, { kc: once, mode: 'shadow', retryDelayMs: 1, endSessions: true })).rejects.toMatchObject({ code: 'sessions_not_ended' })
    down = false
    await projectRealmRoles(a.personId, { kc: once, mode: 'shadow', retryDelayMs: 1, endSessions: true })
    expect(realm.log.logouts).toEqual([a.sub, a.sub])
  })

  it('a role the realm does not have does not keep a revoked one in place: the removal and the logout come first, then the missing role is reported', async () => {
    const a = await person()
    await grant(a.personId, 'auditor')
    const realm = realmKc({ [a.sub]: ['finance'] }, { otp: [a.sub] })
    const kc = { ...realm.kc, listRealmRoles: async () => REALM.filter((r) => r.name !== 'auditor') }
    await expect(projectRealmRoles(a.personId, { kc, mode: 'shadow' })).rejects.toMatchObject({ code: 'realm_role_missing' })
    expect(realm.held.get(a.sub)!.size).toBe(0)
    expect(realm.log.logouts.length).toBeGreaterThan(0)
  })

  it('a person with no account (erased) is skipped', async () => {
    const a = await person()
    await kernelWrite((tx) => systemWriter(tx).erasePerson(a.personId))
    expect((await projectRealmRoles(a.personId, { kc: realmKc().kc, mode: 'shadow' })).skipped).toBe('no_subject')
  })

  it('a disabled person loses the admin roles with the grants setPersonState revoked', async () => {
    const keep = await person()
    await grant(keep.personId, 'council_admin')
    const a = await person()
    await grant(a.personId, 'it_admin')
    const { kc, held } = realmKc({ [a.sub]: ['it-admin'] })
    await kernelWrite((tx) => systemWriter(tx).setPersonState(a.personId, 'disabled'))
    await projectRealmRoles(a.personId, { kc, mode: 'shadow' })
    expect(held.get(a.sub)!.size).toBe(0)
  })
})
