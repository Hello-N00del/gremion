// src/lib/server/messages/provisioning/matrix-subsystem.ts
// Civitas Session-A inversion A1: the Matrix provisioning adapter now lives with
// the messages MODULE (which owns the Matrix/Synapse clients), not in the
// governance kernel. The governance orchestrator consumes it through the
// runtime-registry provisioning-subsystem seam — it no longer imports messages.
import type { KeycloakAdminClient } from '../../keycloak-admin'
import type { OrgUnit } from '../../governance/org-units-db'
import type { ProvisioningSubsystem } from '../../governance/provisioning/types'
import { isShowableName } from '$lib/components/messaging/sender-label'
import { matrixLocalpart, unitAliasLocalpart, unitNameSlug } from '../matrix-namespace'

interface MatrixDeps {
  matrix: {
    createRoom(name: string, topic: string, aliasLocalpart?: string, opts?: { tenantId?: string }): Promise<string>
    getRoomIdByAlias(alias: string): Promise<string | null>
    /** Namespaced identity only: does the room carry this customer's org.gremion.tenant marker? */
    roomBelongsToTenant?(roomId: string, tenantId: string): Promise<boolean>
  }
  synapse: {
    createUser(localpart: string, displayName: string): Promise<void>
    /** Namespaced identity only: creates a missing account, touches an existing one not at all. */
    ensureUser?(localpart: string, displayName?: string): Promise<'ok' | 'deactivated'>
    forceJoinRoom(roomId: string, userId: string): Promise<void>
    kickFromRoom(roomId: string, userId: string, reason?: string): Promise<void>
    deleteRoom(roomId: string): Promise<void>
  }
  kc: Pick<KeycloakAdminClient, 'getUser'>
  /** Is this room archived? An archived room stays with the unit that archived it. */
  isRoomArchived(roomId: string): Promise<boolean>
}

/** Present only in MATRIX_IDENTITY=namespaced mode: the customer whose rooms and accounts this adapter manages. */
export interface MatrixIdentity {
  readonly slug: string
  readonly tenantId: string
}

interface MatrixUserInfo {
  localpart: string
  displayName: string
  matrixId: string
}

/**
 * Derive the deterministic Matrix room-alias localpart for an org-unit.
 *
 * Keyed off the org-unit NAME, not the id: blueprint names are fixed, but the
 * org_unit UUID is regenerated whenever Postgres is wiped. Keying off the name
 * makes the alias STABLE ACROSS RESEEDS, so a reseed adopts the room a prior
 * seed created instead of minting a duplicate (the bug this fixes).
 *
 * The slug is lowercased, German umlauts/ß are transliterated (ä→ae, ö→oe,
 * ü→ue, ß→ss), any other non-[a-z0-9] run collapses to a single '-', and
 * leading/trailing '-' are trimmed. A `stura-` prefix namespaces the alias to
 * avoid collisions with unrelated rooms.
 */
export function aliasLocalpart(name: string): string {
  return `stura-${unitNameSlug(name)}`
}

/**
 * Matrix adapter. `external_id` is the room id.
 *
 * Without `identity` (MATRIX_IDENTITY=legacy, the default) the Matrix localpart is the Keycloak
 * username (Synapse jwt_config.subject_claim) and the alias is `stura-<unit>`.
 *
 * With `identity` (MATRIX_IDENTITY=namespaced, a homeserver shared by several customers) the localpart
 * is `<slug>.<escaped username>` and the alias `stura.<slug>.<unit>` (matrix-namespace.ts), a created
 * room carries the org.gremion.tenant marker, and a room found behind the alias is adopted only when
 * that marker names this customer: a room that does not carry it is somebody else's, and the unit
 * gets no room until the conflict is resolved (provisioning retries and reports the error).
 *
 * A room belongs to one unit. The alias comes from the unit's name, so where another unit holds the room
 * behind it, or that room is archived (it comes back by the restore only), this unit gets a room of its own
 * WITHOUT an alias, found again by the id its ledger row keeps.
 */
export function createMatrixSubsystem(deps: MatrixDeps, serverName: string, identity?: MatrixIdentity): ProvisioningSubsystem {
  async function resolveUser(userKeycloakId: string): Promise<MatrixUserInfo> {
    const user = await deps.kc.getUser(userKeycloakId)
    const localpart = identity ? matrixLocalpart(identity.slug, user.username) : user.username
    const displayName =
      user.firstName && user.lastName
        ? `${user.firstName} ${user.lastName}`
        : user.username
    return { localpart, displayName, matrixId: `@${localpart}:${serverName}` }
  }

  /**
   * Make sure the member's account exists and may be joined. Legacy: createUser's idempotent write, as
   * it always was. Namespaced: ensureUser, which creates a missing account and leaves an existing one
   * as it is, exactly like the login does: a deactivated (erased) account is not reactivated and keeps
   * the display name it has. Returns false for an account that must not be joined.
   */
  async function ensureMember(info: MatrixUserInfo): Promise<boolean> {
    if (!identity) {
      await deps.synapse.createUser(info.localpart, info.displayName)
      return true
    }
    if (!deps.synapse.ensureUser) throw new Error('the Synapse admin client cannot ensure an account without writing it')
    const shown = isShowableName(info.displayName) ? info.displayName : undefined
    if ((await deps.synapse.ensureUser(info.localpart, shown)) === 'deactivated') {
      console.warn('[matrix-provisioning] a deactivated chat account is not brought back by a membership sync')
      return false
    }
    return true
  }

  return {
    name: 'matrix',

    async ensureResource(unit: OrgUnit, ctx, existing: string | null) {
      if (existing) return { externalId: existing } // ledger hit — reuse
      // The alias is derived once and used for BOTH the lookup and the create so
      // the adopted/created room are guaranteed to share the same canonical alias.
      const localpart = identity ? unitAliasLocalpart(identity.slug, unit.name) : aliasLocalpart(unit.name)
      const alias = `#${localpart}:${serverName}`
      const claim = async (roomId: string): Promise<boolean> => !ctx.claimExternalId || ctx.claimExternalId(roomId)
      // A room behind the alias is the unit's only when it is not archived and the ledger gives it. The archive
      // check comes first: the claim writes the id to the unit's row.
      const take = async (roomId: string): Promise<boolean> => !(await deps.isRoomArchived(roomId)) && claim(roomId)
      const topic = `Gruppenraum für ${unit.name}`
      const create = (aliasLocal?: string) => identity
        ? deps.matrix.createRoom(unit.name, topic, aliasLocal, { tenantId: identity.tenantId })
        : deps.matrix.createRoom(unit.name, topic, aliasLocal)
      // Adopt a room a prior seed created before minting. A Postgres-only wipe
      // empties the ledger but leaves the Synapse room reachable by its alias;
      // adopting it instead of creating a new one is the cross-reseed dedupe.
      const adopted = await deps.matrix.getRoomIdByAlias(alias)
      if (adopted) {
        if (identity && !(await deps.matrix.roomBelongsToTenant?.(adopted, identity.tenantId))) {
          throw new Error(`Matrix room alias ${alias} is held by a room that does not belong to this tenant (${identity.tenantId}); not adopted`)
        }
        if (await take(adopted)) return { externalId: adopted }
      } else {
        // createRoom answers an alias that was taken meanwhile with the room behind it: taken like any other
        const roomId = await create(localpart)
        if (await take(roomId)) return { externalId: roomId }
      }
      const ownRoomId = await create()
      // No alias leads back to this room: when the ledger cannot be asked, it is removed again. The claim's
      // error is the one reported.
      const mine = await claim(ownRoomId).catch(async (err: unknown) => {
        await deps.synapse.deleteRoom(ownRoomId).catch((removal: unknown) => {
          console.error('[matrix-provisioning] a room that was just made could not be removed again', { roomId: ownRoomId, removal })
        })
        throw err
      })
      if (mine) return { externalId: ownRoomId }
      throw new Error('the chat room found belongs to another unit')
    },

    async removeResource(externalId: string) {
      await deps.synapse.deleteRoom(externalId)
    },

    async addMember(externalId: string, userKeycloakId: string) {
      const info = await resolveUser(userKeycloakId)
      if (!(await ensureMember(info))) return
      await deps.synapse.forceJoinRoom(externalId, info.matrixId)
    },

    async removeMember(externalId: string, userKeycloakId: string) {
      const { matrixId } = await resolveUser(userKeycloakId)
      try {
        await deps.synapse.kickFromRoom(externalId, matrixId, 'Aus Gremium entfernt')
      } catch (err) {
        // Idempotent: Synapse errors if the user is not in the room. Honor the
        // types.ts:41 contract ("no-op if already absent") — mirror forceJoinRoom's
        // "already in the room" swallow in synapse-admin.ts.
        const status = (err as { status?: number })?.status
        if (status === 404 || (err instanceof Error && /not in the room|not a member/i.test(err.message))) return
        throw err
      }
    },

    async reconcileMembers(externalId: string, desiredUserIds: readonly string[]) {
      for (const id of desiredUserIds) {
        const info = await resolveUser(id)
        if (!(await ensureMember(info))) continue
        await deps.synapse.forceJoinRoom(externalId, info.matrixId)
      }
    }
  }
}
