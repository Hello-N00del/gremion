// reconcileRemovals: the bounded SUBTRACTIVE pass of the provisioning worker (user management, U11). It removes a person from
// the Keycloak group a unit's ledger row names when the kernel roster says they are no longer placed. A subtractive pass
// fails closed: when it cannot be SURE it removes nobody and reports.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '../../db'
import { kernelRosterFacts } from '../../roster/read'
import {
  endKernelMembership, prepareKernel, seedKernelMembership, seedKernelOffice, seedKernelPerson, seedKernelUnit, setRosterMode,
  type KernelPerson, type KernelUnit,
} from '../testing/kernel-mode'
import { inKernel } from '../../roster/testing/idt-fixture'
import { ensureResourceRow, getResource, GIVE_UP_AFTER_SECONDS, markResourceOk } from './ledger'
import { getMemberOps, listDueMemberOps } from './member-ops'
import { enqueueDormantRemoveOps } from './member-remove-guard'
import { RECONCILE_ACTOR, RECONCILE_MAX_REMOVALS, reconcileRemovals, reconcileRemovalsTick } from './reconcile-removals'
import type { Adapters, ProvisioningSubsystem } from './types'
import { drainDueMemberOps } from './worker'

// the real helpers, with the one write wrapped so that a test can make it fail
vi.mock('./member-remove-guard', async (importOriginal) => {
  const real = await importOriginal<typeof import('./member-remove-guard')>()
  return { ...real, enqueueDormantRemoveOps: vi.fn(real.enqueueDormantRemoveOps) }
})

interface Fakes {
  adapters: Adapters
  removed: string[]
  added: string[]
  kc: { getGroupMembers: ReturnType<typeof vi.fn> }
}
function fakes(groupMembers: string[], hook: { afterRemove?: (u: string) => Promise<void> } = {}): Fakes {
  const removed: string[] = []
  const added: string[] = []
  const sub: ProvisioningSubsystem = {
    name: 'keycloak',
    async ensureResource() { return { externalId: 'kc-group' } },
    async removeResource() {},
    async addMember(_e, u) { added.push(u) },
    async removeMember(_e, u) { removed.push(u); await hook.afterRemove?.(u) },
    async reconcileMembers() {},
  }
  return {
    adapters: { keycloak: sub, matrix: sub, nextcloud: sub },
    removed, added,
    kc: { getGroupMembers: vi.fn(async () => groupMembers.map((id) => ({ id }))) },
  }
}

let customerId: string

beforeAll(async () => {
  await setRosterMode('app')
  customerId = await prepareKernel()
}, 120_000)
beforeEach(async () => { await setRosterMode('app') })
afterEach(async () => { await setRosterMode('app') })
afterAll(async () => {
  await setRosterMode('app')
  await getDb()`DELETE FROM provisioning_resources`
  await getDb()`TRUNCATE org_units RESTART IDENTITY CASCADE`
})

/** A unit with a recorded keycloak group (ledger row ok), one current member and one person whose membership ended. */
async function world() {
  const u = await seedKernelUnit(customerId)
  await ensureResourceRow(u.anchor.id, 'keycloak')
  await markResourceOk(u.anchor.id, 'keycloak', 'kc-group')
  const current = await seedKernelPerson(customerId)
  const gone = await seedKernelPerson(customerId)
  await seedKernelMembership(customerId, u, current)
  await seedKernelMembership(customerId, u, gone, LAPSED)
  return { u, current, gone }
}

/** a membership that ended in the past (no overlap with a new one that starts yesterday) */
const LAPSED = { validFrom: 'current_date - 30', validUntil: 'current_date - 2' } as const
/** a membership that starts yesterday: the person is placed again */
const AGAIN = { validFrom: 'current_date - 1' } as const

const auditRows = async (unitId: string) =>
  getDb()<{ user_id: string; field: string; new_value: string }[]>`SELECT user_id, field, new_value FROM audit_log WHERE field = 'member.unplace' AND new_value LIKE ${unitId + ':%'} ORDER BY id`

describe('reconcileRemovals', () => {
  it('removes the person the roster no longer places from the ledger group, keeps the current member, audits "reconciled"', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const f = fakes([w.current.subject, w.gone.subject])
    const report = await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never })
    expect(report).toMatchObject({ skipped: null, removed: [w.gone.subject], truncated: false })
    expect(f.removed).toEqual([w.gone.subject])
    expect(f.kc.getGroupMembers).toHaveBeenCalledWith('kc-group') // the group the ledger names, nothing else
    expect(await auditRows(w.u.anchor.id)).toEqual([{ user_id: RECONCILE_ACTOR, field: 'member.unplace', new_value: `${w.u.anchor.id}:${w.gone.subject}:reconciled` }])
  })

  it('a person ended NOW (the removal act itself) is taken out on the next pass: the case where the outbox write was missed after the kernel end', async () => {
    const w = await world()
    const ended = await seedKernelPerson(customerId)
    await endKernelMembership(customerId, await seedKernelMembership(customerId, w.u, ended))
    await setRosterMode('kernel')
    const f = fakes([w.current.subject, ended.subject])
    expect((await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never })).removed).toEqual([ended.subject])
  })

  it('a roster that cannot be read removes NOBODY and says so', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const f = fakes([w.current.subject, w.gone.subject])
    const report = await reconcileRemovals(w.u.anchor.id, {
      adapters: f.adapters, kc: f.kc as never,
      readFacts: async () => { throw new Error('idt unreachable') },
    })
    expect(report).toMatchObject({ skipped: 'roster_unreadable', removed: [] })
    expect(f.removed).toEqual([])
  })

  it('a unit the kernel model does not know removes nobody (empty facts would read as "everyone is extra")', async () => {
    const anchor = await getDb()<{ id: string }[]>`INSERT INTO org_units (name, kind, visibility) VALUES ('U11 no idt unit', 'committee', 'all_members') RETURNING id`
    await ensureResourceRow(anchor[0]!.id, 'keycloak')
    await markResourceOk(anchor[0]!.id, 'keycloak', 'kc-group')
    await setRosterMode('kernel')
    const f = fakes(['someone', 'someone-else'])
    const report = await reconcileRemovals(anchor[0]!.id, { adapters: f.adapters, kc: f.kc as never })
    expect(report).toMatchObject({ skipped: 'unit_unknown', removed: [] })
    expect(f.removed).toEqual([])
    expect(f.kc.getGroupMembers).not.toHaveBeenCalled()
  })

  it('in app mode there is nothing subtractive to do (the legacy path is one transaction)', async () => {
    const w = await world()
    const f = fakes([w.current.subject, w.gone.subject])
    const report = await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never })
    expect(report).toMatchObject({ skipped: 'not_kernel', removed: [] })
    expect(f.removed).toEqual([])
  })

  it('an answer that is not from the source the flag names removes nobody (the flag moved while the roster was read)', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const f = fakes([w.current.subject, w.gone.subject])
    const report = await reconcileRemovals(w.u.anchor.id, {
      adapters: f.adapters, kc: f.kc as never,
      readFacts: async (id) => {
        const facts = await kernelRosterFacts(id)
        await setRosterMode('app') // a rollback lands between the read and the removal
        return facts
      },
    })
    expect(report).toMatchObject({ skipped: 'source_changed', removed: [] })
    expect(f.removed).toEqual([])
  })

  it('a person added between the roster read and the removal is not removed', async () => {
    const w = await world()
    // `gone` is placed again, but the roster this pass read is the stale one (they were not a member then)
    await seedKernelMembership(customerId, w.u, w.gone, AGAIN)
    await setRosterMode('kernel')
    const f = fakes([w.current.subject, w.gone.subject])
    const stale = { voting: [], nonVoting: [], members: [{ userId: w.current.subject, validUntil: null }], holders: [] }
    const report = await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never, readFacts: async () => stale })
    expect(report).toMatchObject({ skipped: null, removed: [] })
    expect(f.removed).toEqual([])
  })

  it('a person who is placed right after the removal is put back', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const f = fakes([w.current.subject, w.gone.subject], { afterRemove: async (u) => { if (u === w.gone.subject) await seedKernelMembership(customerId, w.u, w.gone, AGAIN) } })
    const report = await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never })
    expect(report.readded).toEqual([w.gone.subject])
    expect(f.added).toEqual([w.gone.subject])
  })

  it('a put-back that fails marks the group row failed, so the additive sync adds the person again', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const f = fakes([w.current.subject, w.gone.subject], { afterRemove: async (u) => { if (u === w.gone.subject) await seedKernelMembership(customerId, w.u, w.gone, AGAIN) } })
    f.adapters.keycloak.addMember = async (_e, u) => { throw new Error(`no such user ${u}`) }
    const report = await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never })
    expect(report).toMatchObject({ readded: [], failed: 1 })
    expect(await getResource(w.u.anchor.id, 'keycloak')).toMatchObject({ status: 'failed', external_id: 'kc-group' })
    const row = (await getResource(w.u.anchor.id, 'keycloak'))!
    expect(`${row.last_error} ${report.reason}`).not.toContain(w.gone.subject)
  })

  it('the reason of a pass that could not run names no person: every id in the error text is replaced', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const f = fakes([w.current.subject, w.gone.subject])
    f.kc.getGroupMembers.mockRejectedValueOnce(new Error('lookup failed for 3f8f0000-0000-4000-8000-000000000001'))
    const report = await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never })
    expect(report).toMatchObject({ skipped: 'group_unreadable', reason: 'lookup failed for <id>' })
  })

  it('people the group holds for another reason stay: an office holder, a person with a live membership besides an ended one, a person the roster never recorded', async () => {
    const w = await world()
    const holder = await seedKernelPerson(customerId)
    await seedKernelOffice(customerId, w.u, holder)
    const both = await seedKernelPerson(customerId)
    await seedKernelMembership(customerId, w.u, both, LAPSED)
    await seedKernelMembership(customerId, w.u, both, AGAIN) // a new, live one
    const unrecorded = 'subject-the-roster-never-saw'
    await setRosterMode('kernel')
    const f = fakes([w.current.subject, w.gone.subject, holder.subject, both.subject, unrecorded])
    const report = await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never })
    expect(report.removed).toEqual([w.gone.subject])
    expect(f.removed).toEqual([w.gone.subject])
  })

  it('a person placed for a later start date is in the group rightly: not removed, whether or not an older membership of theirs ended', async () => {
    const w = await world()
    const onlyScheduled = await seedKernelPerson(customerId)
    await seedKernelMembership(customerId, w.u, onlyScheduled, { validFrom: 'current_date + 7' })
    const olderAndScheduled = await seedKernelPerson(customerId)
    await seedKernelMembership(customerId, w.u, olderAndScheduled, LAPSED)
    await seedKernelMembership(customerId, w.u, olderAndScheduled, { validFrom: 'current_date + 7' })
    await setRosterMode('kernel')
    const f = fakes([w.current.subject, w.gone.subject, onlyScheduled.subject, olderAndScheduled.subject])
    expect((await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never })).removed).toEqual([w.gone.subject])
  })

  it('a person put back after the removal leaves no unplacement entry in the audit trail', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const f = fakes([w.current.subject, w.gone.subject], { afterRemove: async (u) => { if (u === w.gone.subject) await seedKernelMembership(customerId, w.u, w.gone, AGAIN) } })
    await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never })
    expect(await auditRows(w.u.anchor.id)).toEqual([])
  })

  it('is bounded per pass', async () => {
    const u = await seedKernelUnit(customerId)
    await ensureResourceRow(u.anchor.id, 'keycloak')
    await markResourceOk(u.anchor.id, 'keycloak', 'kc-group')
    const gone: KernelPerson[] = []
    for (let i = 0; i < 5; i++) {
      const p = await seedKernelPerson(customerId)
      await seedKernelMembership(customerId, u, p, LAPSED)
      gone.push(p)
    }
    await setRosterMode('kernel')
    const f = fakes(gone.map((p) => p.subject))
    const report = await reconcileRemovals(u.anchor.id, { adapters: f.adapters, kc: f.kc as never, limit: 2 })
    expect(report.removed).toHaveLength(2)
    expect(report.truncated).toBe(true)
    expect(RECONCILE_MAX_REMOVALS).toBeLessThanOrEqual(50)
  })

  it('a unit with no keycloak group in the ledger is left alone', async () => {
    const u = await seedKernelUnit(customerId)
    await setRosterMode('kernel')
    const f = fakes(['x'])
    expect(await reconcileRemovals(u.anchor.id, { adapters: f.adapters, kc: f.kc as never })).toMatchObject({ skipped: 'no_group', removed: [] })
    expect(f.kc.getGroupMembers).not.toHaveBeenCalled()
  })

  it('a group that cannot be listed removes nobody', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const f = fakes([])
    f.kc.getGroupMembers.mockRejectedValue(new Error('keycloak down'))
    expect(await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never })).toMatchObject({ skipped: 'group_unreadable', removed: [] })
    expect(f.removed).toEqual([])
  })
})

describe('reconcileRemovalsTick', () => {
  it('does nothing in app mode', async () => {
    const w = await world()
    const f = fakes([w.current.subject, w.gone.subject])
    expect(await reconcileRemovalsTick({ adapters: f.adapters, kc: f.kc as never })).toEqual([])
    expect(f.kc.getGroupMembers).not.toHaveBeenCalled()
  })

  it('visits a bounded number of units per tick and goes round: every unit with a group is reached over the ticks', async () => {
    await getDb()`DELETE FROM provisioning_resources`
    const units: KernelUnit[] = []
    for (let i = 0; i < 5; i++) {
      const u = await seedKernelUnit(customerId)
      await ensureResourceRow(u.anchor.id, 'keycloak')
      await markResourceOk(u.anchor.id, 'keycloak', `kc-${i}`)
      units.push(u)
    }
    await setRosterMode('kernel')
    const f = fakes([])
    const seen = new Set<string>()
    for (let tick = 0; tick < 3; tick++) {
      const reports = await reconcileRemovalsTick({ adapters: f.adapters, kc: f.kc as never, unitsPerTick: 2 })
      expect(reports.length).toBeLessThanOrEqual(2)
      for (const r of reports) seen.add(r.unitId)
    }
    expect([...seen].sort()).toEqual(units.map((u) => u.anchor.id).sort())
  })
})

describe('reconcileRemovals: chat room and folder follow the group', () => {
  // the drain acts on every due row of the database: start from none
  beforeEach(async () => { await getDb()`DELETE FROM provisioning_member_ops` })

  /** A world whose unit also holds a chat room and a folder. */
  async function outside() {
    const w = await world()
    for (const [subsystem, externalId] of [['matrix', '!room'], ['nextcloud', '7']] as const) {
      await ensureResourceRow(w.u.anchor.id, subsystem)
      await markResourceOk(w.u.anchor.id, subsystem, externalId)
    }
    await setRosterMode('kernel')
    return w
  }

  /** Adapters whose chat and folder removals are recorded apart from the group's. */
  function recording(f: Fakes) {
    const calls: string[] = []
    const record = (name: 'matrix' | 'nextcloud'): ProvisioningSubsystem => ({
      ...f.adapters[name],
      async removeMember(external, subject) { calls.push(`${name} ${external} ${subject}`) },
    })
    return { calls, adapters: { ...f.adapters, matrix: record('matrix'), nextcloud: record('nextcloud') } }
  }

  const rowsOf = async (unitId: string) =>
    (await getMemberOps(unitId)).map((o) => `${o.subsystem} ${o.user_keycloak_id} ${o.status}`).sort()

  it('a membership whose end date has passed queues the chat and folder removal, and the drain carries it out', async () => {
    const w = await outside()
    const f = fakes([w.current.subject, w.gone.subject])
    const rec = recording(f)
    expect((await reconcileRemovals(w.u.anchor.id, { adapters: rec.adapters, kc: f.kc as never })).removed).toEqual([w.gone.subject])
    expect(await rowsOf(w.u.anchor.id)).toEqual([`matrix ${w.gone.subject} pending`, `nextcloud ${w.gone.subject} pending`])
    await drainDueMemberOps(rec.adapters)
    expect(rec.calls.sort()).toEqual([`matrix !room ${w.gone.subject}`, `nextcloud 7 ${w.gone.subject}`])
    expect(await rowsOf(w.u.anchor.id)).toEqual([`matrix ${w.gone.subject} ok`, `nextcloud ${w.gone.subject} ok`])
  })

  it('a person placed as office holder right after the removal keeps chat and folder: no open row is left', async () => {
    const w = await outside()
    const f = fakes([w.current.subject, w.gone.subject], { afterRemove: async (u) => { if (u === w.gone.subject) await seedKernelOffice(customerId, w.u, w.gone) } })
    const rec = recording(f)
    expect((await reconcileRemovals(w.u.anchor.id, { adapters: rec.adapters, kc: f.kc as never })).readded).toEqual([w.gone.subject])
    expect(await rowsOf(w.u.anchor.id)).toEqual([])
    await drainDueMemberOps(rec.adapters)
    expect(rec.calls).toEqual([])
  })

  it('a person placed for a later date right after the removal keeps chat and folder too', async () => {
    const w = await outside()
    const f = fakes([w.current.subject, w.gone.subject], { afterRemove: async (u) => { if (u === w.gone.subject) await seedKernelMembership(customerId, w.u, w.gone, { validFrom: 'current_date + 7' }) } })
    const rec = recording(f)
    expect((await reconcileRemovals(w.u.anchor.id, { adapters: rec.adapters, kc: f.kc as never })).readded).toEqual([w.gone.subject])
    expect(await rowsOf(w.u.anchor.id)).toEqual([])
    await drainDueMemberOps(rec.adapters)
    expect(rec.calls).toEqual([])
  })

  /** Each places the person and returns what ends that placement again. */
  it.each([
    ['as office holder', async (w: Awaited<ReturnType<typeof outside>>) => {
      const { tenureId } = await seedKernelOffice(customerId, w.u, w.gone)
      return () => inKernel(getDb(), customerId, async (tx) => {
        await tx`UPDATE idt.tenure SET ended_on = greatest(starts_on, current_date), end_reason = 'removed', ended_at = now(), updated_by_kind = 'system', updated_by = NULL WHERE tenure_id = ${tenureId}`
      })
    }],
    ['for a later date', async (w: Awaited<ReturnType<typeof outside>>) => {
      const membershipId = await seedKernelMembership(customerId, w.u, w.gone, { validFrom: 'current_date + 7' })
      return () => endKernelMembership(customerId, membershipId)
    }],
  ])('a person placed %s between the pass and the drain keeps chat and folder until that placement ends', async (_how, place) => {
    const w = await outside()
    const f = fakes([w.current.subject, w.gone.subject])
    const rec = recording(f)
    expect((await reconcileRemovals(w.u.anchor.id, { adapters: rec.adapters, kc: f.kc as never })).removed).toEqual([w.gone.subject])
    const end = await place(w)
    await drainDueMemberOps(rec.adapters)
    expect(rec.calls).toEqual([])
    expect(await rowsOf(w.u.anchor.id)).toEqual([`matrix ${w.gone.subject} pending`, `nextcloud ${w.gone.subject} pending`])
    expect(await listDueMemberOps()).toEqual([])

    await end()
    // the hour the rows wait has passed
    await getDb()`UPDATE provisioning_member_ops SET next_attempt_at = NULL`
    await drainDueMemberOps(rec.adapters)
    expect(rec.calls.sort()).toEqual([`matrix !room ${w.gone.subject}`, `nextcloud 7 ${w.gone.subject}`])
    expect(await rowsOf(w.u.anchor.id)).toEqual([`matrix ${w.gone.subject} ok`, `nextcloud ${w.gone.subject} ok`])
  })

  it('a group removal that fails leaves the rows due, and the next pass adds none beside them', async () => {
    const w = await outside()
    const f = fakes([w.current.subject, w.gone.subject])
    const rec = recording(f)
    rec.adapters.keycloak = { ...rec.adapters.keycloak, async removeMember() { throw new Error('keycloak down') } }
    const pass = async () => expect((await reconcileRemovals(w.u.anchor.id, { adapters: rec.adapters, kc: f.kc as never })).failed).toBe(1)
    await pass()
    await pass()
    expect(await rowsOf(w.u.anchor.id)).toEqual([`matrix ${w.gone.subject} pending`, `nextcloud ${w.gone.subject} pending`])
    expect((await listDueMemberOps()).map((o) => o.user_keycloak_id)).toEqual([w.gone.subject, w.gone.subject])
    // the drain finishes them while the group still refuses: the next pass writes nothing new
    await drainDueMemberOps(rec.adapters)
    await pass()
    await drainDueMemberOps(rec.adapters)
    expect(await rowsOf(w.u.anchor.id)).toEqual([`matrix ${w.gone.subject} ok`, `nextcloud ${w.gone.subject} ok`])
    expect(rec.calls).toHaveLength(2)
  })

  it('a removal that finished before a later placement ended is written again', async () => {
    const w = await outside()
    const f = fakes([w.current.subject, w.gone.subject])
    const rec = recording(f)
    await reconcileRemovals(w.u.anchor.id, { adapters: rec.adapters, kc: f.kc as never })
    await drainDueMemberOps(rec.adapters)
    await endKernelMembership(customerId, await seedKernelMembership(customerId, w.u, w.gone, AGAIN))
    await reconcileRemovals(w.u.anchor.id, { adapters: rec.adapters, kc: f.kc as never })
    await drainDueMemberOps(rec.adapters)
    expect(rec.calls).toHaveLength(4)
  })

  it('a removal that had given up is taken up again by the tick and carried out, though the person has left the group', async () => {
    const w = await outside()
    const f = fakes([w.current.subject, w.gone.subject])
    const rec = recording(f)
    expect((await reconcileRemovals(w.u.anchor.id, { adapters: rec.adapters, kc: f.kc as never })).removed).toEqual([w.gone.subject])
    await getDb()`UPDATE provisioning_member_ops SET status = 'failed', attempts = 30, next_attempt_at = now() + interval '1 hour',
      first_failed_at = now() - make_interval(secs => ${GIVE_UP_AFTER_SECONDS + 60})`
    expect(await listDueMemberOps()).toEqual([])
    await reconcileRemovalsTick({ adapters: rec.adapters, kc: { getGroupMembers: vi.fn(async () => []) } as never })
    await drainDueMemberOps(rec.adapters)
    expect(rec.calls.sort()).toEqual([`matrix !room ${w.gone.subject}`, `nextcloud 7 ${w.gone.subject}`])
    expect(await rowsOf(w.u.anchor.id)).toEqual([`matrix ${w.gone.subject} ok`, `nextcloud ${w.gone.subject} ok`])
  })

  it('rows that cannot be written keep the person in the group, so the next pass tries again', async () => {
    const w = await outside()
    const f = fakes([w.current.subject, w.gone.subject])
    vi.mocked(enqueueDormantRemoveOps).mockRejectedValueOnce(new Error('database away'))
    expect(await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never })).toMatchObject({ removed: [], failed: 1 })
    expect(f.removed).toEqual([])
    expect((await reconcileRemovals(w.u.anchor.id, { adapters: f.adapters, kc: f.kc as never })).removed).toEqual([w.gone.subject])
  })
})

describe('reconcileRemovals: the folder is looked at too', () => {
  beforeEach(async () => { await getDb()`DELETE FROM provisioning_member_ops` })

  /** A unit with a folder, and a sign-in group only if asked for. */
  async function withFolder(o: { group: boolean }) {
    await getDb()`DELETE FROM provisioning_resources`
    const u = await seedKernelUnit(customerId)
    if (o.group) {
      await ensureResourceRow(u.anchor.id, 'keycloak')
      await markResourceOk(u.anchor.id, 'keycloak', 'kc-group')
    }
    await ensureResourceRow(u.anchor.id, 'nextcloud')
    await markResourceOk(u.anchor.id, 'nextcloud', '7:ou-k-unit')
    const current = await seedKernelPerson(customerId)
    const gone = await seedKernelPerson(customerId)
    await seedKernelMembership(customerId, u, current)
    await seedKernelMembership(customerId, u, gone, LAPSED)
    await setRosterMode('kernel')
    return { u, current, gone }
  }

  /** The adapters, with a folder that lists `inFolder` and records who is taken out of it. */
  function folder(f: Fakes, inFolder: string[]) {
    const calls: string[] = []
    const nextcloud: ProvisioningSubsystem = {
      ...f.adapters.nextcloud,
      async listMembers() { return inFolder },
      async removeMember(external, subject) { calls.push(`${external} ${subject}`) },
    }
    return { calls, adapters: { ...f.adapters, nextcloud } }
  }

  it('a membership ended by date leaves the folder although the sign-in group does not hold the person', async () => {
    const w = await withFolder({ group: true })
    const f = fakes([w.current.subject])
    const nc = folder(f, [w.current.subject, w.gone.subject])
    const report = await reconcileRemovals(w.u.anchor.id, { adapters: nc.adapters, kc: f.kc as never })
    expect(report).toMatchObject({ removed: [], queued: [w.gone.subject], failed: 0 })
    expect(f.removed).toEqual([])
    await drainDueMemberOps(nc.adapters)
    expect(nc.calls).toEqual([`7:ou-k-unit ${w.gone.subject}`])
    expect((await auditRows(w.u.anchor.id)).map((r) => r.new_value)).toEqual([`${w.u.anchor.id}:${w.gone.subject}:queued`])

    // the folder still lists the person, as after an add by hand: left there, and said in one line
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect((await reconcileRemovals(w.u.anchor.id, { adapters: nc.adapters, kc: f.kc as never })).queued).toEqual([])
    expect(warn.mock.calls.filter((c) => String(c[0]).includes(w.u.anchor.id))).toHaveLength(1)
    warn.mockRestore()
  })

  it('the tick visits a unit that has a folder and no sign-in group', async () => {
    const w = await withFolder({ group: false })
    const f = fakes([])
    const nc = folder(f, [w.current.subject, w.gone.subject])
    const reports = await reconcileRemovalsTick({ adapters: nc.adapters, kc: f.kc as never })
    expect(reports.map((r) => [r.unitId, r.queued])).toEqual([[w.u.anchor.id, [w.gone.subject]]])
    expect(f.kc.getGroupMembers).not.toHaveBeenCalled()
  })

  it('a folder that another unit holds too keeps everybody', async () => {
    const w = await withFolder({ group: true })
    // units are seeded while the roster is the app's
    await setRosterMode('app')
    const other = await seedKernelUnit(customerId)
    await ensureResourceRow(other.anchor.id, 'nextcloud')
    await markResourceOk(other.anchor.id, 'nextcloud', '7:ou-k-unit')
    await setRosterMode('kernel')
    const f = fakes([w.current.subject])
    const nc = folder(f, [w.current.subject, w.gone.subject])
    expect((await reconcileRemovals(w.u.anchor.id, { adapters: nc.adapters, kc: f.kc as never })).queued).toEqual([])
  })
})
