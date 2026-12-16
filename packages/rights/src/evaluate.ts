// The pure rights evaluator: given the facts about one person (live grants, roles, roster facts), is a right
// held in a scope? No I/O, no clock of its own (`facts.now`), so the kernel API, the app and the tests answer
// from the same rule. Parity with the kernel decision point (services/kernel-api authz) is held by a fixture test: the fixtures of
// test/fixtures are verified against evaluate() here, and replayed in full (every check, no skips) through the decision point's scope form
// (decideScoped) on the same rows by services/kernel-api test/authz/pdp-parity.int.test.ts, which requires the same answer from both.

import { VENDOR_ROLES } from './bundles.ts'
import { FLOOR_RIGHTS, rightDef, type RightKey } from './catalogue.ts'

/** `{ unit }` = a committee id (org_units.id), `'customer'` = the whole customer. */
export type Scope = { readonly unit: string } | 'customer'

interface GrantBase {
  /** The body the grant is made in. */
  bodyId: string
  /** The committee (idt.org_unit) the grant is restricted to; null = the whole body. */
  resourceId: string | null
  validFrom: Date
  validUntil: Date | null
  /** idt.authz_grant.state: only 'active' and 'scheduled' (inside the window) are live, as in the kernel PDP. */
  state: string
}

export type GrantFact =
  | (GrantBase & { kind: 'role'; roleKey: string })
  | (GrantBase & { kind: 'capability'; capabilityKey: string })

export interface RoleFact {
  capabilityKeys: readonly string[]
  scopeLevel: 'body' | 'customer'
  state: 'active' | 'retired'
}

export interface Facts {
  grants: readonly GrantFact[]
  /** committee id -> the id of the body it belongs to */
  unitBody: ReadonlyMap<string, string>
  /** the customer's administration body (kind verwaltung); null when none exists */
  verwaltungBodyId: string | null
  roles: ReadonlyMap<string, RoleFact>
  now: Date
  /** plt.module.module_key values (the catalogue's moduleKey, e.g. 'messaging', 'publishing'), not the app manifest ids ('messages', 'newsletter').
   * The loader must build it as the COMPLEMENT of the registry's enabled set (every catalogue module key that is not enabled for the customer,
   * a key with no enablement row included): the kernel decision point denies unless the module is enabled, so a deny-list built from the
   * rows that exist would fail open for a module the registry does not know. */
  disabledModules: ReadonlySet<string>
  /** committees where the person holds a live voting membership */
  votingUnits: ReadonlySet<string>
  /** committees where the person holds a live office (tenure) */
  officeUnits: ReadonlySet<string>
  accountActive: boolean
}

/** The role facts of the built-in vendor roles, keyed by role key (for fixtures and the equivalence test). */
export function vendorRoleFacts(): Map<string, RoleFact> {
  return new Map(VENDOR_ROLES.map((r) => [r.key, { capabilityKeys: r.capabilities, scopeLevel: r.scopeLevel, state: 'active' as const }]))
}

const FLOOR: ReadonlySet<string> = new Set(FLOOR_RIGHTS)
const VOTING_FACTS: ReadonlySet<string> = new Set(['gov.vote.cast', 'gov.quorum.count'])
const OFFICE_FACTS: ReadonlySet<string> = new Set(['gov.office.hold', 'gov.portfolio.hold'])

/**
 * Is the grant inside its window now? Every comparison is written so that an Invalid Date (NaN, which compares false with
 * everything) lands on "not live": a window whose start, end or clock did not parse never grants.
 */
function live(g: GrantBase, now: Date): boolean {
  if (g.state !== 'active' && g.state !== 'scheduled') return false
  const at = now.getTime()
  if (!(g.validFrom.getTime() <= at)) return false
  return g.validUntil === null || g.validUntil.getTime() > at
}

/**
 * Does the person hold `right` in `scope`?
 *
 * - Statute-bound rights are answered from the roster facts only (votingUnits / officeUnits), per unit; never from grants.
 *   For scope 'customer' they are false (they are facts of one committee).
 * - A right of a disabled module is false, the calendar floor included (the kernel PDP gates the module first).
 * - The floor (public pages, calendar view) is true without any grant, for an inactive account too.
 * - An inactive account holds the floor only.
 * - Level c: a customer-scoped role held in the administration body, nothing else (a bare capability grant never carries one). Level u: a role (or capability) grant in the unit's body
 *   that is unrestricted or restricted to that very unit, or a customer-scoped role; with scope 'customer' only the customer-scoped
 *   role. Level a: any live grant anywhere that carries the right.
 * - A customer-scoped role counts only when held in the administration body, and is customer-wide only when the grant names no
 *   resource; a grant restricted to one resource reaches that resource (level u, in the grant's body) or any level a right, never
 *   level c and never scope 'customer' (kernel PDP: customerWideGrantRoles requires resource_id IS NULL). Retired and unknown roles count nothing.
 */
export function evaluate(facts: Facts, right: RightKey, scope: Scope): boolean {
  const def = rightDef(right)
  if (!def) return false
  if (def.moduleKey !== null && facts.disabledModules.has(def.moduleKey)) return false
  if (def.statuteBound) {
    if (!facts.accountActive || scope === 'customer') return false
    if (VOTING_FACTS.has(right)) return facts.votingUnits.has(scope.unit)
    if (OFFICE_FACTS.has(right)) return facts.officeUnits.has(scope.unit)
    return false
  }
  if (FLOOR.has(right)) return true
  if (!facts.accountActive) return false

  const unitBodyId = scope === 'customer' ? undefined : facts.unitBody.get(scope.unit)
  for (const g of facts.grants) {
    if (!live(g, facts.now)) continue
    let carries: boolean
    let customerScoped = false
    if (g.kind === 'role') {
      const role = facts.roles.get(g.roleKey)
      if (!role || role.state !== 'active') continue
      carries = role.capabilityKeys.includes(right)
      customerScoped = role.scopeLevel === 'customer'
    } else {
      carries = g.capabilityKey === right
    }
    if (!carries) continue

    if (customerScoped) {
      // a customer-level role counts only held in the administration body
      if (facts.verwaltungBodyId === null || g.bodyId !== facts.verwaltungBodyId) continue
      // unrestricted: it reaches every level and scope
      if (g.resourceId === null) return true
      // restricted to one resource (kernel PDP: "is not customer-wide authority, it reaches that resource and nothing else"):
      // it is no longer customer-wide, so it falls through and is judged like a body-level grant (level a anywhere, level u at
      // its own unit in the grant's body, never level c, never scope 'customer' for a unit-level right)
    }
    if (def.level === 'a') return true
    // level c: only a customer-scoped role in the administration body (handled above); nothing else counts
    if (def.level === 'c') continue
    // level u
    if (scope === 'customer' || unitBodyId === undefined) continue
    if (g.bodyId === unitBodyId && (g.resourceId === null || g.resourceId === scope.unit)) return true
  }
  return false
}

/**
 * Is `right` held in ANY scope: for the whole customer, or in at least one committee the person has a grant in? The question for an
 * entry that is not about one committee (a roles page, an invite page, a nav entry): a committee admin holds the unit-level
 * rights of their own committee and never at scope 'customer', so asking 'customer' alone would turn them away. It is a superset of
 * evaluate(.., 'customer') and never answers true for a right nobody holds anywhere.
 */
export function evaluateAnywhere(facts: Facts, right: RightKey): boolean {
  if (evaluate(facts, right, 'customer')) return true
  for (const unit of facts.unitBody.keys()) if (evaluate(facts, right, { unit })) return true
  return false
}
