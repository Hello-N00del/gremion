// The first-login auto-join once the roster lives in the kernel model (user management, U12b): the rooms come from the
// memberships the roster port calls live, not from the legacy table, which keeps its rows as they were at the cutover.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'
import { getDb } from '../db'
import { createOrgUnit, addOrgUnitMember } from '../governance/org-units-db'
import { resetRolloutCacheForTest, setRollout } from '../rollout'
import { applyKernelChain } from '../roster/testing/apply-kernel-chain'
import { inKernel, seedBody, seedKernelBase, seedMembership, seedPerson, seedUnit } from '../roster/testing/idt-fixture'
import { requireTenant } from '../tenant/context'
import { autoJoinOwnUnitRooms, listOwnUnitRoomIds } from './auto-join'

const joined = vi.hoisted(() => [] as string[])
vi.mock('./backend', () => ({ getMessagesBackend: () => ({ synapse: () => ({ forceJoinRoom: async (roomId: string) => void joined.push(roomId) }) }) }))
vi.mock('./admin/room-admin', () => ({ getRoomArchiveMarker: async () => null }))

const room = `!u12b-${randomUUID().slice(0, 8)}:matrix.test`
const who = { member: '', left: '', newcomer: '' }

async function resetRoster(): Promise<void> {
  const sql = getDb()
  await sql`DELETE FROM rollout_flag WHERE key = 'roster.source'`
  resetRolloutCacheForTest()
  await sql`TRUNCATE org_units RESTART IDENTITY CASCADE`
}

beforeAll(async () => {
  await resetRoster()
  const sql = getDb()
  const customerId = requireTenant().id
  await applyKernelChain(sql)
  await seedKernelBase(sql, customerId)
  const unit = await createOrgUnit({
    name: 'Raumgremium', description: null, parentId: null, kind: 'committee',
    visibility: 'committee_only', wantsMatrixRoom: true, wantsNextcloudFolder: false,
  })
  await inKernel(sql, customerId, async (tx) => {
    const bodyId = await seedBody(tx, customerId)
    // the kernel unit that carries the legacy unit's id
    const k = await seedUnit(tx, customerId, bodyId, { appUnitId: unit.id })
    for (const name of ['member', 'left', 'newcomer'] as const) {
      const person = await seedPerson(tx, customerId)
      who[name] = person.subject!
      const ended = name === 'left' ? { validUntil: 'current_date - 1', endedAt: "now() - interval '1 day'" } : {}
      await seedMembership(tx, customerId, { bodyId, unitId: k.unitId, personId: person.personId, ...ended })
    }
  })
  // the legacy rows as the cutover froze them: the newcomer was placed afterwards and has none
  for (const userKeycloakId of [who.member, who.left]) {
    await addOrgUnitMember({ orgUnitId: unit.id, userKeycloakId, membershipType: 'elected', termStart: null, termEnd: null })
  }
  await sql`INSERT INTO provisioning_resources (org_unit_id, subsystem, external_id, status) VALUES (${unit.id}, 'matrix', ${room}, 'ok')`
  await setRollout('roster.source', 'kernel', 'test')
  resetRolloutCacheForTest()
})

// one database for every file: leave the flag and the legacy roster as found (kernel rows cannot be deleted and carry fresh ids)
afterAll(resetRoster)

beforeEach(() => {
  joined.length = 0
})

const autoJoin = (id: string) => autoJoinOwnUnitRooms({ id, roles: [Role.Member] }, async () => '@u:matrix.test', 'test')

describe('auto-join with the roster in the kernel model', () => {
  it('a member of the unit is joined to its room', async () => {
    expect(await autoJoin(who.member)).toEqual([room])
    expect(joined).toEqual([room])
  })

  it('a person whose membership ended yesterday is not joined', async () => {
    expect(await autoJoin(who.left)).toEqual([])
    expect(joined).toEqual([])
  })

  it('a person placed after the cutover, with no legacy row, is joined', async () => {
    expect(await listOwnUnitRoomIds(who.newcomer)).toEqual([room])
  })
})
