// What a roster write says when something around it fails: the committee that could not be completed, the row that could not be read back, the
// realm roles that could not follow, a source that moves between the two steps of a delete, a hand-over that is refused, an audit entry that
// could not be written.
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ reads: 0, failReadsAfter: Number.POSITIVE_INFINITY }))
vi.mock('./ids', async (orig) => {
  const real = await orig<typeof import('./ids')>()
  return {
    ...real,
    rosterRead: (...args: Parameters<typeof real.rosterRead>) => (++h.reads > h.failReadsAfter ? Promise.reject(new TypeError('scripted read failure')) : real.rosterRead(...args)),
  }
})

import { getDb } from '../db'
import { getRolloutFresh } from '../rollout'
import { addOrgUnitMember, getOrgUnit, listOrgUnitMembers } from '../governance/org-units-db'
import { createRole, replaceAssignment, getActiveAssignment } from '../governance/governance-db'
import { createCommittee, deleteCommittee, setGroupMemberRole } from './unit-writer'
import { portDeps } from './kernel-port'
import { kernelRead } from './kernel-read'
import { takeRosterWarnings } from './write-fence'
import { startPortWorld, type PortWorld } from './testing/port-world'

let w: PortWorld
beforeEach(async () => {
  w = await startPortWorld()
  h.reads = 0
  h.failReadsAfter = Number.POSITIVE_INFINITY
}, 120_000)
afterEach(async () => {
  await w.close()
})
afterAll(async () => {
  await getDb()`DELETE FROM rollout_flag`
})

const input = (o: Record<string, unknown> = {}) => ({ name: `Gremium ${randomUUID().slice(0, 8)}`, description: null, parentId: null, kind: 'group', visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: false, ...o }) as never
const committee = (admin: string, o: Record<string, unknown> = {}) => w.as(admin, () => createCommittee(input(o)))
const unitState = (id: string) => kernelRead(async (tx) => (await tx<{ state: string }[]>`SELECT state FROM idt.org_unit WHERE app_unit_id = ${id}`)[0]?.state ?? null)
const day = (offset: number) => new Date(Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`) + offset * 86_400_000)

describe('createCommittee', () => {
  it('an unexpected error in the kernel step names the committee (outcome_unknown) and the same call completes it', async () => {
    const admin = w.account()
    const data = input() as unknown as { name: string }
    h.failReadsAfter = 0
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const err = (await w.as(admin, () => createCommittee(data as never)).catch((e: unknown) => e)) as { code: string; extra: { committeeId: string } }
    expect(err.code).toBe('outcome_unknown')
    expect((await getOrgUnit(err.extra.committeeId))?.name).toBe(data.name)
    h.failReadsAfter = Number.POSITIVE_INFINITY
    const done = await w.as(admin, () => createCommittee({ ...data, id: err.extra.committeeId } as never, { completes: true }))
    expect(done.id).toBe(err.extra.committeeId)
    expect(await unitState(done.id)).toBe('active')
  })
})

describe('a placement that cannot be read back', () => {
  it('answers what was written: an existing non-voting member stays non-voting', async () => {
    const admin = w.account()
    const unit = await committee(admin)
    const sub = w.account()
    const add = () => w.as(admin, () => addOrgUnitMember({ orgUnitId: unit.id, userKeycloakId: sub, membershipType: 'unelected', termStart: null, termEnd: null }))
    const first = await w.as(admin, () => addOrgUnitMember({ orgUnitId: unit.id, userKeycloakId: sub, membershipType: 'unelected', termStart: null, termEnd: null, voting: false }))
    h.reads = 0
    h.failReadsAfter = 1 // the lookup before the write succeeds, the read-back fails
    const again = await add()
    expect(again).toMatchObject({ id: first.id, user_keycloak_id: sub, voting: false, membership_type: 'unelected' })
    expect(again.term_start).toEqual(first.term_start)
    expect(again.joined_at).toEqual(first.joined_at)
  })
})

describe('the realm roles that cannot follow a placement', () => {
  it('an error that is not the directory\'s is not reported as keycloak_failed', async () => {
    const admin = w.account()
    const unit = await committee(admin)
    portDeps.project = async () => {
      throw new TypeError('something else')
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnings = await w.as(admin, async () => {
      await addOrgUnitMember({ orgUnitId: unit.id, userKeycloakId: w.account(), membershipType: 'unelected', termStart: null, termEnd: null, voting: false })
      return takeRosterWarnings()
    })
    expect(warnings).toEqual([expect.objectContaining({ code: 'projection_failed', detail: 'projection_error' })])
    expect(log.mock.calls.flat().join(' ')).toContain('TypeError')
    log.mockRestore()
  })
})

describe('deleteCommittee', () => {
  it('a source that moves between the archive and the anchor delete refuses the delete: the anchor stays', async () => {
    const admin = w.account()
    const unit = await committee(admin)
    // the flip back, committed by another process right after the kernel archived the unit
    await getDb().unsafe(`CREATE OR REPLACE FUNCTION aroster_flip_back() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE public.rollout_flag SET value = 'app' WHERE key = 'roster.source'; RETURN NEW; END $$`)
    await getDb().unsafe(`CREATE TRIGGER aroster_flip_back_trg AFTER UPDATE OF state ON idt.org_unit FOR EACH ROW EXECUTE FUNCTION aroster_flip_back()`)
    try {
      const err = await w.as(admin, () => deleteCommittee(unit.id)).catch((e: unknown) => e)
      expect(err).toMatchObject({ code: 'roster_frozen' })
      expect(await getRolloutFresh('roster.source', getDb() as never)).toBe('app')
      expect(await getOrgUnit(unit.id)).not.toBeNull()
    } finally {
      await getDb().unsafe(`DROP TRIGGER IF EXISTS aroster_flip_back_trg ON idt.org_unit`)
      await getDb().unsafe(`DROP FUNCTION IF EXISTS aroster_flip_back()`)
    }
  })
})

describe('a hand-over that is refused for what is known beforehand', () => {
  /** An office whose holder's own term ended with his grace long ago on paper: the hand-over closes him first. */
  async function lapsed(admin: string) {
    const unit = await committee(admin)
    const holder = w.account()
    await w.as(admin, () => addOrgUnitMember({ orgUnitId: unit.id, userKeycloakId: holder, membershipType: 'unelected', termStart: null, termEnd: null, voting: false }))
    const role = await w.as(admin, () => createRole({ orgUnitId: unit.id, name: 'Office', electionMethod: 'manual', isElected: false, gracePeriodDays: 1 }))
    await w.as(admin, () => replaceAssignment(null, { roleId: role.id, userKeycloakId: holder, startDate: day(-100), endDate: day(10), assignedByKeycloakId: admin, heliosElectionId: null }))
    return { role, holder, existing: (await getActiveAssignment(role.id))! }
  }
  const cases: [string, (admin: string) => Promise<string>, string][] = [
    ['oneself', async (admin) => admin, 'self_grant'],
    ['an account the directory does not know', async () => randomUUID(), 'person_unknown'],
    ['a switched-off account', async () => w.account(undefined, { enabled: false }), 'account_disabled'],
  ]
  for (const [name, successor, code] of cases) {
    it(`${name} (${code}): the predecessor is not closed`, async () => {
      const admin = w.account()
      const { role, existing } = await lapsed(admin)
      const next = await successor(admin)
      w.kernel.calls.length = 0
      const err = await w
        .as(admin, () => replaceAssignment(existing, { roleId: role.id, userKeycloakId: next, startDate: day(60), endDate: day(200), assignedByKeycloakId: admin, heliosElectionId: null }))
        .catch((e: unknown) => e)
      expect(err).toMatchObject({ code })
      expect(w.kernel.calls.map((c) => c.op)).not.toContain('endTenure')
      expect((await getActiveAssignment(role.id))?.id).toBe(existing.id)
    })
  }
})

describe('setGroupMemberRole', () => {
  it('tells its caller whether the change was recorded', async () => {
    const admin = w.account()
    const unit = await committee(admin)
    expect(await w.as(admin, () => setGroupMemberRole(unit.id, 'helper'))).toBe(true)
    portDeps.audit = async () => {
      throw new Error('the audit table is not writable')
    }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await w.as(admin, () => setGroupMemberRole(unit.id, null))).toBe(false)
    expect(await listOrgUnitMembers(unit.id)).toEqual([])
  })
})
