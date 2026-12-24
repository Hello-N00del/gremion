// removeUserEverywhere, the GDPR removal primitive, in both roster modes (user management, U11).
//
// KERNEL mode: ONE transaction under the shared roster lock ends the person's memberships and tenures through the SYSTEM
// writer (endAllForUser: the worker has no signed-in person; removeOrgUnitMember would need that person's token), writes
// the durable removal outbox, and never touches the frozen legacy tables; afterwards the realm roles are projected with the
// sessions ended. APP mode: today's single transaction, now behind the roster lock.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '../../db'
import { RosterLockError } from '../../roster/cutover-lock'
import { ProjectionError } from '../../roster/realm-projection'
import { inKernel } from '../../roster/testing/idt-fixture'
import { addOrgUnitMember, isMemberOf } from '../org-units-db'
import { createRole, createAssignment } from '../governance-db'
import { prepareKernel, seedKernelMembership, seedKernelOffice, seedKernelPerson, seedKernelUnit, setRosterMode, type KernelPerson, type KernelUnit } from '../testing/kernel-mode'
import { ensureResourceRow, markResourceOk } from './ledger'
import { getMemberOps } from './member-ops'
import { provisionOrgUnit, removeUserEverywhere } from './orchestrator'
import type { Adapters, ProvisioningSubsystem } from './types'
import { getRollout, resetRolloutCacheForTest } from '../../rollout'

function recording(name: ProvisioningSubsystem['name'], id: string) {
  const removed: string[] = []
  const sub: ProvisioningSubsystem = {
    name,
    // one resource per unit, as the real systems give it
    async ensureResource(unit) { return { externalId: `${id}:${unit.id}` } },
    async removeResource() {}, async addMember() {}, async removeMember(_e, u) { removed.push(u) }, async reconcileMembers() {},
  }
  return { sub, removed }
}

let customerId: string

beforeAll(async () => {
  await setRosterMode('app')
  customerId = await prepareKernel()
}, 120_000)
beforeEach(async () => { await setRosterMode('app') })
afterEach(async () => {
  await setRosterMode('app')
  await getDb()`DELETE FROM roster_cutover_run`
})
afterAll(async () => {
  await setRosterMode('app')
  await getDb()`DELETE FROM provisioning_member_ops`
  await getDb()`DELETE FROM provisioning_resources`
  await getDb()`TRUNCATE org_units RESTART IDENTITY CASCADE`
})

/** A provisioned unit with the person as a member and as an office holder, in the kernel model; provisioning ran in app mode (the anchor insert is frozen afterwards). */
async function world() {
  const u = await seedKernelUnit(customerId)
  const p = await seedKernelPerson(customerId)
  const m = await seedKernelMembership(customerId, u, p)
  const office = await seedKernelOffice(customerId, u, p)
  const kc = recording('keycloak', 'kc-1')
  const adapters: Adapters = { keycloak: kc.sub, matrix: kc.sub, nextcloud: kc.sub }
  await provisionOrgUnit(u.anchor.id, adapters)
  return { u, p, m, office, kc, adapters }
}

const ended = async (table: 'membership' | 'tenure', id: string) =>
  inKernel(getDb(), customerId, async (tx) => {
    const col = table === 'membership' ? 'membership_id' : 'tenure_id'
    const r = await tx.unsafe(`SELECT ended_at IS NOT NULL AS ended FROM idt.${table} WHERE ${col} = $1`, [id])
    return r[0]!.ended as boolean
  })

const okProjection = () => vi.fn(async () => ({ skipped: null, added: [], removed: [], inheritedKept: [], totpRequired: false }))

describe('removeUserEverywhere in kernel mode', () => {
  it('ends memberships and tenures through the system writer, enqueues the removal outbox, projects once and leaves the legacy tables alone', async () => {
    const w = await world()
    // a legacy row that only the frozen tables hold: a write to them would raise roster_frozen, and a delete would drop this row
    await addOrgUnitMember({ orgUnitId: w.u.anchor.id, userKeycloakId: w.p.subject, membershipType: 'elected', termStart: null, termEnd: null, voting: true })
    const legacyRole = await createRole({ orgUnitId: w.u.anchor.id, name: 'Alt', electionMethod: 'manual', isElected: false, gracePeriodDays: 14 })
    await createAssignment({ roleId: legacyRole.id, userKeycloakId: w.p.subject, startDate: new Date(Date.now() - 86_400_000), endDate: new Date(Date.now() + 86_400_000 * 30), assignedByKeycloakId: w.p.subject, heliosElectionId: null })
    await setRosterMode('kernel')
    const project = okProjection()

    await removeUserEverywhere(w.p.subject, w.adapters, { project })

    expect(await ended('membership', w.m)).toBe(true)
    expect(await ended('tenure', w.office.tenureId)).toBe(true)
    const ops = await getMemberOps(w.u.anchor.id)
    expect(ops.map((o) => [o.subsystem, o.user_keycloak_id, o.status])).toEqual([['keycloak', w.p.subject, 'pending']])
    expect(w.kc.removed).toContain(w.p.subject) // the immediate fan-out ran too
    expect(project).toHaveBeenCalledTimes(1)
    expect(project.mock.calls[0]).toEqual([expect.any(String), { endSessions: true }])
    // the frozen legacy tables are untouched (their scrub is the erasure unit's)
    await setRosterMode('app')
    expect(await isMemberOf(w.u.anchor.id, w.p.subject)).toBe(true)
    expect((await getDb()`SELECT 1 FROM role_assignments WHERE user_keycloak_id = ${w.p.subject}`).length).toBe(1)
  })

  it('does not write the frozen legacy tables, so it does not raise roster_frozen for a person who has legacy rows', async () => {
    const w = await world()
    await addOrgUnitMember({ orgUnitId: w.u.anchor.id, userKeycloakId: w.p.subject, membershipType: 'elected', termStart: null, termEnd: null, voting: true })
    await setRosterMode('kernel')
    await expect(removeUserEverywhere(w.p.subject, w.adapters, { project: okProjection() })).resolves.toBeUndefined()
  })

  it('a stale cache that still says app does not send the removal to the legacy tables: the flag is read fresh behind the lock', async () => {
    const w = await world()
    await getRollout('roster.source') // the process caches `app`
    await getDb()`INSERT INTO rollout_flag (key, value, set_by) VALUES ('roster.source', 'kernel', 'u11-test')` // flipped behind the cache's back
    expect(await getRollout('roster.source')).toBe('app')
    await removeUserEverywhere(w.p.subject, w.adapters, { project: okProjection() })
    expect(await ended('membership', w.m)).toBe(true)
    resetRolloutCacheForTest()
  })

  it('a person the kernel model does not know has nothing to end: no error, no projection, no outbox', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const project = okProjection()
    await removeUserEverywhere('subject-unknown-to-idt', w.adapters, { project })
    expect(project).not.toHaveBeenCalled()
    expect(await getMemberOps(w.u.anchor.id)).toHaveLength(0)
  })

  it('the end and the outbox are ONE transaction: when the outbox write fails nothing is ended and the error is surfaced', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const fn = `u11_fail_${Math.random().toString(36).slice(2, 8)}`
    await getDb().unsafe(`CREATE FUNCTION public.${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'outbox down'; END $$`)
    await getDb().unsafe(`CREATE TRIGGER ${fn} BEFORE INSERT ON provisioning_member_ops FOR EACH ROW EXECUTE FUNCTION public.${fn}()`)
    try {
      await expect(removeUserEverywhere(w.p.subject, w.adapters, { project: okProjection() })).rejects.toThrow(/outbox down/)
    } finally {
      await getDb().unsafe(`DROP TRIGGER ${fn} ON provisioning_member_ops`)
      await getDb().unsafe(`DROP FUNCTION public.${fn}()`)
    }
    expect(await ended('membership', w.m)).toBe(false)
    expect(await ended('tenure', w.office.tenureId)).toBe(false)
    expect(await getMemberOps(w.u.anchor.id)).toHaveLength(0)
  })

  it('when the kernel end fails there is no outbox row and the error is surfaced', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const fn = `u11_fail_${Math.random().toString(36).slice(2, 8)}`
    await getDb().unsafe(`CREATE FUNCTION public.${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'kernel refused'; END $$`)
    await getDb().unsafe(`CREATE TRIGGER ${fn} BEFORE UPDATE ON idt.membership FOR EACH ROW EXECUTE FUNCTION public.${fn}()`)
    try {
      await expect(removeUserEverywhere(w.p.subject, w.adapters, { project: okProjection() })).rejects.toThrow(/kernel refused/)
    } finally {
      await getDb().unsafe(`DROP TRIGGER ${fn} ON idt.membership`)
      await getDb().unsafe(`DROP FUNCTION public.${fn}()`)
    }
    expect(await getMemberOps(w.u.anchor.id)).toHaveLength(0)
    expect(w.kc.removed).toHaveLength(0)
  })
})

describe('removeUserEverywhere in kernel mode: memberships that are not live today', () => {
  /** A provisioned unit and a person whose ONLY membership in it is the one given (a start or end date away from today). */
  async function oneMembership(term: { validFrom?: string; validUntil?: string | null }) {
    const u = await seedKernelUnit(customerId)
    const p = await seedKernelPerson(customerId)
    const m = await seedKernelMembership(customerId, u, p, term)
    const kc = recording('keycloak', 'kc-1')
    const mx = recording('matrix', 'mx-1')
    const nc = recording('nextcloud', 'nc-1')
    const adapters: Adapters = { keycloak: kc.sub, matrix: mx.sub, nextcloud: nc.sub }
    await provisionOrgUnit(u.anchor.id, adapters)
    // the chat room and the file group exist for the unit too (a ledger row with an external id each)
    for (const [sub, id] of [['matrix', 'mx-1'], ['nextcloud', 'nc-1']] as const) {
      await ensureResourceRow(u.anchor.id, sub)
      await markResourceOk(u.anchor.id, sub, id)
    }
    await setRosterMode('kernel')
    return { u, p, m, kc, mx, nc, adapters }
  }

  it('a membership that starts later is ended, and its external removal is queued and fanned out for every subsystem', async () => {
    const w = await oneMembership({ validFrom: 'current_date + 7' })
    await removeUserEverywhere(w.p.subject, w.adapters, { project: okProjection() })
    expect(await ended('membership', w.m)).toBe(true)
    const ops = await getMemberOps(w.u.anchor.id)
    expect(ops.map((o) => o.subsystem).sort()).toEqual(['keycloak', 'matrix', 'nextcloud'])
    expect(w.kc.removed).toContain(w.p.subject)
    expect(w.mx.removed).toContain(w.p.subject)
    expect(w.nc.removed).toContain(w.p.subject)
  })

  it('a membership that lapsed by date still has its external removal queued and fanned out for every subsystem', async () => {
    const w = await oneMembership({ validFrom: 'current_date - 30', validUntil: 'current_date - 2' })
    await removeUserEverywhere(w.p.subject, w.adapters, { project: okProjection() })
    const ops = await getMemberOps(w.u.anchor.id)
    expect(ops.map((o) => o.subsystem).sort()).toEqual(['keycloak', 'matrix', 'nextcloud'])
    expect(w.mx.removed).toContain(w.p.subject)
    expect(w.nc.removed).toContain(w.p.subject)
  })
})

describe('removeUserEverywhere: the realm projection after the removal', () => {
  const notEnded = () => new ProjectionError('sessions_not_ended', 'the sessions could not be ended')

  it('a logout that failed once is tried again with endSessions: true', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const project = vi.fn().mockRejectedValueOnce(notEnded()).mockResolvedValueOnce({ skipped: null })
    await removeUserEverywhere(w.p.subject, w.adapters, { project })
    expect(project.mock.calls.map((c) => c[1])).toEqual([{ endSessions: true }, { endSessions: true }])
  })

  it('a logout that keeps failing surfaces the error AFTER the removal is committed and fanned out; a repeat call ends the sessions again', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const project = vi.fn().mockRejectedValue(notEnded())
    await expect(removeUserEverywhere(w.p.subject, w.adapters, { project })).rejects.toBeInstanceOf(ProjectionError)
    expect(await ended('membership', w.m)).toBe(true) // the roster side is done and is not rolled back
    expect(w.kc.removed).toContain(w.p.subject)
    // the job stays open and is retried: nothing is left to end, yet the sessions are asked to end again
    const again = vi.fn(async () => ({ skipped: null }))
    await removeUserEverywhere(w.p.subject, w.adapters, { project: again })
    expect(again).toHaveBeenCalledWith(expect.any(String), { endSessions: true })
  })

  it('any other projection failure is surfaced as it is', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const project = vi.fn().mockRejectedValue(new ProjectionError('keycloak_failed', 'down'))
    await expect(removeUserEverywhere(w.p.subject, w.adapters, { project })).rejects.toMatchObject({ code: 'keycloak_failed' })
    expect(project).toHaveBeenCalledTimes(1)
  })
})

describe('removeUserEverywhere in app mode', () => {
  it('clears the member and the offices as before, and never reads the kernel model', async () => {
    const u = await seedKernelUnit(customerId)
    const p: KernelPerson = await seedKernelPerson(customerId)
    await seedKernelMembership(customerId, u, p) // the kernel model holds the person too: app mode must leave it alone
    const kc = recording('keycloak', 'kc-1')
    const adapters: Adapters = { keycloak: kc.sub, matrix: kc.sub, nextcloud: kc.sub }
    await provisionOrgUnit(u.anchor.id, adapters)
    await addOrgUnitMember({ orgUnitId: u.anchor.id, userKeycloakId: p.subject, membershipType: 'elected', termStart: null, termEnd: null, voting: true })
    const role = await createRole({ orgUnitId: u.anchor.id, name: 'Vorsitz', electionMethod: 'manual', isElected: false, gracePeriodDays: 14 })
    await createAssignment({ roleId: role.id, userKeycloakId: p.subject, startDate: new Date(Date.now() - 86_400_000), endDate: new Date(Date.now() + 86_400_000 * 30), assignedByKeycloakId: p.subject, heliosElectionId: null })
    const project = okProjection()

    await removeUserEverywhere(p.subject, adapters, { project })

    expect(await isMemberOf(u.anchor.id, p.subject)).toBe(false)
    expect((await getDb()`SELECT 1 FROM role_assignments WHERE user_keycloak_id = ${p.subject}`).length).toBe(0)
    expect((await getMemberOps(u.anchor.id)).map((o) => o.subsystem)).toEqual(['keycloak'])
    expect(project).not.toHaveBeenCalled()
    const kernelStill = await inKernel(getDb(), customerId, async (tx) => (await tx`SELECT count(*)::int AS n FROM idt.membership WHERE person_id = ${p.personId} AND ended_at IS NULL`)[0]!.n)
    expect(kernelStill).toBe(1)
  })

  it('runs behind the roster lock: a running cutover refuses it (retryable) and nothing is removed', async () => {
    const u: KernelUnit = await seedKernelUnit(customerId)
    await addOrgUnitMember({ orgUnitId: u.anchor.id, userKeycloakId: 'user-lock', membershipType: 'elected', termStart: null, termEnd: null, voting: true })
    await getDb()`INSERT INTO roster_cutover_run (state, started_by) VALUES ('running', 'u11-test')`
    const kc = recording('keycloak', 'kc-1')
    await expect(removeUserEverywhere('user-lock', { keycloak: kc.sub, matrix: kc.sub, nextcloud: kc.sub }, { project: okProjection() })).rejects.toBeInstanceOf(RosterLockError)
    expect(await isMemberOf(u.anchor.id, 'user-lock')).toBe(true)
  })
})
