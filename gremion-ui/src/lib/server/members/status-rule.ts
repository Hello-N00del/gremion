// Whose account may not be switched on or off by whom, in one place: the status route refuses by these rules and the member list shows the
// switch disabled with the reason.
import { hasRole } from '$lib/auth'
import { Role } from '$lib/auth/types'

const RANKED_ROLES: ReadonlySet<Role> = new Set([Role.ITAdmin, Role.CouncilAdmin, Role.Finance, Role.Member, Role.Guest])

/** Role hierarchy: the caller must outrank-or-equal every ranked role the target holds. */
export function rankRefused(actorRoles: Role[], targetRoles: readonly string[]): boolean {
  return targetRoles.some((name) => RANKED_ROLES.has(name as Role) && !hasRole(actorRoles, name as Role))
}

export interface StatusActor {
  id: string
  roles: Role[]
  preferredUsername?: string
}

/** Self-disable would lock the acting admin out. */
export const isOwnAccount = (actor: StatusActor, accountId: string, handle: string): boolean =>
  accountId === actor.id || (!!actor.preferredUsername && actor.preferredUsername === handle)

export type StatusLock = 'own' | 'rank'

/** Why the actor may not switch this account, if so. `roles`: the realm role names of the account. */
export function statusLock(actor: StatusActor, target: { id: string; handle: string; roles: readonly string[] }): StatusLock | undefined {
  if (isOwnAccount(actor, target.id, target.handle)) return 'own'
  return rankRefused(actor.roles, target.roles) ? 'rank' : undefined
}
