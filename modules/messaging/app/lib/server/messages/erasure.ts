// TRD-196 / PRD-OPS-005 — the messaging module's erasure hook (contract:
// @gremion/ports/erasure, registered in register.server.ts).
//
// Chat data lives in Synapse (own Postgres, not reachable from the kernel), so the
// hook goes through the module's existing Synapse admin client.
//
// Policy (retention catalogue 7.7 / section 9): the name goes, the content stays.
//   removed        the subject's Matrix account: switched off (third-party ids
//                  removed, no further login), its display name and picture cleared
//   kept           messages and files in shared rooms, readable also for people who
//                  join later: they are the other participants' conversation too;
//                  room lifecycle (RC-MSG-ROOM) is the room owner's, and archiving
//                  a room is not erasure (section 9)
// What the chat answers about the person afterwards is sender-names.ts: the neutral
// text of an erased person, also when this step was skipped or stopped halfway.
//
// The Matrix localpart is the Keycloak username (Synapse jwt_config
// subject_claim; with MATRIX_IDENTITY=namespaced it is the customer's slug, a dot and the escaped
// username), so the hook resolves it from the subject's Keycloak account.
// If that account no longer exists the Matrix id cannot be derived and the module
// reports `skipped` with that reason rather than guess.
import type { ModuleErasureHook } from '@gremion/ports/erasure'
import { getKeycloakAdminClientForCurrentTenant } from '$lib/server/keycloak-admin'
import { getSynapseAdmin } from './synapse-admin'
import { evictSenderNameResolver } from './sender-names'
import { currentMatrixLocalpart } from './matrix-namespace'

export interface MessagingErasureDeps {
  /** The Matrix localpart of a Keycloak user id, or null when the account is gone. */
  resolveLocalpart(subjectId: string): Promise<string | null>
  synapse(): { eraseUser(localpart: string): Promise<boolean> }
  /** Drop the cached names and account states of a customer. */
  forgetNames(tenantId: string): void
}

export function createMessagingErasureHook(deps: MessagingErasureDeps): ModuleErasureHook {
  return {
    moduleId: 'messaging',
    requiresConnection: false,
    async erase({ subjectId, tenantId }) {
      const localpart = await deps.resolveLocalpart(subjectId)
      if (localpart === null) {
        return {
          status: 'skipped',
          reason: 'the subject\'s Keycloak account no longer exists, so the Matrix localpart (= Keycloak username) cannot be derived',
        }
      }
      try {
        const erased = await deps.synapse().eraseUser(localpart)
        return { status: 'erased', counts: { matrix_accounts: erased ? 1 : 0 } }
      } finally {
        deps.forgetNames(tenantId)
      }
    },
  }
}

export const messagingErasureHook = createMessagingErasureHook({
  async resolveLocalpart(subjectId) {
    try {
      const user = await getKeycloakAdminClientForCurrentTenant().getUser(subjectId)
      // legacy: the username itself; MATRIX_IDENTITY=namespaced: <slug>.<escaped username> of THIS customer,
      // so one customer's erasure can never name another customer's account.
      return user.username ? currentMatrixLocalpart(user.username) : null
    } catch (err) {
      // KeycloakAdminClient.getUser maps a 404 to exactly this message.
      if (err instanceof Error && err.message === 'User not found') return null
      throw err
    }
  },
  synapse: () => getSynapseAdmin(),
  forgetNames: evictSenderNameResolver,
})
