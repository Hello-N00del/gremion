// The rights facts of the kinds of people the user management pages are tested with: the real vendor bundles, two committees, and offices
// whose own bundle holds one right each. Test code only.
import { vendorRoleFacts, type Facts, type GrantFact, type RightKey } from '@gremion/rights'

export const A = '0195a000-0000-7000-8000-00000000000a'
export const B = '0195a000-0000-7000-8000-00000000000b'
const BODY_A = '0195a000-0000-7000-8000-0000000000aa'
const BODY_B = '0195a000-0000-7000-8000-0000000000bb'
const ADMINISTRATION = '0195a000-0000-7000-8000-0000000000ad'

export type Persona =
  | 'councilAdmin'
  | 'committeeAdminA'
  | 'itAdmin'
  | 'itAndCouncilAdmin'
  | 'officeInviteOnly'
  | 'officeRolesOnly'
  | 'officeGrantsOnly'
  | 'officeStructureOnly'
  | 'officeInviteAndMembers'
  | 'inviteEverywhereOnly'
  | 'plainMember'

const grant = (roleKey: string, bodyId: string, resourceId: string | null): GrantFact => ({
  kind: 'role',
  roleKey,
  bodyId,
  resourceId,
  validFrom: new Date(0),
  validUntil: null,
  state: 'active',
})

const OFFICE_BUNDLES: Record<string, RightKey[]> = {
  ofc_invite: ['idt.invite.send'],
  ofc_roles: ['idt.role.manage'],
  ofc_grants: ['idt.grant.manage'],
  ofc_structure: ['idt.structure.manage'],
  ofc_places: ['idt.invite.send', 'idt.membership.manage'],
}

/** A member of committee A, with the office of the given key there. */
const officeHolder = (office: string): GrantFact[] => [grant('member', BODY_A, A), grant(office, BODY_A, A)]

const GRANTS: Record<Persona, GrantFact[]> = {
  councilAdmin: [grant('council_admin', ADMINISTRATION, null)],
  committeeAdminA: [grant('body_admin', BODY_A, A)],
  itAdmin: [grant('it_admin', ADMINISTRATION, null)],
  itAndCouncilAdmin: [grant('it_admin', ADMINISTRATION, null), grant('council_admin', ADMINISTRATION, null)],
  officeInviteOnly: officeHolder('ofc_invite'),
  officeRolesOnly: officeHolder('ofc_roles'),
  officeGrantsOnly: officeHolder('ofc_grants'),
  officeStructureOnly: officeHolder('ofc_structure'),
  officeInviteAndMembers: officeHolder('ofc_places'),
  // a role of the whole organisation that holds the invite right and not the right over persons
  inviteEverywhereOnly: [grant('cr_invites', ADMINISTRATION, null)],
  plainMember: [grant('member', BODY_A, A)],
}

export function matrixFacts(who: Persona): Facts {
  const roles = vendorRoleFacts()
  for (const [key, capabilityKeys] of Object.entries(OFFICE_BUNDLES)) roles.set(key, { capabilityKeys, scopeLevel: 'body', state: 'active' })
  roles.set('cr_invites', { capabilityKeys: ['idt.invite.send'], scopeLevel: 'customer', state: 'active' })
  return {
    grants: GRANTS[who],
    unitBody: new Map([
      [A, BODY_A],
      [B, BODY_B],
    ]),
    verwaltungBodyId: ADMINISTRATION,
    roles,
    now: new Date(),
    disabledModules: new Set(),
    votingUnits: new Set(),
    officeUnits: new Set(),
    accountActive: true,
  }
}
