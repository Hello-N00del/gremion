// The elections reads once the roster lives in the kernel model (user management, U12b):
//  * the voter roll is the committee's member list, the same one in both modes;
//  * the elections a person sees are those of the committees the roster port calls theirs.
// The roll is read through the create request itself, with the voting service and the account directory stood in.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'
import { getDb } from '../db'
import { createOrgUnit, addOrgUnitMember } from '../governance/org-units-db'
import { resetRolloutCacheForTest, setRollout } from '../rollout'
import { applyKernelChain } from '../roster/testing/apply-kernel-chain'
import { inKernel, seedBody, seedKernelBase, seedMembership, seedPerson, seedUnit } from '../roster/testing/idt-fixture'
import { requireTenant } from '../tenant/context'
import { ElectionDb } from './election-db'
import { POST } from '../../../routes/api/elections/+server'

const helios = vi.hoisted(() => ({ rolls: [] as string[][], uuids: [] as string[], next: 0 }))
vi.mock('./helios-client', async (original) => ({
  ...(await original<typeof import('./helios-client')>()),
  HeliosClient: {
    createElection: async () => {
      const uuid = `u12b-roll-${++helios.next}`
      helios.uuids.push(uuid)
      return { uuid, name: 'Wahl' }
    },
    setQuestions: async () => {},
    bulkUploadVoters: async (_uuid: string, voters: { email: string }[]) => void helios.rolls.push(voters.map((v) => v.email).sort()),
    freeze: async () => {},
  },
}))
vi.mock('$lib/server/keycloak-admin', async (original) => ({
  ...(await original<typeof import('$lib/server/keycloak-admin')>()),
  getKeycloakAdminClient: () => ({ getUser: async (id: string) => ({ email: `${id}@example.org`, firstName: 'Test', lastName: 'Person' }) }),
}))

const admin = randomUUID()
const who = { first: '', second: '', left: '' }
let unitId = ''
const roll = { app: [] as string[], kernel: [] as string[] }
const email = (id: string) => `${id}@example.org`

async function resetRoster(): Promise<void> {
  const sql = getDb()
  await sql`DELETE FROM rollout_flag WHERE key = 'roster.source'`
  resetRolloutCacheForTest()
  if (helios.uuids.length > 0) await sql`DELETE FROM committee_elections WHERE helios_uuid = ANY(${helios.uuids}::text[])`
  await sql`DELETE FROM rights_shadow_log WHERE user_id = ${admin}`
  await sql`TRUNCATE org_units RESTART IDENTITY CASCADE`
}

/** Create an election for the committee as a council admin and return the roll that was uploaded. */
async function createElection(): Promise<string[]> {
  const request = new Request('http://x/api/elections', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ committeeId: unitId, title: 't', shortName: 's', description: '', questions: [], removedVoterEmails: [] }),
  })
  const locals = { auth: async () => ({ user: { id: admin, roles: [Role.CouncilAdmin], groups: [] } }), tenant: requireTenant() }
  const res = await POST({ request, locals, fetch } as unknown as Parameters<typeof POST>[0])
  expect(res.status).toBe(201)
  return helios.rolls.at(-1)!
}

const place = (userKeycloakId: string, voting: boolean) =>
  addOrgUnitMember({ orgUnitId: unitId, userKeycloakId, membershipType: voting ? 'elected' : 'unelected', voting, termStart: null, termEnd: null })

beforeAll(async () => {
  await resetRoster()
  const sql = getDb()
  const customerId = requireTenant().id
  await applyKernelChain(sql)
  await seedKernelBase(sql, customerId)
  unitId = (
    await createOrgUnit({
      name: 'Wahlgremium', description: null, parentId: null, kind: 'committee',
      visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: false,
    })
  ).id
  await inKernel(sql, customerId, async (tx) => {
    const bodyId = await seedBody(tx, customerId)
    const k = await seedUnit(tx, customerId, bodyId, { appUnitId: unitId })
    for (const name of ['first', 'second', 'left'] as const) {
      const person = await seedPerson(tx, customerId)
      who[name] = person.subject!
      const extra =
        name === 'second' ? { kind: 'non_voting_helper' } : name === 'left' ? { validUntil: 'current_date - 1', endedAt: "now() - interval '1 day'" } : {}
      await seedMembership(tx, customerId, { bodyId, unitId: k.unitId, personId: person.personId, ...extra })
    }
  })
  // the parity fixture: the same two live members in the legacy table
  await place(who.first, true)
  await place(who.second, false)
  roll.app = await createElection()
  // the legacy table as the cutover froze it: a membership that ended since is still a row there
  await place(who.left, true)
  await setRollout('roster.source', 'kernel', 'test')
  resetRolloutCacheForTest()
  roll.kernel = await createElection()
})

// one database for every file: leave the flag, the legacy roster and the election rows as found
afterAll(resetRoster)

describe('the voter roll', () => {
  it('is the member list of the committee (app mode)', () => {
    expect(roll.app).toEqual([email(who.first), email(who.second)].sort())
  })

  it('is the same list in kernel mode, without the membership that ended', () => {
    expect(roll.kernel).toEqual(roll.app)
  })
})

describe('the elections a person sees, with the roster in the kernel model', () => {
  const visible = async (id: string) => (await ElectionDb.findVisibleToUser(id)).map((e) => e.helios_uuid)

  it('are those of their committees, newest first', async () => {
    const newestFirst = [...helios.uuids].reverse()
    expect(await visible(who.first)).toEqual(newestFirst)
    expect(await visible(who.second)).toEqual(newestFirst)
  })

  it('are none once the membership ended, whatever the legacy table still says', async () => {
    expect(await visible(who.left)).toEqual([])
  })
})
