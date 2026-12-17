// Quorum in kernel mode (user management, U11; Review Focus 1: removal is immediate and complete).
//
// Eligible = the voting members the roster port names (idt.membership.voting, live by idt.is_live), never a grant and
// never a helper; present = those of them whose attendance is 'present'. The same fixture in app mode gives the same
// numbers. Inside a transaction the roster is read ON that transaction: the test counts the port's own connections.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const probe = vi.hoisted(() => ({ reads: 0 }))
vi.mock('$lib/server/roster/kernel-read', async (importOriginal) => {
  const real = await importOriginal<typeof import('$lib/server/roster/kernel-read')>()
  return { ...real, kernelRead: (...args: Parameters<typeof real.kernelRead>) => { probe.reads++; return real.kernelRead(...args) } }
})

import { getDb } from '../db'
import { createProtocol } from '../protocols/protocol-db'
import { addOrgUnitMember } from './org-units-db'
import { getQuorumContext } from './quorum'
import {
  endKernelMembership, prepareKernel, seedKernelMembership, seedKernelPerson, seedKernelUnit, setKernelVoting, setRosterMode,
  type KernelPerson, type KernelUnit,
} from './testing/kernel-mode'

let customerId: string

beforeAll(async () => {
  await setRosterMode('app')
  customerId = await prepareKernel()
}, 120_000)
afterEach(async () => { await setRosterMode('app') })
afterAll(async () => {
  await setRosterMode('app')
  const sql = getDb()
  await sql`DELETE FROM protocol_attendance`
  await sql`DELETE FROM protocols`
  await sql`TRUNCATE org_units RESTART IDENTITY CASCADE`
})
beforeEach(async () => { await setRosterMode('app') })

async function attend(protocolId: string, people: KernelPerson[]) {
  for (const p of people) await getDb()`INSERT INTO protocol_attendance (protocol_id, user_keycloak_id, status) VALUES (${protocolId}, ${p.subject}, 'present')`
}

/** voters A and B, a helper, a voter ended now, a voter whose term ended yesterday; all of them present. */
async function world(): Promise<{ u: KernelUnit; protocolId: string; A: KernelPerson; B: KernelPerson; mB: string; present: KernelPerson[] }> {
  const u = await seedKernelUnit(customerId)
  const [A, B, H, C, D] = await Promise.all([1, 2, 3, 4, 5].map(() => seedKernelPerson(customerId)))
  await seedKernelMembership(customerId, u, A!, { kind: 'elected_member' })
  const mB = await seedKernelMembership(customerId, u, B!, { kind: 'elected_member' })
  await seedKernelMembership(customerId, u, H!, { kind: 'non_voting_helper' })
  const mC = await seedKernelMembership(customerId, u, C!, { kind: 'elected_member' })
  await endKernelMembership(customerId, mC)
  await seedKernelMembership(customerId, u, D!, { kind: 'elected_member', validFrom: 'current_date - 30', validUntil: 'current_date - 1' })
  const protocol = await createProtocol({ committeeId: u.anchor.id, meetingDate: '2026-06-21', title: 'Sitzung', createdBy: A!.subject })
  const present = [A!, H!, C!, D!]
  await attend(protocol.id, present)
  return { u, protocolId: protocol.id, A: A!, B: B!, mB, present }
}

describe('getQuorumContext in kernel mode', () => {
  it('counts the live voting members only: a helper, an expired member and a member ended now do not count', async () => {
    const w = await world()
    await setRosterMode('kernel')
    const ctx = await getQuorumContext(w.protocolId)
    expect(ctx).toEqual({ eligibleVotingCount: 2, presentVotingCount: 1, quorate: false })
  })

  it('a present non-voting person never counts, however many of them are there', async () => {
    const w = await world()
    const extra = await Promise.all([1, 2, 3].map(() => seedKernelPerson(customerId)))
    for (const p of extra) await seedKernelMembership(customerId, w.u, p, { kind: 'non_voting_helper' })
    await attend(w.protocolId, extra)
    await setRosterMode('kernel')
    expect(await getQuorumContext(w.protocolId)).toEqual({ eligibleVotingCount: 2, presentVotingCount: 1, quorate: false })
  })

  it('the voting flag turned off lowers the count on the very next call', async () => {
    const w = await world()
    await setRosterMode('kernel')
    expect((await getQuorumContext(w.protocolId)).eligibleVotingCount).toBe(2)
    await setKernelVoting(customerId, w.mB, false)
    expect(await getQuorumContext(w.protocolId)).toEqual({ eligibleVotingCount: 1, presentVotingCount: 1, quorate: true })
  })

  it('the same fixture in app mode gives the same numbers', async () => {
    const w = await world()
    // the legacy roster of the same people: a row for each member who is live in the kernel model (ended rows are gone there)
    await addOrgUnitMember({ orgUnitId: w.u.anchor.id, userKeycloakId: w.A.subject, membershipType: 'elected', termStart: null, termEnd: null, voting: true })
    await addOrgUnitMember({ orgUnitId: w.u.anchor.id, userKeycloakId: w.B.subject, membershipType: 'elected', termStart: null, termEnd: null, voting: true })
    await addOrgUnitMember({ orgUnitId: w.u.anchor.id, userKeycloakId: w.present[1]!.subject, membershipType: 'unelected', termStart: null, termEnd: null, voting: false })
    const app = await getQuorumContext(w.protocolId)
    await setRosterMode('kernel')
    expect(await getQuorumContext(w.protocolId)).toEqual(app)
  })

  it('inside a transaction the roster is read on that transaction, not on a second connection', async () => {
    const w = await world()
    await setRosterMode('kernel')
    probe.reads = 0
    const inTx = await getDb().begin(async (tx) => getQuorumContext(w.protocolId, tx))
    expect(inTx).toEqual({ eligibleVotingCount: 2, presentVotingCount: 1, quorate: false })
    expect(probe.reads, 'kernelRead opens its own connection').toBe(0)
    probe.reads = 0
    await getQuorumContext(w.protocolId)
    expect(probe.reads).toBeGreaterThan(0)
  })

  it('a protocol whose unit the kernel model does not know is not quorate (nobody is eligible)', async () => {
    const anchorOnly = await getDb()<{ id: string }[]>`INSERT INTO org_units (name, kind, visibility) VALUES ('U11 orphan', 'committee', 'all_members') RETURNING id`
    const protocol = await createProtocol({ committeeId: anchorOnly[0]!.id, meetingDate: '2026-06-21', title: 'Sitzung', createdBy: 'x' })
    await setRosterMode('kernel')
    expect(await getQuorumContext(protocol.id)).toEqual({ eligibleVotingCount: 0, presentVotingCount: 0, quorate: false })
  })
})
