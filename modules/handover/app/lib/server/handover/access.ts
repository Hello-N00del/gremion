// modules/handover/app/lib/server/handover/access.ts
//
// Which handover tracks a person may see. A track is visible to members of the unit it is bound to, to the
// designated signatories of its events (the leaf adds those from the actor id) and to the person who
// administers the install. This file answers the first and the last: the org units the person belongs to, and
// whether they are an admin.
//
// It reads the org-unit membership (getOrgUnitIdsForUser, the roster port) and whether the person administers handover
// (the right `handover.admin`, asked through the shared rights check: the it-admin role decides while the module is in
// shadow, the right decides after the flip). It does not use @gremion/authz-client: that client is imported only by
// services/kernel-api, and "designated signatory" is not a capability of a body. The HandoverAccess port keeps the callers
// local: they only ever see visibleUnitIds.
import type { Role } from '$lib/auth/types'
import { checkRight } from '$lib/rights'
import { getOrgUnitIdsForUser } from '$lib/server/governance/org-units-db'

/** The role that sees every track while handover is in shadow. No other role is read: council-admin, vorstand or auditor see their units only. */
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
  /** Whether the person administers handover. Absent: the shared rights check (the right `handover.admin`, asked for the customer). */
  isAdmin?: (user: HandoverUser) => Promise<boolean>
}

export function createHandoverAccess(deps: HandoverAccessDeps = { orgUnitIdsForUser: getOrgUnitIdsForUser }): HandoverAccess {
  const isAdmin =
    deps.isAdmin ??
    ((user: HandoverUser): Promise<boolean> =>
      checkRight(
        {},
        { id: user.id, roles: [...user.roles] as Role[] },
        {
          right: 'handover.admin',
          scope: 'customer',
          legacy: (roles) => roles.some((r) => r === HANDOVER_ADMIN_ROLE),
          site: 'modules/handover/app/lib/server/handover/access.ts#fn:createHandoverAccess:1',
          module: 'handover',
        },
      ))
  return {
    async visibleUnitIds(user) {
      // A failing read is thrown: "sees nothing" would be a wrong answer that looks like a right one.
      const ids = await deps.orgUnitIdsForUser(user.id)
      return { admin: await isAdmin(user), unitIds: [...new Set(ids)] }
    },
  }
}

export const handoverAccess: HandoverAccess = createHandoverAccess()

/** The scope of `user`: see HandoverAccess. */
export function visibleUnitIds(user: HandoverUser): Promise<HandoverScope> {
  return handoverAccess.visibleUnitIds(user)
}
