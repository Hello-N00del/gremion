// The structure writes of the jobs without a signed-in person (user management, U14): a committee is its anchor AND its kernel unit under one id in one
// transaction, an office is a seat, a member is written if absent. App mode writes the anchor only, as it always did.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import type { CreateOrgUnitInput } from '../governance/org-units-db'
import { resetRolloutCacheForTest, setRollout } from '../rollout'
import { requireTenant } from '../tenant/context'
import { kernelRead } from './kernel-read'
import { kernelWrite, systemWriter } from './system-writer'
import { createUnit, createUnitIn, ensureOfficeIn, placeMemberIn, StructureError, withStructureTx } from './system-structure'
import { resetRosterWorld } from './testing/backfill-world'

beforeAll(async () => {
  await resetRosterWorld()
}, 120_000)
beforeEach(async () => {
  resetRolloutCacheForTest()
})
afterEach(async () => {
  // the flag of this file must not freeze the files after it (the cache too)
  await getDb()`TRUNCATE rollout_flag`
  resetRolloutCacheForTest()
})

const goKernel = () => setRollout('roster.source', 'kernel', 'test')
const input = (o: Partial<CreateOrgUnitInput> = {}): CreateOrgUnitInput => ({
  name: `Gremium ${randomUUID().slice(0, 8)}`,
  description: null,
  parentId: null,
  kind: 'committee',
  visibility: 'all_members',
  wantsMatrixRoom: false,
  wantsNextcloudFolder: false,
  ...o,
})
type UnitRow = { org_unit_id: string; app_unit_id: string; body_id: string; kind_key: string; name: string }
const idtUnit = (id: string) =>
  kernelRead(async (tx) => (await tx`SELECT org_unit_id::text AS org_unit_id, app_unit_id::text AS app_unit_id, body_id::text AS body_id, kind_key, name FROM idt.org_unit WHERE app_unit_id = ${id}::uuid`) as unknown as UnitRow[])
const anchors = async (id: string) => (await getDb()`SELECT id::text AS id FROM org_units WHERE id = ${id}::uuid`) as unknown as { id: string }[]
const person = () => ({ sub: randomUUID(), name: 'Test Person', email: `${randomUUID().slice(0, 8)}@example.org`, enabled: true })
const v7 = () => randomUUID().replace(/^(.{14}).(.*)$/, '$17$2')

describe('createUnit', () => {
  it('app mode writes the anchor only (no kernel unit), and runs the paired work on the same transaction', async () => {
    let paired = 0
    const unit = await createUnit(input(), async (_tx, u) => {
      paired++
      expect(u.id).toBeTruthy()
    })
    expect(paired).toBe(1)
    expect(await anchors(unit.id)).toHaveLength(1)
    expect(await idtUnit(unit.id)).toEqual([])
  })

  it('kernel mode: the anchor id is org_unit_id and app_unit_id, a root makes its body, a child joins its parent body, the id is a v7', async () => {
    await goKernel()
    const root = await createUnit(input({ kind: 'council' }))
    const [rk] = await idtUnit(root.id)
    expect(rk).toMatchObject({ org_unit_id: root.id, app_unit_id: root.id, kind_key: 'council' })
    expect(root.id[14]).toBe('7')
    const body = (await kernelRead(async (tx) => (await tx`SELECT kind_key, name FROM idt.body WHERE body_id = ${rk!.body_id}::uuid`) as unknown as { kind_key: string; name: string }[]))[0]
    expect(body).toMatchObject({ kind_key: 'stura', name: root.name })
    const child = await createUnit(input({ parentId: root.id }))
    const [ck] = await idtUnit(child.id)
    expect(ck!.body_id).toBe(rk!.body_id)
    expect(ck!.kind_key).toBe('committee')
  })

  it('kernel mode: a unit whose parent has no kernel unit writes NOTHING (neither the anchor nor a unit)', async () => {
    // an anchor with no kernel unit: made in app mode, before the flag
    const parent = await createUnit(input({ kind: 'council' }))
    await goKernel()
    const before = Number(((await getDb()`SELECT count(*)::int AS n FROM org_units`) as unknown as { n: number }[])[0]!.n)
    await expect(createUnit(input({ parentId: parent.id }))).rejects.toBeInstanceOf(StructureError)
    expect(Number(((await getDb()`SELECT count(*)::int AS n FROM org_units`) as unknown as { n: number }[])[0]!.n)).toBe(before)
  })

  it('kernel mode: the paired work failing rolls back the anchor AND the kernel unit', async () => {
    await goKernel()
    const data = input({ id: v7() })
    await expect(
      createUnit(data, async () => {
        throw new Error('ledger failed')
      }),
    ).rejects.toThrow('ledger failed')
    expect(await anchors(data.id!)).toEqual([])
    expect(await idtUnit(data.id!)).toEqual([])
  })

  it('the anchor insert needs the structure writer: a plain transaction is refused by the freeze', async () => {
    await goKernel()
    await expect(
      kernelWrite(async (tx) => {
        await createUnitIn(tx, input())
      }),
    ).rejects.toMatchObject({ code: '55000' })
  })

  it('reads the source fresh: a flag that changed after a cached read is the one used', async () => {
    const first = await createUnit(input())
    expect(await idtUnit(first.id)).toEqual([])
    await goKernel() // the 5 s cache may still say `app`; the lock reads the row
    const second = await createUnit(input())
    expect(await idtUnit(second.id)).toHaveLength(1)
  })
})

describe('offices and people', () => {
  async function unit() {
    await goKernel()
    return createUnit(input({ kind: 'council' }))
  }

  it('ensureOfficeIn makes one office with its own random bundle role and finds it again', async () => {
    const u = await unit()
    const a = await withStructureTx((tx) => ensureOfficeIn(tx, { appUnitId: u.id, title: 'Vorsitz', electionMethod: 'helios', gracePeriodDays: 14 }))
    const b = await withStructureTx((tx) => ensureOfficeIn(tx, { appUnitId: u.id, title: 'Vorsitz', electionMethod: 'helios', gracePeriodDays: 14 }))
    expect(a.created).toBe(true)
    expect(b).toEqual({ seatId: a.seatId, created: false })
    const seat = (await kernelRead(async (tx) => (await tx`SELECT fill_mode, grace_days, conferred_role_key, app_seat_id FROM idt.seat WHERE seat_id = ${a.seatId}::uuid`) as unknown as { fill_mode: string; grace_days: number; conferred_role_key: string; app_seat_id: string | null }[]))[0]!
    expect(seat).toMatchObject({ fill_mode: 'direct_election', grace_days: 14, app_seat_id: null })
    expect(seat.conferred_role_key).toMatch(/^ofc_[0-9a-f]{12}$/)
  })

  it('two offices made at once get two different bundle roles', async () => {
    const u = await unit()
    const seats = await withStructureTx(async (tx) => [
      await ensureOfficeIn(tx, { appUnitId: u.id, title: 'A', electionMethod: 'manual', gracePeriodDays: 0 }),
      await ensureOfficeIn(tx, { appUnitId: u.id, title: 'B', electionMethod: 'manual', gracePeriodDays: 0 }),
    ])
    const keys = await kernelRead(async (tx) => (await tx`SELECT conferred_role_key FROM idt.seat WHERE seat_id = ANY(${seats.map((s) => s.seatId)}::uuid[])`) as unknown as { conferred_role_key: string }[])
    expect(new Set(keys.map((k) => k.conferred_role_key)).size).toBe(2)
  })

  it('placeMemberIn writes the person and the membership with the backfill kind, and the trigger derives the grant; a repeat changes nothing', async () => {
    const u = await unit()
    const p = person()
    const first = await withStructureTx((tx) => placeMemberIn(tx, { appUnitId: u.id, person: p, membershipType: 'unelected', voting: false }))
    expect(first.outcome).toBe('added')
    const row = (await kernelRead(async (tx) => (await tx`SELECT participation_kind, voting, source FROM idt.membership WHERE membership_id = ${first.membershipId}::uuid`) as unknown as { participation_kind: string; voting: boolean; source: string }[]))[0]
    expect(row).toEqual({ participation_kind: 'non_voting_helper', voting: false, source: 'provisioning' })
    const grants = await kernelRead(async (tx) => (await tx`SELECT role_key, source FROM idt.authz_grant WHERE origin_membership_id = ${first.membershipId}::uuid`) as unknown as { role_key: string; source: string }[])
    expect(grants).toEqual([{ role_key: 'helper', source: 'membership_default' }])
    const version = await kernelRead(async (tx) => (await tx`SELECT row_version::text AS v FROM idt.membership WHERE membership_id = ${first.membershipId}::uuid`) as unknown as { v: string }[])
    const again = await withStructureTx((tx) => placeMemberIn(tx, { appUnitId: u.id, person: p, membershipType: 'elected', voting: true }))
    expect(again).toMatchObject({ outcome: 'present', membershipId: first.membershipId })
    const after = await kernelRead(async (tx) => (await tx`SELECT participation_kind, voting, row_version::text AS v FROM idt.membership WHERE membership_id = ${first.membershipId}::uuid`) as unknown as { participation_kind: string; voting: boolean; v: string }[])
    expect(after[0]).toMatchObject({ participation_kind: 'non_voting_helper', voting: false, v: version[0]!.v })
  })

  it('a disabled person is never reactivated or placed, and a switched-off account makes no person', async () => {
    const u = await unit()
    const p = person()
    const personId = await kernelWrite((tx) => systemWriter(tx).ensurePerson(p.sub, { name: p.name, email: p.email }))
    await kernelWrite((tx) => systemWriter(tx).setPersonState(personId, 'disabled'))
    const r = await withStructureTx((tx) => placeMemberIn(tx, { appUnitId: u.id, person: p, membershipType: 'elected', voting: true }))
    expect(r.outcome).toBe('person_disabled')
    const state = (await kernelRead(async (tx) => (await tx`SELECT account_state FROM idt.person WHERE person_id = ${personId}::uuid`) as unknown as { account_state: string }[]))[0]!.account_state
    expect(state).toBe('disabled')
    const off = person()
    expect((await withStructureTx((tx) => placeMemberIn(tx, { appUnitId: u.id, person: { ...off, enabled: false }, membershipType: 'elected', voting: true }))).outcome).toBe('account_disabled')
    expect(await kernelRead(async (tx) => (await tx`SELECT 1 FROM idt.person WHERE idp_subject = ${off.sub}`) as unknown as unknown[])).toEqual([])
  })

  describe('a person whose membership ended today, or has not started yet (the inclusive validity range refuses an overlap)', () => {
    const KIND = 'elected_member' as const
    const dayOffset = async (days: number) => (await kernelRead(async (tx) => (await tx`SELECT (current_date + ${days}::int)::text AS d`) as unknown as { d: string }[]))[0]!.d
    // the person is placed by hand with a start day, as an earlier job or a person in the product did
    async function earlier(startOffset: number, p = person()) {
      const u = await unit()
      const [k] = await idtUnit(u.id)
      const personId = await kernelWrite((tx) => systemWriter(tx).ensurePerson(p.sub, { name: p.name, email: p.email }))
      const validFrom = await dayOffset(startOffset)
      const m = await kernelWrite((tx) => systemWriter(tx).startMembership({ bodyId: k!.body_id, unitId: k!.org_unit_id, personId, kind: KIND, voting: true, validFrom, source: 'provisioning' }))
      return { u, p, personId, membershipId: m.membershipId, body: k!.body_id, unitId: k!.org_unit_id }
    }
    const rows = async (personId: string) =>
      kernelRead(async (tx) => (await tx`SELECT membership_id::text AS id, valid_from::text AS valid_from, valid_until::text AS valid_until, ended_at IS NOT NULL AS ended FROM idt.membership WHERE person_id = ${personId}::uuid ORDER BY valid_from`) as unknown as { id: string; valid_from: string; valid_until: string | null; ended: boolean }[])

    it('ended today, started earlier: the new membership is written and the old one moves to the day before (succession_day_shift)', async () => {
      await goKernel()
      const e = await earlier(-10)
      await kernelWrite((tx) => systemWriter(tx).endMembership(e.membershipId, { reason: 'removed', now: true }))
      const r = await withStructureTx((tx) => placeMemberIn(tx, { appUnitId: e.u.id, person: e.p, membershipType: 'elected', voting: true }))
      expect(r.outcome).toBe('added')
      const list = await rows(e.personId)
      expect(list).toHaveLength(2)
      expect(list[0]).toMatchObject({ id: e.membershipId, valid_from: await dayOffset(-10), valid_until: await dayOffset(-1), ended: true })
      expect(list[1]).toMatchObject({ id: r.membershipId, valid_from: await dayOffset(0), valid_until: null })
      const notes = await kernelRead(async (tx) => (await tx`SELECT kind, basis_note FROM idt.roster_change WHERE membership_id = ${e.membershipId}::uuid`) as unknown as { kind: string; basis_note: string }[])
      expect(notes).toEqual([{ kind: 'term_shift', basis_note: 'succession_day_shift' }])
    })

    it('started and ended today: nothing is written and the outcome says so, and the next row of the list is not stopped', async () => {
      await goKernel()
      const e = await earlier(0)
      await kernelWrite((tx) => systemWriter(tx).endMembership(e.membershipId, { reason: 'removed', now: true }))
      const before = await rows(e.personId)
      const r = await withStructureTx((tx) => placeMemberIn(tx, { appUnitId: e.u.id, person: e.p, membershipType: 'elected', voting: true }))
      expect(r).toMatchObject({ outcome: 'same_day_restart', membershipId: null })
      expect(await rows(e.personId)).toEqual(before)
      // the same transaction still works for another person (nothing was poisoned)
      const other = await withStructureTx((tx) => placeMemberIn(tx, { appUnitId: e.u.id, person: person(), membershipType: 'elected', voting: true }))
      expect(other.outcome).toBe('added')
    })

    it('a membership that starts later: nothing is written, the outcome is scheduled', async () => {
      await goKernel()
      const e = await earlier(30)
      const before = await rows(e.personId)
      const r = await withStructureTx((tx) => placeMemberIn(tx, { appUnitId: e.u.id, person: e.p, membershipType: 'elected', voting: true }))
      expect(r).toMatchObject({ outcome: 'scheduled', membershipId: null })
      expect(await rows(e.personId)).toEqual(before)
    })
  })

  it('every row belongs to this customer', async () => {
    const u = await unit()
    const rows = await kernelRead(async (tx) => (await tx`SELECT customer_id::text AS c FROM idt.org_unit WHERE app_unit_id = ${u.id}::uuid`) as unknown as { c: string }[])
    expect(rows[0]!.c).toBe(requireTenant().id)
  })
})
