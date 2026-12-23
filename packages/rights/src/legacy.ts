// A frozen copy of the pre-rights authorisation ladder: the realm roles, their hierarchy and the group
// checks, as the code decided before can() existed. It exists only so the equivalence test can compare the old
// answer with the new one for every check site; it must not be used to decide anything in a product path.

import type { BundleKey } from './bundles.ts'

export const OLD_ROLES = ['guest', 'member', 'finance', 'council-admin', 'vorstand', 'it-admin', 'auditor'] as const
export type OldRole = (typeof OLD_ROLES)[number]

// it-admin > council-admin > finance > member > guest; auditor stands alone; vorstand is member-level
const HIERARCHY: Readonly<Record<OldRole, readonly OldRole[]>> = {
  'it-admin': ['it-admin', 'council-admin', 'finance', 'member', 'guest'],
  'council-admin': ['council-admin', 'finance', 'member', 'guest'],
  finance: ['finance', 'member', 'guest'],
  member: ['member', 'guest'],
  guest: ['guest'],
  auditor: ['auditor', 'guest'],
  vorstand: ['vorstand', 'member', 'guest'],
}

/**
 * One old gate.
 * - role: hasRole(roles, r), hierarchy-expanded.
 * - literal: roles.includes(r) for any of the listed roles, NO hierarchy (a literal role string comparison).
 * - group: the person is in at least one of the listed flat groups (an empty list never matches).
 * - any / all / not: the boolean combinations the code spells out.
 * - guestOnly: roles.length === 1 && roles[0] === 'guest'.
 */
export type LegacyGate =
  | { readonly kind: 'role'; readonly role: OldRole }
  | { readonly kind: 'literal'; readonly roles: readonly OldRole[] }
  | { readonly kind: 'group'; readonly groups: readonly string[] }
  | { readonly kind: 'any'; readonly of: readonly LegacyGate[] }
  | { readonly kind: 'all'; readonly of: readonly LegacyGate[] }
  | { readonly kind: 'not'; readonly gate: LegacyGate }
  | { readonly kind: 'guestOnly' }

export const role = (r: OldRole): LegacyGate => ({ kind: 'role', role: r })
export const literal = (...roles: OldRole[]): LegacyGate => ({ kind: 'literal', roles })
export const group = (...groups: string[]): LegacyGate => ({ kind: 'group', groups })
export const any = (...of: LegacyGate[]): LegacyGate => ({ kind: 'any', of })
export const all = (...of: LegacyGate[]): LegacyGate => ({ kind: 'all', of })
export const not = (gate: LegacyGate): LegacyGate => ({ kind: 'not', gate })
export const guestOnly: LegacyGate = { kind: 'guestOnly' }

/** hasRole(): does one of the roles confer `required`? */
export function oldHasRole(roles: readonly OldRole[], required: OldRole): boolean {
  return roles.some((r) => HIERARCHY[r]?.includes(required) ?? false)
}

/**
 * The old decision for a signed-in caller. An empty role list is the Guest default the session builder applies.
 */
export function legacyDecision(roles: readonly OldRole[], groups: readonly string[], gate: LegacyGate): boolean {
  const effective: readonly OldRole[] = roles.length === 0 ? ['guest'] : roles
  switch (gate.kind) {
    case 'role': return oldHasRole(effective, gate.role)
    case 'literal': return gate.roles.some((r) => effective.includes(r))
    case 'group': return gate.groups.some((g) => groups.includes(g))
    case 'any': return gate.of.some((g) => legacyDecision(effective, groups, g))
    case 'all': return gate.of.every((g) => legacyDecision(effective, groups, g))
    case 'not': return !legacyDecision(effective, groups, gate.gate)
    case 'guestOnly': return effective.length === 1 && effective[0] === 'guest'
  }
}

/** Every flat group a gate mentions (the group subsets the equivalence test enumerates). */
export function gateGroups(gate: LegacyGate): string[] {
  switch (gate.kind) {
    case 'group': return [...gate.groups]
    case 'any':
    case 'all': return [...new Set(gate.of.flatMap(gateGroups))]
    case 'not': return gateGroups(gate.gate)
    default: return []
  }
}

/** A short human reading of a gate, for the golden file and the check map listing. */
export function describeGate(gate: LegacyGate): string {
  switch (gate.kind) {
    case 'role': return gate.role === 'guest' ? 'any signed-in caller' : `hasRole ${gate.role}`
    case 'literal': return `literal ${gate.roles.join('|')}`
    case 'group': return gate.groups.length === 0 ? 'group (none configured)' : `group ${gate.groups.join('|')}`
    case 'any': return gate.of.map(describeGate).join(' OR ')
    case 'all': return gate.of.map((g) => (g.kind === 'any' ? `(${describeGate(g)})` : describeGate(g))).join(' AND ')
    case 'not': return `NOT (${describeGate(gate.gate)})`
    case 'guestOnly': return 'guest only (no other role)'
  }
}

/**
 * The bundles an old realm role maps to (the cutover projects each realm role onto customer-scoped grants in the
 * administration body; `member` is the placed-member bundle). `council-admin` keeps member rights as a placed member
 * and gains the management bundle only; every operating right it had through the ladder becomes office/role-held.
 */
export const OLD_ROLE_BUNDLES: Readonly<Record<OldRole, readonly BundleKey[]>> = {
  guest: [],
  member: ['member'],
  finance: ['finance'],
  'council-admin': ['council_admin', 'member'],
  vorstand: ['vorstand'],
  'it-admin': ['it_admin'],
  auditor: ['auditor'],
}
