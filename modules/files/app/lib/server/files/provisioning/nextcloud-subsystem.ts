// src/lib/server/files/provisioning/nextcloud-subsystem.ts
// Civitas Session-A inversion A1: the Nextcloud provisioning adapter now lives
// with the files MODULE (which owns the Nextcloud client), not in the governance
// kernel. The governance orchestrator consumes it through the runtime-registry
// provisioning-subsystem seam — it no longer imports files.
import type { KeycloakAdminClient } from '../../keycloak-admin'
import type { NextcloudClient, GroupFolderListing } from '../nextcloud-client'
import type { OrgUnit } from '../../governance/org-units-db'
import type { ProvisionContext, ProvisioningSubsystem } from '../../governance/provisioning/types'
import { isOtherCustomersMount, stripMountSuffix } from '$lib/files/mount-label'
import { errorLogDescriptor, upstreamStatus } from '../upstream-failure'
import { isAddressableMountPoint, unitGroupId, unitMountPoint } from '../namespace'

interface NextcloudDeps {
  nc: NextcloudClient
  /** Used to resolve a member's display name and email for the user_oidc account. */
  kc: Pick<KeycloakAdminClient, 'getUser'>
}

/** external_id encoding: "<folderId>:<groupId>". */
function encodeRef(folderId: number, groupId: string): string {
  return `${folderId}:${groupId}`
}
function decodeRef(externalId: string): { folderId: number; groupId: string } {
  const idx = externalId.indexOf(':')
  return { folderId: Number(externalId.slice(0, idx)), groupId: externalId.slice(idx + 1) }
}

/**
 * Nextcloud adapter — creates an NC group bound to a group folder (permission 31). The folder's mount
 * point and the group's id carry the customer's namespace key (../namespace.ts); the ledger's external
 * id "<folderId>:<groupId>" is what every later call goes by.
 *
 * A folder is bound to its unit by that id, not by name: when the unit is renamed the kernel marks the
 * ledger row due again (updateOrgUnitProvisioned), this adapter finds the folder by its recorded id and gives it the
 * mount point of the new name; a refused rename fails the pass and the ledger retries it.
 *
 * Each member is pre-provisioned as a user_oidc account before being added to
 * the group: the OCS group-membership call 404s for a user that has no NC
 * account, and a member must not have to log into /cloud once before their
 * committee folder works. `providerId` is the numeric user_oidc provider id.
 */
export function createNextcloudSubsystem(
  deps: NextcloudDeps,
  providerId: number,
  /** `key`: the customer's namespace key (namespace.ts tenantKey), carried by every mount point and group id made
   *  here. A function is read when a folder is made, inside the customer's scope (the factory itself may be built
   *  outside one). */
  ns: { key: string | (() => string) },
): ProvisioningSubsystem {
  const { nc, kc } = deps
  const keyOf = (): string => (typeof ns.key === 'function' ? ns.key() : ns.key)

  /** Create (or refresh) the member's Nextcloud account. Idempotent. */
  async function provisionMember(userKeycloakId: string): Promise<void> {
    const user = await kc.getUser(userKeycloakId)
    const fullName = `${user.firstName} ${user.lastName}`.trim()
    await nc.provisionOidcUser({
      providerId,
      userId: userKeycloakId,
      displayName: fullName || user.username,
      email: user.email
    })
  }

  /** A folder that carries the key of ANOTHER customer is not this customer's to touch, whatever a ledger says.
   *  A unit name that ends like a key suffix is no proof: the group the ledger records, or the unit's own name as
   *  the mount point, shows the folder is this unit's (mount-label.ts isOtherCustomersMount). */
  function isForeign(folder: GroupFolderListing, key: string, unit: OrgUnit, groupId: string): boolean {
    return isOtherCustomersMount(folder.mountPoint, key, { ownsGroup: folder.groups.includes(groupId), unitName: unit.name })
  }

  /**
   * Give the folder the mount point of its unit's current name, once the unit has been renamed. The folder is
   * identified by its id and keeps its groups, files and shares; only its mount point changes. A folder whose
   * mount point still shows the unit's own name (with this customer's key and fragment, with the key of the first
   * namespace release, or plain from before the namespace) is left alone: the unit was not renamed, and moving
   * those into today's form is the operator script gremion-files-namespace (dry run first, with a backup), never
   * a side effect of a provisioning pass such as a member sync. The post-condition is read back: a rename
   * Nextcloud accepted but did not carry out is an error.
   */
  async function followUnitName(folder: GroupFolderListing, unit: OrgUnit, key: string, mountPoint: string): Promise<void> {
    if (folder.mountPoint === mountPoint) return
    // Nextcloud trims the mount points it stores, so the names are compared trimmed
    if (stripMountSuffix(folder.mountPoint, key).trim() === unit.name.trim()) return
    if (!isAddressableMountPoint(mountPoint)) {
      // this name does not become a mount point (namespace.ts): the folder keeps the name it has (members are shown the unit's name)
      console.warn(`[nextcloud] unit ${unit.id}: its name cannot be a mount point, group folder ${folder.id} keeps its name`)
      return
    }
    await nc.renameGroupFolder(folder.id, mountPoint)
    const after = (await nc.listGroupFolders()).find((f) => f.id === folder.id)
    if (after?.mountPoint !== mountPoint) {
      // no mount point in the text: it is the unit's name, and this error is logged
      throw new Error(`Nextcloud: group folder ${folder.id} did not take its new name after the rename`)
    }
  }

  /**
   * followUnitName that never stops the pass: a rename Nextcloud refuses (a name taken on the shared instance, the
   * folder app down) or does not carry out must not keep the members of the unit from being synced. The reason is
   * returned for the orchestrator, which leaves the resource due so the rename is tried again, and is logged with
   * the unit id (no unit name, no person ids). Undefined when the folder follows its unit's name.
   */
  async function followUnitNameOrReport(folder: GroupFolderListing, unit: OrgUnit, key: string, mountPoint: string): Promise<string | undefined> {
    try {
      await followUnitName(folder, unit, key, mountPoint)
      return undefined
    } catch (err) {
      const status = upstreamStatus(err)
      const reason = status === null ? 'the folder could not be renamed' : `the folder could not be renamed (status ${status})`
      console.error(`[nextcloud] unit ${unit.id}: group folder ${folder.id}: ${reason}`, errorLogDescriptor(err))
      return reason
    }
  }

  /** errorLogDescriptor of a failure that concerns one account: another service's text may quote the account's id, which does not go into the log. */
  function accountFailure(err: unknown, userId: string): ReturnType<typeof errorLogDescriptor> {
    const found = errorLogDescriptor(err)
    return found.message === undefined ? found : { ...found, message: found.message.split(userId).join('<account>') }
  }

  /**
   * Brings every one of these people into the group. One who cannot be added does not keep the others out: each failure is logged under `where`
   * (no account id), and the first is thrown after the last.
   */
  async function letIn(groupId: string, userIds: readonly string[], where: string): Promise<void> {
    let failure: { err: unknown } | undefined
    for (const id of userIds) {
      try {
        await provisionMember(id)
        await nc.addUserToGroup(id, groupId)
      } catch (err) {
        console.error(`[nextcloud] ${where}: adding an account to its group failed`, accountFailure(err, id))
        failure ??= { err }
      }
    }
    if (failure) throw failure.err
  }

  /**
   * Run before a folder is made or taken up without a recorded id: its group can still hold accounts from earlier (a lost ledger row, a group left
   * behind), and the member sync of a pass only adds. Only those who have no place in the unit are taken out. The members are let in first; between
   * that and the removals a former member still has the access they had. Read back, so that a removal Nextcloud accepted and did not carry out counts
   * too: an account that stays fails the pass, nothing is recorded, and the repeat comes here again.
   */
  async function takeOutStrangers(unit: OrgUnit, groupId: string, ctx: ProvisionContext): Promise<void> {
    const inGroup = await nc.listGroupMembers(groupId)
    if (inGroup.length === 0) return
    // a group with accounts in it is judged by the roster or not at all
    if (!ctx.unitPeople) throw new Error('Nextcloud: the group of the folder holds accounts and who belongs to the unit was not given')
    const { add, keep } = await ctx.unitPeople()
    const belongs = new Set(keep)
    const strangers = inGroup.filter((id) => !belongs.has(id))
    if (strangers.length === 0) return
    // whoever cannot be let in now is tried again by the member sync of the pass, which reports it
    await letIn(groupId, add, `unit ${unit.id}`).catch(() => undefined) // logged by letIn
    for (const userId of strangers) {
      try {
        await nc.removeUserFromGroup(userId, groupId)
      } catch (err) {
        // no account id in the log; whoever stays is counted below
        console.error(`[nextcloud] unit ${unit.id}: removing an account from the group of its folder failed`, errorLogDescriptor(err))
      }
    }
    const left = (await nc.listGroupMembers(groupId)).filter((id) => !belongs.has(id)).length
    if (left > 0) throw new Error(`Nextcloud: ${left} account(s) with no place in the unit are still in the group of its folder`)
  }

  return {
    name: 'nextcloud',

    async ensureResource(unit: OrgUnit, ctx, existing: string | null) {
      // What a folder made TODAY is called: the plain unit name plus this customer's key and the unit's
      // fragment, in a group that carries the key too. The Nextcloud is shared, so neither a mount point nor
      // a group id may mean the same thing in two customers, and two units of one customer never ask for the
      // same mount point.
      const key = keyOf()
      const mountPoint = unitMountPoint(key, unit.name, unit.id)
      const groupId = unitGroupId(key, unit.id)

      // A recorded id is either a finished folder (its member sync failed, or its unit was renamed since) or the
      // folder an earlier attempt made and could not grant. Check it against Nextcloud and finish what is
      // missing; it is never taken on trust, because a returned id is marked ok and nobody would grant it after
      // that. The folder is found by the id the ledger holds, never by its name (the name follows the unit),
      // and the group is the RECORDED one: a folder made before the namespace keeps its plain group until the
      // operator script moves it, and a provisioning pass must never make a second, empty folder beside it.
      if (existing) {
        const recorded = decodeRef(existing)
        const folders = await nc.listGroupFolders()
        const folder = folders.find((f) => f.id === recorded.folderId)
        // a folder that carries the group the ledger records is this unit's, whatever a bare "(<ten hex digits>)" at
        // the end of its mount point may look like; only a mount point the app wrote for another customer is refused
        if (folder && !isForeign(folder, key, unit, recorded.groupId)) {
          if (folder.groups.includes(recorded.groupId)) {
            // The group is on the folder, but an earlier grant may have stopped between adding it and setting
            // its permissions. Finish that only when Nextcloud reports no bits at all: any other value is
            // what the unit's folder has been set to since, and is left as it is.
            if (folder.groupPermissions?.[recorded.groupId] === 0) await nc.setGroupFolderPermissions(folder.id, recorded.groupId, 31)
            const unfinished = await followUnitNameOrReport(folder, unit, key, mountPoint)
            return { externalId: existing, ...(unfinished === undefined ? {} : { unfinished }) }
          }
          if (folder.groups.length === 0) {
            // made by an earlier attempt that stopped before the grant: this unit's ledger names it and no group
            // holds it, so it is finished here whatever it is called now (the unit may have been renamed since)
            await nc.createGroup(recorded.groupId)
            await nc.assignGroupFolderPermissions(folder.id, recorded.groupId, 31)
            const unfinished = await followUnitNameOrReport(folder, unit, key, mountPoint)
            return { externalId: encodeRef(folder.id, recorded.groupId), ...(unfinished === undefined ? {} : { unfinished }) }
          }
        }
        // The recorded folder is gone, carries another customer's key, or carries only other groups (so it is
        // not this unit's): fall through and make a folder of its own.
      }

      await nc.createGroup(groupId)
      await takeOutStrangers(unit, groupId, ctx)

      // Adopt an existing folder to prevent orphan folders on retry (e.g. folder was created but external_id
      // was never persisted, or the ledger row was lost). The folder list spans the whole Nextcloud, shared by
      // every customer on it, so a name is no proof of ownership: adopt only a folder that already carries THIS
      // unit's group (ou-<key>-<unit id>: unique to this customer and unit) and does not carry another
      // customer's key. The unit's CURRENT name does not matter: a renamed unit's folder is adopted all the
      // same and then given the new name. Anything else (another customer's folder, a folder nobody was
      // granted on) is not ours.
      const allFolders = await nc.listGroupFolders()
      const matches = allFolders.filter((f) => f.groups.includes(groupId) && !isForeign(f, key, unit, groupId))
      let folderId: number
      if (matches.length > 1) {
        console.warn(
          `[nextcloud] unit "${unit.name}" matched ${matches.length} group folders (ids: ${matches.map((f) => f.id).join(', ')}); adopting lowest id`
        )
        folderId = Math.min(...matches.map((f) => f.id))
      } else if (matches.length === 1) {
        folderId = matches[0].id
      } else {
        const folder = await nc.createGroupFolder(mountPoint)
        folderId = folder.id
        // Record the new folder before it is granted: if the grant fails, the retry finds this folder
        // by its id and grants it instead of making another one of the same name.
        if (ctx.recordExternalId) {
          try {
            await ctx.recordExternalId(encodeRef(folderId, groupId))
          } catch (err) {
            // the id is not kept, so nothing would ever find this folder again: take it away
            await nc.deleteGroupFolder(folderId).catch(() => {
              console.error(`[nextcloud] unit ${unit.id}: the group folder ${folderId} made just now could not be taken away again`)
            })
            throw err
          }
        }
      }

      const adopted = matches.find((f) => f.id === folderId)
      // An adopted folder already carries the group (that is what made it this unit's) and Nextcloud refuses to add
      // a group twice. As for a recorded folder, the bits are set only when Nextcloud reports none.
      if (!adopted) await nc.assignGroupFolderPermissions(folderId, groupId, 31)
      else if (adopted.groupPermissions?.[groupId] === 0) await nc.setGroupFolderPermissions(folderId, groupId, 31)
      const unfinished = adopted ? await followUnitNameOrReport(adopted, unit, key, mountPoint) : undefined
      return { externalId: encodeRef(folderId, groupId), ...(unfinished === undefined ? {} : { unfinished }) }
    },

    resourceKey(externalId: string) {
      return String(decodeRef(externalId).folderId)
    },

    async removeResource(externalId: string) {
      const { folderId, groupId } = decodeRef(externalId)
      await nc.deleteGroupFolder(folderId)
      await nc.deleteGroup(groupId)
    },

    async addMember(externalId: string, userKeycloakId: string) {
      await provisionMember(userKeycloakId)
      await nc.addUserToGroup(userKeycloakId, decodeRef(externalId).groupId)
    },

    async removeMember(externalId: string, userKeycloakId: string) {
      await nc.removeUserFromGroup(userKeycloakId, decodeRef(externalId).groupId)
    },

    async reconcileMembers(externalId: string, desiredUserIds: readonly string[]) {
      const { folderId, groupId } = decodeRef(externalId)
      await letIn(groupId, desiredUserIds, `group folder ${folderId}`)
    },

    async listMembers(externalId: string) {
      // throws on an answer it cannot read, so that it is never taken for an empty group
      return nc.listGroupMembers(decodeRef(externalId).groupId)
    }
  }
}
