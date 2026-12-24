// Which rights and which granter role the buttons of the user management pages ask for: a page offers one only where the answer would be yes.
// The invitation flows, the vote flow and the committee controls ask the server with these names too; the other flows name their right where
// they ask. Pure over the facts of `$lib/rights/load`, asked through the same evaluator the routes use. A flag only takes a button away (or
// disables it); every act is still judged by its route and by the kernel.
import { evaluate, VENDOR_ROLES, type Facts, type RightKey, type RoleFact } from '@gremion/rights'
import { granterRoleOf } from './grants'
import type { UnitRef } from './scope'

export const ACT_RIGHTS = {
  officeCreate: 'idt.structure.manage',
  /** title and grace period of an office */
  officeEdit: 'idt.structure.manage',
  /** what an office may do */
  officeBundle: 'idt.role.manage',
  /** a committee's own settings, its deletion and the retry of its services */
  unitEdit: 'idt.structure.manage',
  /** to add and remove the members of a committee, and to give and take its offices */
  rosterEdit: 'idt.membership.manage',
  vote: 'idt.membership.manage',
  inviteSend: 'idt.invite.send',
  /** to invite into a committee, or to end a placement there */
  invitePlace: 'idt.membership.manage',
  /** to invite a person who is placed nowhere */
  inviteUnplaced: 'idt.person.manage',
  grant: 'idt.grant.manage',
} as const satisfies Record<string, RightKey>

export type RoleLevel = RoleFact['scopeLevel']
export type ActingUnit = Pick<UnitRef, 'appUnitId' | 'bodyId'>

/** The committee a granter role is looked for in; null for the whole organisation (and for a committee the facts do not know). */
export function actingUnit(facts: Facts, unitId: string | null): ActingUnit | null {
  if (unitId === null) return null
  const bodyId = facts.unitBody.get(unitId)
  return bodyId === undefined ? null : { appUnitId: unitId, bodyId }
}

/** May the built-in role the person grants under hand out, or take back, a role of this level? As the kernel judges it. */
export function granterMayHandle(facts: Facts, unit: ActingUnit | null, level: RoleLevel): boolean {
  const role = granterRoleOf(facts, unit)
  const reach = VENDOR_ROLES.find((r) => r.key === role)?.grants
  return reach === 'all' || (reach === 'body' && level === 'body')
}

const may = (facts: Facts, right: RightKey, unitId: string | null): boolean => evaluate(facts, right, unitId === null ? 'customer' : { unit: unitId })

/** The vote of one membership: nobody changes their own, and only somebody who could change votes there is told so. */
export function votingControl(facts: Facts, unitId: string, own: boolean): { canManage: boolean; ownVote?: true } {
  if (!may(facts, ACT_RIGHTS.vote, unitId)) return { canManage: false }
  return own ? { canManage: false, ownVote: true } : { canManage: true }
}

/**
 * Taking a role or a right back. `level` is the level of the role itself; a single right has none and is judged by the place it is held in.
 */
export function mayTakeBack(facts: Facts, g: { unitId: string | null; level?: RoleLevel | null }): boolean {
  return may(facts, ACT_RIGHTS.grant, g.unitId) && granterMayHandle(facts, actingUnit(facts, g.unitId), g.level ?? (g.unitId === null ? 'customer' : 'body'))
}

/** To appoint a council admin, or to give any other role of the whole organisation. */
export const mayAppointCouncil = (facts: Facts): boolean => may(facts, ACT_RIGHTS.grant, null) && granterMayHandle(facts, null, 'customer')

/** To give a role of this committee, the committee admin among them. */
export const mayGrantInUnit = (facts: Facts, unitId: string): boolean => may(facts, ACT_RIGHTS.grant, unitId) && granterMayHandle(facts, actingUnit(facts, unitId), 'body')

export const mayInviteInto = (facts: Facts, unitId: string): boolean => may(facts, ACT_RIGHTS.inviteSend, unitId) && may(facts, ACT_RIGHTS.invitePlace, unitId)

export const mayInviteUnplaced = (facts: Facts): boolean => may(facts, ACT_RIGHTS.inviteSend, null) && may(facts, ACT_RIGHTS.inviteUnplaced, null)

/** What of an invitation is in place now, and so has to be ended when it is taken back. */
export interface PlacedNow {
  unitId: string | null
  /** a membership or an office term it made is still running */
  placement: boolean
  /** the roles it gave that are still held */
  grants: { inUnit: boolean; level: RoleLevel }[]
}

/** Every right an invitation can ask for, everywhere, and a granter role that covers every role: nothing is ever taken away from such a person. */
export const mayActOnEveryInvitation = (facts: Facts): boolean =>
  [ACT_RIGHTS.invitePlace, ACT_RIGHTS.inviteUnplaced, ACT_RIGHTS.grant].every((right) => may(facts, right, null)) && granterMayHandle(facts, null, 'customer')

export function mayRevokeInvitation(facts: Facts, p: PlacedNow): boolean {
  if (p.placement && !may(facts, ACT_RIGHTS.invitePlace, p.unitId)) return false
  return p.grants.every((g) => mayTakeBack(facts, { unitId: g.inUnit ? p.unitId : null, level: g.level }))
}

/** What sending an invitation again asks for. */
export interface ResendNeeds {
  unitId: string | null
  /** the chosen roles that are still there; `toWrite`: not held yet, so the send gives it */
  roles: { level: RoleLevel; toWrite: boolean }[]
}

export function mayResendInvitation(facts: Facts, r: ResendNeeds): boolean {
  const placed = r.unitId === null ? may(facts, ACT_RIGHTS.inviteUnplaced, null) : may(facts, ACT_RIGHTS.invitePlace, r.unitId)
  if (!placed) return false
  return r.roles.every((role) => {
    const unitId = role.level === 'body' ? r.unitId : null
    const unit = actingUnit(facts, unitId)
    if (!may(facts, ACT_RIGHTS.grant, unitId) || granterRoleOf(facts, unit) === null) return false
    return !role.toWrite || granterMayHandle(facts, unit, role.level)
  })
}
