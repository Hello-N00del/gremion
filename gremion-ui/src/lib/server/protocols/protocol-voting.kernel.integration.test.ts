// Who may approve minutes: a voting member of the body (user management, U11). In kernel mode the answer comes from
// the roster port (isVotingMember: idt.membership.voting, live by idt.is_live), not from the frozen legacy table;
// in app mode it is today's answer.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import {
  endKernelMembership, prepareKernel, seedKernelMembership, seedKernelPerson, seedKernelUnit, setRosterMode,
} from '../governance/testing/kernel-mode'
import { isVotingMemberOfBody } from './protocol-db'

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

describe('isVotingMemberOfBody in kernel mode', () => {
  it('a voting member passes; a live non-voting helper, a person ended now, a person whose term ended and an outsider are refused', async () => {
    const u = await seedKernelUnit(customerId)
    const [voter, helper, ended, lapsed, outsider] = await Promise.all([1, 2, 3, 4, 5].map(() => seedKernelPerson(customerId)))
    await seedKernelMembership(customerId, u, voter!, { kind: 'elected_member' })
    await seedKernelMembership(customerId, u, helper!, { kind: 'non_voting_helper' })
    await endKernelMembership(customerId, await seedKernelMembership(customerId, u, ended!, { kind: 'elected_member' }))
    await seedKernelMembership(customerId, u, lapsed!, { kind: 'elected_member', validFrom: 'current_date - 30', validUntil: 'current_date - 1' })
    await setRosterMode('kernel')
    expect(await isVotingMemberOfBody(u.anchor.id, voter!.subject)).toBe(true)
    expect(await isVotingMemberOfBody(u.anchor.id, helper!.subject)).toBe(false)
    expect(await isVotingMemberOfBody(u.anchor.id, ended!.subject)).toBe(false)
    expect(await isVotingMemberOfBody(u.anchor.id, lapsed!.subject)).toBe(false)
    expect(await isVotingMemberOfBody(u.anchor.id, outsider!.subject)).toBe(false)
  })

  it('the legacy table is not consulted in kernel mode (a legacy-only voter is refused)', async () => {
    const u = await seedKernelUnit(customerId)
    await getDb()`INSERT INTO org_unit_members (org_unit_id, user_keycloak_id, membership_type, voting) VALUES (${u.anchor.id}, 'legacy-only-voter', 'elected', true)`
    await setRosterMode('kernel')
    expect(await isVotingMemberOfBody(u.anchor.id, 'legacy-only-voter')).toBe(false)
  })

  it('app mode answers as today', async () => {
    const u = await seedKernelUnit(customerId)
    await getDb()`INSERT INTO org_unit_members (org_unit_id, user_keycloak_id, membership_type, voting)
                  VALUES (${u.anchor.id}, 'voter', 'elected', true), (${u.anchor.id}, 'advisor', 'unelected', false)`
    expect(await isVotingMemberOfBody(u.anchor.id, 'voter')).toBe(true)
    expect(await isVotingMemberOfBody(u.anchor.id, 'advisor')).toBe(false)
    expect(await isVotingMemberOfBody(u.anchor.id, 'outsider')).toBe(false)
  })
})
