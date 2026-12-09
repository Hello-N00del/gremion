// modules/handover/app/lib/server/handover/audit.ts
//
// The audit entry of a signed handover: one row in the kernel's hash-chained audit trail per event, carrying the
// content hash of the sealed snapshot. The leaf stores the id and chain hash of that row beside the snapshot
// (finalize), so the snapshot can be tied to the entry and the entry to the chain.
//
// It is written through appendAuditOnce, which finds the row of an earlier attempt instead of adding a second:
// the finish is retried after a crash and by two callers at once. A failure to write is a 502 audit_pending (the
// snapshot is frozen and waits, the retry finishes it); it is logged WITHOUT the error text, which may name the
// database.
import { appendAuditOnce } from '$lib/server/audit-db'
import { EventsServiceError } from './backend/events-client'

export const HANDOVER_SIGNED_FIELD = 'handover.signed'

export interface AuditAnchor {
  id: number
  rowHash: string
}

export interface SignedEntry {
  /** The person whose action completes the handover (a Keycloak user id). */
  actorId: string
  eventId: string
  /** The content hash of the sealed snapshot, as the leaf returned it from freeze. */
  contentHash: string
}

/** Writes (or finds) the audit entry of a signed handover. Throws EventsServiceError(502, 'audit_pending'). */
export async function recordHandoverSigned(entry: SignedEntry): Promise<AuditAnchor> {
  try {
    return await appendAuditOnce(
      { userId: entry.actorId, field: HANDOVER_SIGNED_FIELD, oldValue: null, newValue: `${entry.eventId}:${entry.contentHash}` },
      entry.eventId,
    )
  } catch (err) {
    console.warn(`[handover] the audit entry of a signed handover could not be written (${err instanceof Error ? err.name : 'error'}); the snapshot stays pending`)
    throw new EventsServiceError(502, 'audit_pending')
  }
}
