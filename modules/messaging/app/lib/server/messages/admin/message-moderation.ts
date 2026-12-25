// src/lib/server/messages/admin/message-moderation.ts
//
// The service-account half of deleting a chat message (issue 208): an admin deletes any message in a room
// of this customer, and the deletion is audited. The route decides who may call this; the entry names unit,
// room, event and outcome, never the message text or the reason.
import { getMatrixClient, type MatrixEventInfo } from '../matrix-client'
import { writeAuditEntry, auditEntryExists } from '$lib/server/audit-db'
import { withBotAdminRetry } from './archive-power-levels'
import { findUnitIdForRoom } from './room-admin'
import { removeFiles } from '../files/remove-files'
import { POLL_START } from '../polls/poll-events'
import { removePollEnds } from '../polls/remove-poll-ends'

/** Whether the chat server refused the call: a status of 403 (the messages service) or the in-process client's
 *  "→ 403:" (anchored, because the message also carries room and event ids). */
export function isRefused(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const status = (err as { status?: unknown }).status
  return typeof status === 'number' ? status === 403 : err.message.includes('→ 403:')
}

/** Only messages and polls can be deleted, never room state, memberships, reactions, votes or poll ends. */
export function isMessageType(type: string): boolean {
  return type === 'm.room.message' || type === 'm.room.encrypted' || type === POLL_START
}

/** 'not_found': there is nothing to delete here, because the room belongs to no unit of this customer, or the
 *  event is unknown or not a message. 'audit_owed': the message is deleted and its audit entry could not be
 *  written; the log line holds what the entry needs. */
export type ModerationOutcome = 'deleted' | 'audit_owed' | 'not_found'

/** A chat-server failure throws. `seen` is what the caller's own read returned. */
export async function deleteAsModerator(input: {
  roomId: string
  eventId: string
  seen: MatrixEventInfo | null
  reason: string | undefined
  userId: string
}): Promise<ModerationOutcome> {
  const { roomId, eventId, reason, userId } = input
  // Before any use of the service account on the event: it can reach rooms of other customers.
  const unitId = await findUnitIdForRoom(roomId)
  if (!unitId) return 'not_found'

  const mc = getMatrixClient()
  let target = input.seen
  if (!target) {
    try {
      target = await withBotAdminRetry(roomId, () => mc.getEventAsAdmin(roomId, eventId))
    } catch (err) {
      if (!isRefused(err)) throw err
      return 'not_found'
    }
  }
  if (!target || !isMessageType(target.type)) return 'not_found'

  const field = 'messages.message.delete'
  type Outcome = 'ok' | 'ok-already-gone' | 'failed'
  const value = (outcome: Outcome) => `${unitId}:${roomId}:${eventId}:${outcome}`
  const audit = (outcome: Outcome) =>
    writeAuditEntry({ userId, field, oldValue: null, newValue: value(outcome) })
  // A message that is deleted already is not redacted again; what can still be missing is its audit entry.
  if (!target.deleted) {
    try {
      await withBotAdminRetry(roomId, () => mc.redactEventAsAdmin(roomId, eventId, reason))
    } catch (err) {
      // The redaction's error is the answer: a failing audit write must not replace it.
      try {
        await audit('failed')
      } catch (auditErr) {
        console.error('[message-moderation] the failure audit entry could not be written', { unitId, roomId, eventId, auditErr })
      }
      throw err
    }
  }
  // Its author deleted it, and the trail says so. This speaks of the message itself: ends of a poll that were left
  // are still removed below. Any other deleted message was removed by moderation, whose entry can be missing.
  const done = target.deleted && target.redactedBy === target.sender ? 'ok-already-gone' : 'ok'
  let outcome: ModerationOutcome = 'deleted'
  try {
    if (!target.deleted || !(await auditEntryExists(field, value(done)))) await audit(done)
  } catch (auditErr) {
    console.error('[message-moderation] the message is deleted, but its audit entry could not be written', {
      unitId, roomId, eventId, userId, auditErr,
    })
    outcome = 'audit_owed'
  }
  // The files read before the redaction, which empties the content. They go also when the audit write fails:
  // a repeated deletion would find a message without files.
  if (target.files) await removeFiles(target.sender, target.files.map((file) => file.mxc), roomId)
  // Also for a poll that was deleted already: ends can be left from that deletion. No audit entry of their own.
  if (target.type === POLL_START) {
    await removePollEnds(
      roomId,
      () => withBotAdminRetry(roomId, () => mc.getPollEndIdsAsAdmin(roomId, eventId)),
      (end) => withBotAdminRetry(roomId, () => mc.redactEventAsAdmin(roomId, end)),
    )
  }
  return outcome
}
