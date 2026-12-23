// Fixtures for the integration tests of the governance internals that run in KERNEL mode (user management, U11).
// Test code only. The integration database is shared by every file and idt rows are never deleted, so every row
// seeded here carries a fresh random id and subject, and a test that flips the roster source restores `app` in a
// `finally`/`afterEach` (a flag left at `kernel` would make the next file's legacy deletes raise `roster_frozen`).
import { applyKernelChain } from '$lib/server/roster/testing/apply-kernel-chain'
import { inKernel, seedBody, seedKernelBase, seedMembership, seedPerson, seedSeat, seedTenure, seedUnit } from '$lib/server/roster/testing/idt-fixture'
import { getDb } from '$lib/server/db'
import { resetRolloutCacheForTest, setRollout } from '$lib/server/rollout'
import { requireTenant } from '$lib/server/tenant/context'
import { createOrgUnit, type OrgUnit } from '../org-units-db'

/** Flips `roster.source` for this customer and forgets the process cache. `app` removes the row (the default). */
export async function setRosterMode(mode: 'app' | 'kernel'): Promise<void> {
  if (mode === 'kernel') await setRollout('roster.source', 'kernel', 'u11-test')
  else await getDb()`DELETE FROM rollout_flag WHERE key = 'roster.source'`
  resetRolloutCacheForTest()
}

/** The kernel chain, the unit kinds and the vendor roles: what every kernel-mode test needs first. Idempotent. */
export async function prepareKernel(): Promise<string> {
  const db = getDb()
  const customerId = requireTenant().id
  await applyKernelChain(db)
  await seedKernelBase(db, customerId)
  return customerId
}

export interface KernelUnit {
  /** the legacy anchor (org_units row); its id is idt.org_unit.app_unit_id */
  anchor: OrgUnit
  bodyId: string
  unitId: string
}

/** An anchor row (made in APP mode: the freeze refuses it afterwards) and its unit in the kernel model. */
export async function seedKernelUnit(customerId: string, o: { name?: string; kind?: 'committee' | 'council' | 'group' } = {}): Promise<KernelUnit> {
  const anchor = await createOrgUnit({
    name: o.name ?? `U11 ${Math.random().toString(36).slice(2, 8)}`, description: null, parentId: null, kind: o.kind ?? 'committee',
    visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: false,
  })
  return inKernel(getDb(), customerId, async (tx) => {
    const bodyId = await seedBody(tx, customerId)
    const u = await seedUnit(tx, customerId, bodyId, { kind: o.kind ?? 'committee', appUnitId: anchor.id })
    return { anchor, bodyId, unitId: u.unitId }
  })
}

export interface KernelPerson {
  personId: string
  subject: string
}

export async function seedKernelPerson(customerId: string): Promise<KernelPerson> {
  return inKernel(getDb(), customerId, async (tx) => {
    const p = await seedPerson(tx, customerId)
    return { personId: p.personId, subject: p.subject! }
  })
}

export type MembershipOpts = Partial<Parameters<typeof seedMembership>[2]>

export async function seedKernelMembership(customerId: string, u: KernelUnit, p: KernelPerson, o: MembershipOpts = {}): Promise<string> {
  return inKernel(getDb(), customerId, (tx) => seedMembership(tx, customerId, { bodyId: u.bodyId, unitId: u.unitId, personId: p.personId, ...o }))
}

/** An office in the unit and a tenure of the person in it (open, no planned end). */
export async function seedKernelOffice(customerId: string, u: KernelUnit, p: KernelPerson): Promise<{ seatId: string; tenureId: string }> {
  return inKernel(getDb(), customerId, async (tx) => {
    const seatId = await seedSeat(tx, customerId, { bodyId: u.bodyId, unitId: u.unitId, title: `Office ${Math.random().toString(36).slice(2, 8)}` })
    const tenureId = await seedTenure(tx, customerId, { bodyId: u.bodyId, seatId, personId: p.personId })
    return { seatId, tenureId }
  })
}

/** Ends the membership at once, the way a removal does (valid_until today, ended_at now). */
export async function endKernelMembership(customerId: string, membershipId: string): Promise<void> {
  await inKernel(getDb(), customerId, async (tx) => {
    await tx`UPDATE idt.membership SET valid_until = greatest(valid_from, current_date), end_reason = 'removed', ended_at = now(), updated_by_kind = 'system', updated_by = NULL WHERE membership_id = ${membershipId}`
  })
}

/** What the voting flag of a membership says: correctMembership changes it with an UPDATE like this one. */
export async function setKernelVoting(customerId: string, membershipId: string, voting: boolean): Promise<void> {
  await inKernel(getDb(), customerId, async (tx) => {
    await tx`UPDATE idt.membership SET voting = ${voting}, updated_by_kind = 'system', updated_by = NULL WHERE membership_id = ${membershipId}`
  })
}
