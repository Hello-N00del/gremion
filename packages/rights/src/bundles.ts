// The built-in role bundles (origin vendor_default). One list per role; the kernel roles keep their keys,
// `vorstand` is new. No bundle holds a statute-bound right: voting, quorum, office and portfolio are
// facts of the roster, answered by the evaluator from the roster, never from a role or grant.

import { FLOOR_RIGHTS, RIGHTS, rightDef, type RightKey } from './catalogue.ts'

export const CATALOGUE_VERSION = '1.2.0'

export type BundleKey =
  | 'floor' | 'helper' | 'member' | 'initiative_member' | 'initiative_lead' | 'chair' | 'protocol_taker' | 'marketing'
  | 'body_admin' | 'council_admin' | 'it_admin' | 'finance' | 'auditor' | 'vorstand'

export type VendorRoleKey = Exclude<BundleKey, 'floor'>

const floor: RightKey[] = [...FLOOR_RIGHTS]

const helper: RightKey[] = [
  ...floor,
  'gov.nonpublic.read', 'gov.agenda_item.propose', 'gov.motion.propose', 'brd.card.own', 'brd.card.be_assigned', 'brd.board.use',
]

// the level-a rights whose old gate was the member level
const memberOnly: RightKey[] = [
  'idt.members.view', 'idt.protocol.challenge', 'idt.profile.edit', 'cal.event.create', 'cal.automation.minutes', 'gov.votes.view',
  'gov.poll.use', 'elections.view', 'content.view', 'files.use', 'messages.use', 'handover.use', 'vault.use',
]
const member: RightKey[] = [...helper, ...memberOnly]

const retained: RightKey[] = ['idt.retained.read', 'files.retained.read']

/**
 * The finance rights. No vendor bundle holds them yet. The finance gates of the old model decide by flat groups: the
 * capability helpers ask a group list that the finance manifest contributes, and the finance leaf's configuration gate
 * (fin.config.manage) names the flat groups admin and it-admin. A flat group confers no bundle in the new model, so the alignment
 * of the it-admin group at that one gate is a decision at G1 (see the equivalence test); the operator's rule for the switch-over
 * is that vorstand, finance, auditor and it-admin keep exactly the rights of the old model. The finance rights are carried by
 * offices and per-person grants until the finance flip (F3) completes them from the finance manifest, or a vendor bundle for
 * them is approved by name at G1.
 */
export const FINANCE_RIGHTS: readonly RightKey[] = Object.freeze(RIGHTS.filter((r) => r.key.startsWith('fin.')).map((r) => r.key))

// a customer-scoped role holds no unit-level right: it would answer it in every committee, including ones the person
// is not in. The unit-level member rights come from the person's own membership grant.
const levelA = (keys: readonly RightKey[]): RightKey[] => keys.filter((k) => rightDef(k)?.level === 'a')

const councilAdmin: RightKey[] = [
  'idt.members.view', 'idt.membership.manage', 'idt.structure.manage', 'idt.person.manage', 'idt.invite.send', 'idt.role.manage',
  'idt.grant.manage', 'idt.grant.read', 'idt.body.read', 'idt.audit.read', 'idt.portal.manage', 'idt.module.switch', 'idt.groups.manage',
  'cal.event.manage', 'cal.settings.manage', 'brd.board.administer', 'messages.rooms.manage',
]

const bodyAdmin: RightKey[] = [
  'idt.members.view', 'idt.membership.manage', 'idt.structure.manage', 'idt.invite.send', 'idt.role.manage',
  'idt.grant.manage', 'idt.grant.read', 'idt.body.read', 'idt.audit.read', 'brd.board.administer',
]

// the it-admin reach of the old model: every right that is not a roster fact, except the finance rights (see FINANCE_RIGHTS:
// held by no bundle until the G1 decision) and the Instagram publish right, whose old gate lists no group until it is activated
const WITHHELD_FROM_IT_ADMIN: ReadonlySet<RightKey> = new Set<RightKey>([...FINANCE_RIGHTS, 'content.publish.instagram'])
const itAdmin: RightKey[] = RIGHTS.filter((r) => !r.statuteBound && !WITHHELD_FROM_IT_ADMIN.has(r.key)).map((r) => r.key)

export const BUNDLES: Readonly<Record<BundleKey, readonly RightKey[]>> = Object.freeze({
  floor,
  helper,
  member,
  initiative_member: ['brd.card.be_assigned'],
  initiative_lead: ['brd.card.own', 'brd.card.be_assigned'],
  chair: ['gov.meeting.chair', 'gov.nonpublic.read'],
  protocol_taker: ['gov.protocol.take', 'gov.nonpublic.read', 'idt.protocol.write', 'idt.protocol.publish'],
  marketing: ['newsletter.manage', 'newsletter.send'],
  body_admin: bodyAdmin,
  council_admin: councilAdmin,
  it_admin: itAdmin,
  finance: [...levelA(member), ...retained],
  auditor: [...floor, 'idt.grant.read', ...retained],
  vorstand: [...levelA(member), ...retained],
})

export interface RoleDef {
  key: VendorRoleKey
  labelDe: string
  labelEn: string
  scopeLevel: 'body' | 'customer'
  privileged: boolean
  capabilities: readonly RightKey[]
  /** Which roles a holder of this role may grant: 'body' = the body-level roles, 'all' = every role, 'none' = none. */
  grants: 'body' | 'all' | 'none'
}

const role = (
  key: VendorRoleKey, labelDe: string, labelEn: string,
  o: { scopeLevel?: 'body' | 'customer'; privileged?: boolean; grants?: 'body' | 'all' | 'none' } = {},
): RoleDef => ({
  key, labelDe, labelEn, scopeLevel: o.scopeLevel ?? 'body', privileged: o.privileged ?? false, capabilities: BUNDLES[key], grants: o.grants ?? 'none',
})

/** The vendor roles: the 12 kernel roles plus `vorstand`. The implicit `floor` is not a role row. */
export const VENDOR_ROLES: readonly RoleDef[] = Object.freeze([
  role('member', 'Mitglied', 'Member'),
  role('helper', 'Helfer:in', 'Helper'),
  role('chair', 'Vorsitz', 'Chair'),
  role('protocol_taker', 'Protokollant:in', 'Protocol taker'),
  role('body_admin', 'Gremienadmin', 'Body admin', { privileged: true, grants: 'body' }),
  role('council_admin', 'Rats-Admin', 'Council admin', { privileged: true, scopeLevel: 'customer', grants: 'all' }),
  role('it_admin', 'IT-Admin', 'IT admin', { privileged: true, scopeLevel: 'customer', grants: 'body' }),
  role('marketing', 'Oeffentlichkeitsarbeit', 'Marketing'),
  role('finance', 'Finanzen', 'Finance', { privileged: true, scopeLevel: 'customer' }),
  role('initiative_lead', 'Initiativenleitung', 'Initiative lead'),
  role('initiative_member', 'Initiativenmitglied', 'Initiative member'),
  role('auditor', 'Revision', 'Auditor', { privileged: true, scopeLevel: 'customer' }),
  role('vorstand', 'Vorstand', 'Executive board', { privileged: true, scopeLevel: 'customer' }),
])

export type MembershipType = 'elected_member' | 'employee' | 'initiative_member' | 'non_voting_helper'
export type UnitKind = 'council' | 'committee' | 'group'

/** A customer-defined role key (`cr_<12 hex>`), the only kind of key besides the three built-ins a group may name. */
export type CustomRoleKey = `cr_${string}`
export type UnitMemberRoleKey = 'member' | 'helper' | 'initiative_member' | CustomRoleKey

const UNIT_MEMBER_BUILTINS: ReadonlySet<string> = new Set(['member', 'helper', 'initiative_member'])
const CUSTOM_ROLE_KEY = /^cr_[0-9a-f]{12}$/

/** Is `key` something a group may set as what its ordinary members may do (shape only; ownership is the database's check)? */
export function isUnitMemberRoleKey(key: string): key is UnitMemberRoleKey {
  return UNIT_MEMBER_BUILTINS.has(key) || CUSTOM_ROLE_KEY.test(key)
}

/**
 * The bundle a live membership confers (the `membership_default` grant).
 *
 * Everybody gets the bundle of their membership type: `non_voting_helper` the helper bundle, every other type the member
 * bundle, in every unit kind. The legacy default row (unelected, voting) is `initiative_member` and keeps member rights.
 *
 * One setting changes that, and it belongs to the group, never to the person (Amendment A14): in a `group` unit the
 * participation kind `initiative_member` may be given another bundle by the unit's role key (`member`, `helper`,
 * `initiative_member`, or a customer-defined role (`cr_` plus 12 hex digits) owned by that group; null or absent = member).
 * The key is validated wherever it is given and never selects an admin, office or any other bundle: a key of any other shape
 * (an office bundle key included) throws `unit_member_role_invalid`, the code the database trigger raises for the same input;
 * the trigger also checks that a customer-defined role is active, body-scoped, owned by that group and not privileged, which
 * the shape alone cannot. Voting, quorum, office and portfolio stay roster facts and never come from this setting.
 */
export function bundleForMembership(type: MembershipType, unitKind: UnitKind, unitRoleKey?: string | null): 'member' | 'helper' | UnitMemberRoleKey {
  if (unitRoleKey !== null && unitRoleKey !== undefined && !isUnitMemberRoleKey(unitRoleKey)) throw new Error('unit_member_role_invalid')
  if (type === 'non_voting_helper') return 'helper'
  if (type === 'initiative_member' && unitKind === 'group' && unitRoleKey !== null && unitRoleKey !== undefined) return unitRoleKey
  return 'member'
}
