// The facts about one person that the evaluator of @gremion/rights decides from, and the two builders that do not
// need a database: the floor-only facts and the set of disabled modules (user management, U5). Server-only: nothing
// in $lib/rights is imported by client code.
import { RIGHTS, type Facts } from '@gremion/rights'

export type { Facts, GrantFact, RoleFact, Scope } from '@gremion/rights'

/** The catalogue module keys (plt.module.module_key vocabulary: 'messaging', 'publishing', ...) that hold at least one right. */
export const CATALOGUE_MODULE_KEYS: readonly string[] = Object.freeze([...new Set(RIGHTS.flatMap((r) => (r.moduleKey === null ? [] : [r.moduleKey])))].sort())

/**
 * Facts.disabledModules is the COMPLEMENT of the enabled set: every catalogue module key that is not served to this customer, a
 * module the registry does not know included. The kernel decision point denies a module right unless the module is enabled, so a
 * deny-list built from the rows that exist would fail open for a module without a row. `served` null = the module state could not
 * be read: every module is disabled until it can (fail closed).
 */
export function disabledModulesOf(served: ReadonlySet<string> | null): Set<string> {
  if (served === null) return new Set(CATALOGUE_MODULE_KEYS)
  return new Set(CATALOGUE_MODULE_KEYS.filter((k) => !served.has(k)))
}

/**
 * Facts of a person who holds nothing: no grants, no roster facts. `accountActive` false = the floor rights only (public pages,
 * the calendar view), which is what a person without an idt row, or a disabled one, holds.
 */
export function floorFacts(now: Date, disabledModules: ReadonlySet<string>): Facts {
  return {
    grants: [],
    unitBody: new Map(),
    verwaltungBodyId: null,
    roles: new Map(),
    now,
    disabledModules,
    votingUnits: new Set(),
    officeUnits: new Set(),
    accountActive: false,
  }
}
