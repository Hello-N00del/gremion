// modules/handover/app/lib/server/handover/access.ts
//
// Which handover tracks a person may see. A track is visible to members of the unit it is bound to, to the
// designated signatories of its events (the leaf adds those from the actor id) and to the person who
// administers the install. This file answers the first and the last: the org units the person belongs to, and
// whether they are an admin.
//
// It reads the kernel's org-unit membership (getOrgUnitIdsForUser, the roster) and the it-admin role, the same
// two facts the board's scope resolver (board/scope.ts) reads. It does not use @gremion/authz-client: that
// client is imported only by services/kernel-api, no hnd.* capability exists, and "designated signatory" is not
// a capability of a body. The HandoverAccess port keeps a later switch to the policy decision point local to
// this file: the callers only ever see visibleUnitIds.
import { getOrgUnitIdsForUser } from '$lib/server/governance/org-units-db'

/** The role that sees every track. No other role is read: council-admin, vorstand or auditor see their units only. */
export const HANDOVER_ADMIN_ROLE = 'it-admin'

export interface HandoverUser {
  id: string
  roles: readonly string[]
}

export interface HandoverScope {
  /** True for an install admin: the leaf lists every track and ignores `unitIds`. */
  admin: boolean
  /** The org units the person belongs to, each once, in the order the roster gave them. */
  unitIds: readonly string[]
}

export interface HandoverAccess {
  visibleUnitIds(user: HandoverUser): Promise<HandoverScope>
}

export interface HandoverAccessDeps {
  orgUnitIdsForUser(userId: string): Promise<readonly string[]>
}

export function createHandoverAccess(deps: HandoverAccessDeps = { orgUnitIdsForUser: getOrgUnitIdsForUser }): HandoverAccess {
  return {
    async visibleUnitIds(user) {
      // A failing read is thrown: "sees nothing" would be a wrong answer that looks like a right one.
      const ids = await deps.orgUnitIdsForUser(user.id)
      return { admin: user.roles.includes(HANDOVER_ADMIN_ROLE), unitIds: [...new Set(ids)] }
    },
  }
}

export const handoverAccess: HandoverAccess = createHandoverAccess()

/** The scope of `user`: see HandoverAccess. */
export function visibleUnitIds(user: HandoverUser): Promise<HandoverScope> {
  return handoverAccess.visibleUnitIds(user)
}
