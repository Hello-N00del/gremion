// @vitest-environment node
// Which buttons of the user management pages a person gets, for the real combinations of roles: council admin, committee admin of one
// committee, IT administrator, a member with an office, a plain member. The rights are the real bundles, asked through the evaluator the
// routes use; what a granter role may hand out or take back follows the kernel's rule.
import { describe, expect, it, vi } from 'vitest'
import type { Facts, RightKey } from '@gremion/rights'

const h = vi.hoisted(() => ({ facts: null as unknown }))
vi.mock('$lib/rights/load', () => ({ loadFacts: async () => h.facts }))

import { checkRight } from '$lib/rights/check'
import {
  ACT_RIGHTS,
  actingUnit,
  granterMayHandle,
  mayAppointCouncil,
  mayGrantInUnit,
  mayInviteInto,
  mayInviteUnplaced,
  mayResendInvitation,
  mayRevokeInvitation,
  mayTakeBack,
  votingControl,
} from './act-rights'
import { matrixFacts, A, B, type Persona } from './testing/act-facts'

/** What one person gets, asked about committee A and committee B and the whole organisation. */
function flags(f: Facts) {
  const unit = (u: string) => ({
    vote: votingControl(f, u, false).canManage,
    takeBack: mayTakeBack(f, { unitId: u }),
    grantRoles: mayGrantInUnit(f, u),
    invite: mayInviteInto(f, u),
  })
  return {
    A: unit(A),
    B: unit(B),
    appointCouncil: mayAppointCouncil(f),
    takeBackCustomer: mayTakeBack(f, { unitId: null }),
    inviteUnplaced: mayInviteUnplaced(f),
  }
}

const ALL_UNIT = { vote: true, takeBack: true, grantRoles: true, invite: true }
const NO_UNIT = { vote: false, takeBack: false, grantRoles: false, invite: false }

const EXPECTED: Record<Persona, ReturnType<typeof flags>> = {
  councilAdmin: { A: ALL_UNIT, B: ALL_UNIT, appointCouncil: true, takeBackCustomer: true, inviteUnplaced: true },
  committeeAdminA: { A: ALL_UNIT, B: NO_UNIT, appointCouncil: false, takeBackCustomer: false, inviteUnplaced: false },
  itAdmin: { A: ALL_UNIT, B: ALL_UNIT, appointCouncil: false, takeBackCustomer: false, inviteUnplaced: true },
  itAndCouncilAdmin: { A: ALL_UNIT, B: ALL_UNIT, appointCouncil: true, takeBackCustomer: true, inviteUnplaced: true },
  officeInviteOnly: { A: NO_UNIT, B: NO_UNIT, appointCouncil: false, takeBackCustomer: false, inviteUnplaced: false },
  officeRolesOnly: { A: NO_UNIT, B: NO_UNIT, appointCouncil: false, takeBackCustomer: false, inviteUnplaced: false },
  // holds the right, but no role the kernel takes as a granter role
  officeGrantsOnly: { A: NO_UNIT, B: NO_UNIT, appointCouncil: false, takeBackCustomer: false, inviteUnplaced: false },
  officeStructureOnly: { A: NO_UNIT, B: NO_UNIT, appointCouncil: false, takeBackCustomer: false, inviteUnplaced: false },
  officeInviteAndMembers: { A: { ...NO_UNIT, vote: true, invite: true }, B: NO_UNIT, appointCouncil: false, takeBackCustomer: false, inviteUnplaced: false },
  // may send invitations everywhere, and place or create nobody
  inviteEverywhereOnly: { A: NO_UNIT, B: NO_UNIT, appointCouncil: false, takeBackCustomer: false, inviteUnplaced: false },
  plainMember: { A: NO_UNIT, B: NO_UNIT, appointCouncil: false, takeBackCustomer: false, inviteUnplaced: false },
}

describe('the buttons of each kind of person', () => {
  it.each(Object.keys(EXPECTED) as Persona[])('%s', (who) => {
    expect(flags(matrixFacts(who))).toEqual(EXPECTED[who])
  })

  it.each(Object.keys(EXPECTED) as Persona[])('%s: a flag of a right says what the route would answer', async (who) => {
    h.facts = matrixFacts(who)
    const route = (right: RightKey, scope: 'customer' | { unit: string }) => checkRight({}, { id: 'x', roles: [] }, { right, scope, site: 'test', module: 'kernel' })
    for (const u of [A, B]) {
      expect(votingControl(matrixFacts(who), u, false).canManage).toBe(await route(ACT_RIGHTS.vote, { unit: u }))
      expect(mayInviteInto(matrixFacts(who), u)).toBe((await route(ACT_RIGHTS.inviteSend, { unit: u })) && (await route(ACT_RIGHTS.invitePlace, { unit: u })))
    }
    expect(mayInviteUnplaced(matrixFacts(who))).toBe((await route(ACT_RIGHTS.inviteSend, 'customer')) && (await route(ACT_RIGHTS.inviteUnplaced, 'customer')))
  })
})

describe('inviting a person who is placed nowhere', () => {
  it('needs the right over persons beside the invite right', async () => {
    h.facts = matrixFacts('inviteEverywhereOnly')
    // the invite right is there, so only the person right can say no
    expect(await checkRight({}, { id: 'x', roles: [] }, { right: ACT_RIGHTS.inviteSend, scope: 'customer', site: 'test', module: 'kernel' })).toBe(true)
    expect(mayInviteUnplaced(matrixFacts('inviteEverywhereOnly'))).toBe(false)
  })
})

describe('the role a person grants under', () => {
  it('a customer-level role needs a role that may hand out every role; a committee role one that may hand out committee roles', () => {
    const it_ = matrixFacts('itAdmin')
    expect(granterMayHandle(it_, null, 'customer')).toBe(false)
    expect(granterMayHandle(it_, null, 'body')).toBe(true)
    expect(granterMayHandle(it_, actingUnit(it_, A), 'body')).toBe(true)
    expect(granterMayHandle(matrixFacts('councilAdmin'), null, 'customer')).toBe(true)
    expect(granterMayHandle(matrixFacts('officeGrantsOnly'), actingUnit(matrixFacts('officeGrantsOnly'), A), 'body')).toBe(false)
  })

  it('a committee admin counts as granter in their committee only', () => {
    const f = matrixFacts('committeeAdminA')
    expect(granterMayHandle(f, actingUnit(f, A), 'body')).toBe(true)
    expect(granterMayHandle(f, actingUnit(f, B), 'body')).toBe(false)
    expect(granterMayHandle(f, null, 'body')).toBe(false)
  })

  it('a customer-level role is judged by its own level wherever the grant sits', () => {
    expect(mayTakeBack(matrixFacts('itAdmin'), { unitId: A, level: 'customer' })).toBe(false)
    expect(mayTakeBack(matrixFacts('councilAdmin'), { unitId: A, level: 'customer' })).toBe(true)
  })
})

describe('the own vote', () => {
  it('offers no change of the own vote and says why, only to somebody who could change votes there', () => {
    expect(votingControl(matrixFacts('councilAdmin'), A, true)).toEqual({ canManage: false, ownVote: true })
    expect(votingControl(matrixFacts('councilAdmin'), A, false)).toEqual({ canManage: true })
    expect(votingControl(matrixFacts('committeeAdminA'), B, true)).toEqual({ canManage: false })
    expect(votingControl(matrixFacts('plainMember'), A, true)).toEqual({ canManage: false })
  })
})

describe('taking an invitation back', () => {
  const placed = { unitId: A, placement: true, grants: [] }
  const councilRole = { unitId: null, placement: false, grants: [{ inUnit: false, level: 'customer' as const }] }

  it('an invitation that placed nothing needs no right beyond the one that lists it', () => {
    for (const who of Object.keys(EXPECTED) as Persona[]) expect(mayRevokeInvitation(matrixFacts(who), { unitId: A, placement: false, grants: [] }), who).toBe(true)
  })

  it('ending a placement needs the membership right of the committee', () => {
    expect(mayRevokeInvitation(matrixFacts('councilAdmin'), placed)).toBe(true)
    expect(mayRevokeInvitation(matrixFacts('committeeAdminA'), placed)).toBe(true)
    expect(mayRevokeInvitation(matrixFacts('officeInviteOnly'), placed)).toBe(false)
  })

  it('ending a role it gave needs the right and a granter role that covers it', () => {
    expect(mayRevokeInvitation(matrixFacts('councilAdmin'), councilRole)).toBe(true)
    expect(mayRevokeInvitation(matrixFacts('itAdmin'), councilRole)).toBe(false)
    const committeeRole = { unitId: A, placement: true, grants: [{ inUnit: true, level: 'body' as const }] }
    expect(mayRevokeInvitation(matrixFacts('itAdmin'), committeeRole)).toBe(true)
    expect(mayRevokeInvitation(matrixFacts('officeGrantsOnly'), committeeRole)).toBe(false)
  })
})

describe('sending an invitation again', () => {
  it('needs the membership right of its committee, and without a committee the person right', () => {
    expect(mayResendInvitation(matrixFacts('committeeAdminA'), { unitId: A, roles: [] })).toBe(true)
    expect(mayResendInvitation(matrixFacts('officeInviteOnly'), { unitId: A, roles: [] })).toBe(false)
    expect(mayResendInvitation(matrixFacts('councilAdmin'), { unitId: null, roles: [] })).toBe(true)
    expect(mayResendInvitation(matrixFacts('committeeAdminA'), { unitId: null, roles: [] })).toBe(false)
  })

  it('a role still to be given needs a covering granter role; one that is in place only the right and some granter role', () => {
    const still = { unitId: null, roles: [{ level: 'customer' as const, toWrite: true }] }
    const there = { unitId: null, roles: [{ level: 'customer' as const, toWrite: false }] }
    expect(mayResendInvitation(matrixFacts('councilAdmin'), still)).toBe(true)
    expect(mayResendInvitation(matrixFacts('itAdmin'), still)).toBe(false)
    expect(mayResendInvitation(matrixFacts('itAdmin'), there)).toBe(true)
    expect(mayResendInvitation(matrixFacts('officeGrantsOnly'), { unitId: A, roles: [{ level: 'body', toWrite: false }] })).toBe(false)
  })
})
