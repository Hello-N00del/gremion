// src/lib/server/governance/provisioning/subsystems/keycloak.ts
import { createHash } from 'node:crypto'
import { KcAdminError, type KeycloakAdminClient } from '../../../keycloak-admin'
import type { OrgUnit } from '../../org-units-db'
import { isPlatformGroup, isPlatformGroupName } from '../platform-groups'
import type { ProvisioningSubsystem, ProvisionContext } from '../types'

/** Keycloak adapter — the membership backbone. `external_id` is the KC group id. */
export function createKeycloakSubsystem(kc: KeycloakAdminClient): ProvisioningSubsystem {
  return {
    name: 'keycloak',

    async ensureResource(unit: OrgUnit, ctx: ProvisionContext, existing: string | null) {
      if (existing) {
        try {
          await kc.getGroup(existing)
          return { externalId: existing } // still exists — reuse
        } catch (err) {
          // Only a real Keycloak 404 means "the group is gone, recreate it". Any
          // other failure (5xx, timeout, network) says nothing about the group, so
          // it is rethrown: the orchestrator records the resource failed and the
          // worker retries, instead of creating a duplicate and moving membership.
          if (!(err instanceof KcAdminError && err.status === 404)) throw err
        }
      }
      const parentId = unit.parent_id ? requireParent(ctx) : null
      // Adopt an existing same-name group before creating. A prior seed's groups
      // survive an app-DB-only wipe, so a blind create would 409. Re-provisioning
      // must be idempotent against leftover Keycloak state.
      // A group belongs to one unit: where another unit holds the group of this
      // name, the unit gets one under its name and its own fragment (Keycloak
      // wants sibling names unique), found again the same way by a re-run.
      // A unit named like a platform or module group gets only that second name.
      const own = ownGroupName(unit)
      for (const name of isPlatformGroupName(unit.name) ? [own] : [unit.name, own]) {
        const siblings = parentId ? await kc.listSubGroups(parentId) : await kc.listGroups()
        const groupId = siblings.find((g) => g.name === name)?.id ??
          (parentId ? await kc.createSubgroup(parentId, name) : await kc.createGroup(name))
        if (!ctx.claimExternalId || (await ctx.claimExternalId(groupId))) return { externalId: groupId }
      }
      throw new Error('the sign-in group of this name belongs to another unit')
    },

    async removeResource(externalId: string) {
      // The platform's own group (top level) is never deleted, and its members stay. A group that cannot be read is
      // not deleted either.
      const held = await kc.getGroup(externalId).catch((err: unknown) => {
        if (err instanceof KcAdminError && err.status === 404) return null
        throw err
      })
      if (held && isPlatformGroup(held)) {
        console.warn(`[provisioning] the sign-in group ${externalId} (${held.name}) belongs to the platform: kept, with its members`)
        return { kept: true as const }
      }
      await kc.deleteGroup(externalId)
    },

    async moveResource(externalId: string, parentExternalId: string) {
      // A group that cannot be read is not moved. The platform's own group (top level) is never moved either.
      const group = await kc.getGroup(externalId)
      if (isPlatformGroup(group)) return { kept: 'platform_group' as const }
      // The group tree can differ from the unit tree (an earlier move that was not carried out), and Keycloak does not look for a circle.
      const parent = await kc.getGroup(parentExternalId)
      if (parentExternalId === externalId || parent.path.startsWith(`${group.path}/`)) return { kept: 'parent_below_group' as const }
      // the name the group has, not the unit's: a group keeps its name when its unit is renamed
      await kc.moveGroup(parentExternalId, externalId, group.name)
    },

    async addMember(externalId: string, userKeycloakId: string) {
      await kc.addUserToGroup(userKeycloakId, externalId)
    },

    async removeMember(externalId: string, userKeycloakId: string) {
      await kc.removeUserFromGroup(userKeycloakId, externalId)
    },

    async reconcileMembers(externalId: string, desiredUserIds: readonly string[]) {
      const current = new Set((await kc.listGroupMembers(externalId)).map((m) => m.id))
      for (const id of desiredUserIds) {
        if (!current.has(id)) await kc.addUserToGroup(id, externalId)
      }
    }
  }
}

/** The unit's name followed by the first 8 hex digits of sha256 of its id (ids made close in time share their start). */
function ownGroupName(unit: OrgUnit): string {
  return `${unit.name} (${createHash('sha256').update(unit.id).digest('hex').slice(0, 8)})`
}

function requireParent(ctx: ProvisionContext): string {
  if (!ctx.parentKeycloakGroupId) {
    throw new Error('parent org-unit is not provisioned in Keycloak yet')
  }
  return ctx.parentKeycloakGroupId
}
