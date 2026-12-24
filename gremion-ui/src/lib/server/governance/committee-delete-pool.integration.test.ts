// The kernel-mode committee delete needs one pool connection: what its transaction needs it reads on itself, and the dormant removal rows of a
// delete that was rolled back are made due once the transaction has ended.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '$lib/server/db'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import { unitIdFor } from '$lib/server/roster/ids'
import { kernelWrite, systemWriter } from '$lib/server/roster/system-writer'
import { createCommittee } from '$lib/server/roster/unit-writer'
import { withOneConnection, within } from '$lib/server/roster/testing/one-connection'
import { startPortWorld, type PortWorld } from '$lib/server/roster/testing/port-world'
import { deleteCommitteeInKernel } from './committee-delete'

const h = vi.hoisted(() => ({ teardownFails: false, removed: [] as string[] }))
vi.mock('$lib/server/keycloak-admin', async (orig) => {
  const real = await orig<typeof import('$lib/server/keycloak-admin')>()
  const kc = {
    // asked before a delete: this is no group of the platform
    getGroup: async (id: string) => ({ id, name: 'Gremium', path: '/Gremium' }),
    deleteGroup: async (id: string) => {
      if (h.teardownFails) throw new Error('scripted teardown failure')
      h.removed.push(id)
    },
  }
  return { ...real, getKeycloakAdminClientForCurrentTenant: () => kc }
})

let w: PortWorld
beforeEach(async () => {
  w = await startPortWorld()
  h.teardownFails = false
  h.removed.length = 0
}, 120_000)
afterEach(async () => {
  await w.close()
})
afterAll(async () => {
  await getDb()`DELETE FROM rollout_flag`
})

const none = { boards: null, events: null, finance: 0 }
const opsOf = async (unitId: string) =>
  (await getDb()<{ user_keycloak_id: string; due: boolean }[]>`SELECT user_keycloak_id, (next_attempt_at IS NULL OR next_attempt_at <= now()) AS due FROM provisioning_member_ops WHERE org_unit_id = ${unitId}::uuid`) as { user_keycloak_id: string; due: boolean }[]

/** One group per committee: rows that other test files leave behind must not hold the same one. */
const groupOf = (unitId: string) => `ext-keycloak-${unitId}`

/** A committee with a Keycloak group in the ledger and an office whose term ran out without being closed (the delete ends that row). */
async function deletable(admin: string) {
  const unit = await w.as(admin, () => createCommittee({ name: `Gremium ${admin.slice(0, 8)}`, description: null, parentId: null, kind: 'council', visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: false }))
  await getDb()`INSERT INTO provisioning_resources (org_unit_id, subsystem, external_id, status) VALUES (${unit.id}::uuid, 'keycloak', ${groupOf(unit.id)}, 'ok')`
  const person = await w.person()
  const at = (await unitIdFor(unit.id))!
  const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
  await kernelWrite(async (tx) => {
    const writer = systemWriter(tx)
    const { seatId } = await writer.upsertSeat({ appSeatId: null, bodyId: at.bodyId, unitId: at.orgUnitId, title: 'Past office', fillMode: 'appointment', graceDays: 0, roleKey: null })
    await writer.startTenure({ bodyId: at.bodyId, seatId, personId: person.personId, startsOn: days(-100), plannedEndOn: days(-60) })
  })
  return { unit, former: person.sub }
}

describe('a pool of one connection', () => {
  it('a delete finishes: the ledger is read on the transaction and the group is torn down', { timeout: 60_000 }, async () => {
    const admin = w.account()
    const { unit } = await deletable(admin)
    await withOneConnection(async () => {
      expect(await w.as(admin, () => within(deleteCommitteeInKernel(unit.id, none)))).toBeNull()
      expect(h.removed).toEqual([groupOf(unit.id)])
      expect(await getOrgUnit(unit.id)).toBeNull()
    })
  })

  it('a failed teardown finishes with 207, keeps the committee and leaves the removal rows due', { timeout: 60_000 }, async () => {
    const admin = w.account()
    const { unit, former } = await deletable(admin)
    h.teardownFails = true
    await withOneConnection(async () => {
      const res = await w.as(admin, () => within(deleteCommitteeInKernel(unit.id, none)))
      expect(res?.status).toBe(207)
      expect(await getOrgUnit(unit.id)).not.toBeNull()
      expect((await opsOf(unit.id)).filter((o) => o.user_keycloak_id === former).map((o) => o.due)).toEqual([true])
    })
  })
})
