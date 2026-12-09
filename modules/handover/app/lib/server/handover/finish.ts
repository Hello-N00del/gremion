// modules/handover/app/lib/server/handover/finish.ts
//
// The finish of a handover: freeze the sealed snapshot, write the audit entry that carries its content hash,
// finalize (SIGNED). The leaf and the kernel's audit chain cannot share a transaction, so the order is fixed and
// EVERY step is safe to repeat, from any point:
//   freeze    idempotent: a second call returns the stored { snapshotId, contentHash }
//   audit     one entry per event (appendAuditOnce): a retry gets the same { id, rowHash }
//   finalize  the same ids again change nothing; other ids are 409 audit_mismatch
// A crash after the freeze leaves the event in HANDOFF with `snapshotPending`; after the audit write, the same;
// the next call finishes it. Refusals pass on as they are: the gate or the signing floor not met (422), the
// wrong state (409), audit_mismatch (409, surfaced, never retried or swallowed), and a failed audit write as
// 502 audit_pending (see audit.ts).
//
// Called by the sign route when the last required signature lands, and by POST /finish.
import { recordHandoverSigned } from './audit'
import { eventsClient, type EventsClient, type EventView } from './backend/events-client'
import type { HandoverUser } from './access'

export interface FinishDeps {
  events: Pick<EventsClient, 'freeze' | 'finalize'>
}

export interface Finisher {
  finishEvent: (user: HandoverUser, eventId: string) => Promise<EventView>
}

export function createFinisher(deps: FinishDeps): Finisher {
  return {
    async finishEvent(user, eventId) {
      const { contentHash } = await deps.events.freeze(user.id, eventId)
      const anchor = await recordHandoverSigned({ actorId: user.id, eventId, contentHash })
      return deps.events.finalize(user.id, eventId, { auditLogId: anchor.id, auditRowHash: anchor.rowHash })
    },
  }
}

const defaultFinisher = createFinisher({ events: eventsClient })

/** See the file header. Safe to call again at any point. */
export const finishEvent = defaultFinisher.finishEvent
