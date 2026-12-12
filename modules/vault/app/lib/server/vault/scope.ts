// The vault scope: which units of the council tree the actor is a direct member of, computed from the kernel's
// org units at request time (design A10, A16). Pure and dependency-injected, no database of its own.
//
// Kernel membership makes a person eligible, nothing else does: the actor's roles are read for nothing, so an
// it-admin without membership has no unit and no implicit scope. The roster is read as it is (`term_end` is
// not evaluated, R15), and nothing is cached, so a person who left a unit has lost it on the next call.
import { getOrgUnitIdsForUser, listOrgUnits } from '$lib/server/governance/org-units-db'
import type { OrgUnit } from '$lib/server/governance/org-units-db'
import { buildCouncilTree, type CouncilTreeReason, type TreeUnit } from './tree'

export interface VaultActor {
  userId: string
  roles: readonly string[]
}

/** The leaf takes at most this many `x-vault-units` ids; a person in more is refused by the app (A16). */
export const MAX_SCOPE_UNITS = 100

/** The actor is a direct member of more council-tree units than the v1 limit allows. */
export class TooManyUnitsError extends Error {
  readonly code = 'too_many_units'
  constructor(readonly count: number) {
    super(`the actor belongs to ${count} units of the council tree; the vault supports at most ${MAX_SCOPE_UNITS}`)
    this.name = 'TooManyUnitsError'
  }
}

export interface VaultScopeDeps {
  listOrgUnits: () => Promise<readonly OrgUnit[]>
  myOrgUnitIds: (userId: string) => Promise<readonly string[]>
}

export interface VaultScope {
  /** The council-tree units the actor is a direct member of, in tree order. */
  units: string[]
  tree: TreeUnit[]
  councilRootId: string | null
  /** Why there is no (single) council tree, `null` when there is one. */
  reason: CouncilTreeReason | null
}

const defaultDeps: VaultScopeDeps = {
  listOrgUnits: () => listOrgUnits(),
  myOrgUnitIds: (userId) => getOrgUnitIdsForUser(userId),
}

/**
 * Both kernel reads must succeed: a failed read is passed on and never read as an empty scope, because an empty
 * `units` would be sent to the leaf as the truth.
 */
export async function resolveVaultScope(actor: VaultActor, deps: VaultScopeDeps = defaultDeps): Promise<VaultScope> {
  const [orgUnits, memberOf] = await Promise.all([deps.listOrgUnits(), deps.myOrgUnitIds(actor.userId)])
  const council = buildCouncilTree(orgUnits)
  const mine = new Set(memberOf)
  const units = council.units.filter((u) => mine.has(u.id)).map((u) => u.id)
  if (units.length > MAX_SCOPE_UNITS) throw new TooManyUnitsError(units.length)
  return { units, tree: council.units, councilRootId: council.councilRootId, reason: council.reason }
}
