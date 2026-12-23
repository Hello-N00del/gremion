// What still hangs on an org unit, in both roster modes (user management, U11). The members and the live offices come from
// the roster port (idt in kernel mode); everything else stays on the anchor tables. The delete route passes its locking
// transaction: in kernel mode the roster is read ON it (no second connection), in app mode the legacy counts run on it.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const probe = vi.hoisted(() => ({ reads: 0 }))
vi.mock('$lib/server/roster/kernel-read', async (importOriginal) => {
  const real = await importOriginal<typeof import('$lib/server/roster/kernel-read')>()
  return { ...real, kernelRead: (...args: Parameters<typeof real.kernelRead>) => { probe.reads++; return real.kernelRead(...args) } }
})

import { getDb } from '../db'
import { createAssignment, createRole } from './governance-db'
import { addOrgUnitMember } from './org-units-db'
import { getOrgUnitDependents, type ModuleRefCounts } from './org-unit-dependents'
import {
  endKernelMembership, prepareKernel, seedKernelMembership, seedKernelOffice, seedKernelPerson, seedKernelUnit, setRosterMode,
} from './testing/kernel-mode'
import { inKernel, seedSeat, seedTenure } from '../roster/testing/idt-fixture'

const NO_MODULES: ModuleRefCounts = { boards: null, events: null, finance: 0 }
let customerId: string

beforeAll(async () => {
  await setRosterMode('app')
  customerId = await prepareKernel()
}, 120_000)
afterEach(async () => { await setRosterMode('app') })
afterAll(async () => {
  await setRosterMode('app')
  await getDb()`TRUNCATE org_units RESTART IDENTITY CASCADE`
})

/** The same unit twice: two live members and one live office in the kernel model; the same in the legacy tables. Both also hold ended rows. */
async function parityFixture() {
  const u = await seedKernelUnit(customerId)
  const [a, b, gone, holder, formerHolder] = await Promise.all([1, 2, 3, 4, 5].map(() => seedKernelPerson(customerId)))
  await seedKernelMembership(customerId, u, a!)
  await seedKernelMembership(customerId, u, b!)
  await endKernelMembership(customerId, await seedKernelMembership(customerId, u, gone!))
  const live = await seedKernelOffice(customerId, u, holder!)
  const past = await seedKernelOffice(customerId, u, formerHolder!)
  await inKernel(getDb(), customerId, async (tx) => {
    await tx`UPDATE idt.tenure SET ended_on = greatest(starts_on, current_date), end_reason = 'removed', ended_at = now(), updated_by_kind = 'system' WHERE tenure_id = ${past.tenureId}`
  })
  // the legacy roster of the same unit (rows for the live ones only: an ended one is gone from the legacy tables or not live there)
  for (const p of [a!, b!]) await addOrgUnitMember({ orgUnitId: u.anchor.id, userKeycloakId: p.subject, membershipType: 'elected', termStart: null, termEnd: null, voting: true })
  const role = await createRole({ orgUnitId: u.anchor.id, name: 'Vorsitz', electionMethod: 'manual', isElected: false, gracePeriodDays: 14 })
  await createAssignment({ roleId: role.id, userKeycloakId: holder!.subject, startDate: new Date(Date.now() - 86_400_000 * 5), endDate: new Date(Date.now() + 86_400_000 * 90), assignedByKeycloakId: a!.subject, heliosElectionId: null })
  const old = await createRole({ orgUnitId: u.anchor.id, name: 'Frueher', electionMethod: 'manual', isElected: false, gracePeriodDays: 14 })
  await createAssignment({ roleId: old.id, userKeycloakId: formerHolder!.subject, startDate: new Date(Date.now() - 86_400_000 * 50), endDate: new Date(Date.now() - 86_400_000 * 20), assignedByKeycloakId: a!.subject, heliosElectionId: null })
  await getDb()`UPDATE role_assignments SET status = 'expired' WHERE role_id = ${old.id}`
  void live
  return u
}

describe('getOrgUnitDependents: members and live offices through the roster port', () => {
  it('kernel mode counts what app mode counts for the same unit', async () => {
    const u = await parityFixture()
    const app = await getOrgUnitDependents(getDb(), u.anchor.id, NO_MODULES)
    expect(app.members).toBe(2)
    expect(app.offices).toBe(1)
    await setRosterMode('kernel')
    const kernel = await getOrgUnitDependents(getDb(), u.anchor.id, NO_MODULES)
    expect(kernel).toEqual(app)
  })

  it('kernel mode does not read the legacy tables for them (a legacy-only member and office are not counted)', async () => {
    const u = await seedKernelUnit(customerId)
    await addOrgUnitMember({ orgUnitId: u.anchor.id, userKeycloakId: 'legacy-only', membershipType: 'elected', termStart: null, termEnd: null, voting: true })
    const role = await createRole({ orgUnitId: u.anchor.id, name: 'Nur alt', electionMethod: 'manual', isElected: false, gracePeriodDays: 14 })
    await createAssignment({ roleId: role.id, userKeycloakId: 'legacy-only', startDate: new Date(Date.now() - 86_400_000), endDate: new Date(Date.now() + 86_400_000 * 90), assignedByKeycloakId: 'legacy-only', heliosElectionId: null })
    await setRosterMode('kernel')
    const d = await getOrgUnitDependents(getDb(), u.anchor.id, NO_MODULES)
    expect(d.members).toBe(0)
    expect(d.offices).toBe(0)
  })

  it('kernel mode counts people placed for a later start as well: a delete would withdraw what is already arranged', async () => {
    const u = await seedKernelUnit(customerId)
    const [member, holder] = await Promise.all([1, 2].map(() => seedKernelPerson(customerId)))
    await seedKernelMembership(customerId, u, member!, { validFrom: 'current_date + 10' })
    await inKernel(getDb(), customerId, async (tx) => {
      const seatId = await seedSeat(tx, customerId, { bodyId: u.bodyId, unitId: u.unitId, title: 'Later office' })
      await seedTenure(tx, customerId, { bodyId: u.bodyId, seatId, personId: holder!.personId, startsOn: 'current_date + 10' })
    })
    await setRosterMode('kernel')
    expect(await getOrgUnitDependents(getDb(), u.anchor.id, NO_MODULES)).toMatchObject({ members: 1, offices: 1 })
    const onTx = await getDb().begin((tx) => getOrgUnitDependents(tx, u.anchor.id, NO_MODULES))
    expect(onTx).toMatchObject({ members: 1, offices: 1 })
  })

  it('the other counts (children, protocols, ...) stay on the anchor tables in kernel mode', async () => {
    const u = await seedKernelUnit(customerId)
    await getDb()`INSERT INTO org_units (name, kind, visibility, parent_id) VALUES ('child', 'committee', 'all_members', ${u.anchor.id})`
    await setRosterMode('kernel')
    expect((await getOrgUnitDependents(getDb(), u.anchor.id, NO_MODULES)).children).toBe(1)
  })

  it('on the delete route\'s locking transaction the roster is read on that transaction: no second connection', async () => {
    const u = await parityFixture()
    await setRosterMode('kernel')
    probe.reads = 0
    const d = await getDb().begin(async (tx) => {
      await tx`SELECT id FROM org_units WHERE id = ${u.anchor.id} FOR UPDATE`
      return getOrgUnitDependents(tx, u.anchor.id, NO_MODULES)
    })
    expect(d).toMatchObject({ members: 2, offices: 1 })
    expect(probe.reads, 'kernelRead opens its own connection').toBe(0)
  })

  it('app mode keeps the legacy counts on the transaction it is given', async () => {
    const u = await parityFixture()
    const d = await getDb().begin(async (tx) => {
      await tx`SELECT id FROM org_units WHERE id = ${u.anchor.id} FOR UPDATE`
      return getOrgUnitDependents(tx, u.anchor.id, NO_MODULES)
    })
    expect(d).toMatchObject({ members: 2, offices: 1 })
  })
})
