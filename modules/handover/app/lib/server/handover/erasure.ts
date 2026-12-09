// modules/handover/app/lib/server/handover/erasure.ts
//
// The handover module's erasure hook (contract: @gremion/ports/erasure, registered in register.server.ts).
//
// Policy (retention catalogue RC-HND-TRACK and RC-HND-SNAP): a handover is an office's record, so the event and
// its snapshot STAY; the person in it does not. The leaf (POST /people/:userId/erase, one transaction in the
// customer's own handover database) replaces the user id by a pseudonym everywhere, replaces the name in living
// texts and stored contributions, and REDACTS every sealed value that names the person: the value and its salt go,
// the commitment, the content hash and the audit entry stay, so the snapshot still verifies.
//
//   erased    the leaf did it; its counts are reported
//   deferred  the leaf's database is blocked (the module is switched off, 404 tenant_not_provisioned): nothing was
//             reached. The erasure is owed, the report stays incomplete, and the replay at re-enable runs the hook
//             again (module-karenz/erasure.ts)
//   failed    any other failure is thrown, so the orchestrator reports `failed`; never `erased` for rows not reached
//
// The hook sends the person's full name (first and last name of the identity provider) when it still has it at this
// point, so a text that names them without being their display name in an event goes too. It sends no name it does
// not have, and never the user name or a single given name: the redaction is for good, and a one-word match on a
// text such as a capacity would take other people's words with it. The id is matched in any case.
//
// The hook needs no kernel database connection (`requiresConnection: false`): the leaf holds the data. The call is
// for the tenant of the request: if the request context says another tenant, nothing is sent, because the erasure
// would run in the wrong customer's database.
import type { ModuleErasureHook } from '@gremion/ports/erasure'
import { getKeycloakAdminClient } from '$lib/server/keycloak-admin'
import { getTenant } from '$lib/server/tenant/context'
import { eventsClient, type EventsClient } from './backend/events-client'
import { HandoverServiceError } from './backend/http'

export const HANDOVER_MODULE_ID = 'handover'
/** Recorded on the redactions: the erasure is asked for by the kernel's orchestrator, not by a signed-in person. */
const ERASURE_ACTOR = 'kernel-erasure'
const NOT_PROVISIONED = 'tenant_not_provisioned'

/** First and last name as the identity provider holds them, or '' unless BOTH are set (the user name is no name). */
export function fullNameOf(u: { firstName?: string | null; lastName?: string | null }): string {
  const first = (u.firstName ?? '').trim()
  const last = (u.lastName ?? '').trim()
  return first !== '' && last !== '' ? `${first} ${last}` : ''
}

export interface ErasureHookDeps {
  events: Pick<EventsClient, 'erasePerson'>
  /** The person's full name as the identity provider holds it, or blank / their id when it does not. */
  nameOf(subjectId: string): Promise<string>
  requestTenantId(): string
}

export function createErasureHook(deps: ErasureHookDeps): ModuleErasureHook {
  return {
    moduleId: HANDOVER_MODULE_ID,
    requiresConnection: false,
    async erase({ tenantId, subjectId }) {
      if (deps.requestTenantId() !== tenantId) throw new Error('handover erasure: the request tenant is not the tenant the erasure is for')
      const name = (await deps.nameOf(subjectId)).trim()
      // one word is a user name or a given name, not a name to redact texts by
      const names = name === '' || name === subjectId || !/\s/.test(name) ? [] : [name]
      try {
        const answer = await deps.events.erasePerson(ERASURE_ACTOR, subjectId, names)
        return { status: 'erased', counts: answer.counts }
      } catch (err) {
        if (err instanceof HandoverServiceError && err.status === 404 && err.code === NOT_PROVISIONED) {
          return {
            status: 'deferred',
            reason: 'the handover database is blocked (the module is switched off); the erasure is replayed when the module is switched on again',
          }
        }
        throw err
      }
    },
  }
}

export const handoverErasureHook: ModuleErasureHook = createErasureHook({
  events: eventsClient,
  nameOf: async (subjectId) => {
    try {
      return fullNameOf(await getKeycloakAdminClient(getTenant()).getUser(subjectId))
    } catch (err) {
      // KeycloakAdminClient.getUser maps a 404 to exactly this message: the person is gone from the identity provider
      // already, so there is no name to send. Any other failure (down, refused) is thrown: erasing by id alone would
      // leave the texts that name the person in place for good, and the report would still say 'erased'.
      if (err instanceof Error && err.message === 'User not found') return ''
      throw err
    }
  },
  requestTenantId: () => getTenant().id,
})
