// DELETE /api/messages/rooms/[roomId]/messages/[eventId] (issue 208). A caller deletes their own message with
// their own chat token; a council or IT admin deletes any message in a room of their customer, as the service
// account, with an audit entry. The client never says whose message it is: the event is read here. The files of
// a deleted message are removed from the chat server, and the end events of a deleted poll are redacted.
import { json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { getMessagesBackend, type MatrixClientPort } from '$lib/server/messages/backend'
import { getRoomArchiveMarker } from '$lib/server/messages/admin/room-admin'
import { deleteAsModerator, isMessageType, isRefused } from '$lib/server/messages/admin/message-moderation'
import { removeFiles } from '$lib/server/messages/files/remove-files'
import { removeAction } from '$lib/server/messages/poll-actions/state'
import { POLL_START } from '$lib/server/messages/polls/poll-events'
import { removePollEnds } from '$lib/server/messages/polls/remove-poll-ends'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

const bodySchema = z.object({ reason: z.string().max(200).optional() })

function refuse(status: number, code: string): Response {
  return json({ success: false, error: code }, { status })
}

function chatFailure(err: unknown): Response {
  if (isRefused(err)) return refuse(403, 'forbidden')
  console.error('[messages] deleting a message failed', err instanceof Error ? err.message : String(err))
  return refuse(503, 'chat_unavailable')
}

/** The optional body; null when it is not valid. */
async function readBody(request: Request): Promise<{ reason?: string | undefined } | null> {
  const text = await request.text()
  if (text.trim() === '') return {}
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = bodySchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

async function isArchived(roomId: string): Promise<boolean> {
  try {
    return (await getRoomArchiveMarker(roomId)) !== null
  } catch (err) {
    // The service account may not read the state of a room it is not in (a direct chat), and it archives
    // no such room. The redaction still goes out with the caller's own token, so the chat server decides.
    if (isRefused(err)) return false
    throw err
  }
}

export const DELETE: RequestHandler = async (event) => {
  const user = event.locals.user as SessionUser
  if (!user) return refuse(401, 'Unauthenticated')
  const { roomId, eventId } = event.params
  if (!roomId || !eventId) return refuse(404, 'not_found')
  const body = await readBody(event.request)
  if (!body) return refuse(400, 'invalid_request')
  const { reason } = body

  let userId: string
  let accessToken: string
  let mc: MatrixClientPort
  try {
    const backend = getMessagesBackend()
    const creds = await backend.resolveMatrixCreds(event)
    userId = creds.userId
    accessToken = creds.accessToken
    mc = backend.matrix()
  } catch (err) {
    // A refused chat sign-in is thrown with a sentence for the user; here it is a code like every other
    // answer. Not chatFailure: a 403 from the sign-in is not the "forbidden" of this route.
    console.error('[messages] no chat sign-in for a message deletion', err)
    return refuse(503, 'chat_unavailable')
  }
  if (!userId || !accessToken) return refuse(503, 'chat_unavailable')

  // What the caller can see: null both for no such event and for a refused read.
  let seen: Awaited<ReturnType<MatrixClientPort['getEvent']>> = null
  try {
    seen = await mc.getEvent(accessToken, roomId, eventId)
  } catch (err) {
    if (!isRefused(err)) return chatFailure(err)
  }
  if (seen && !isMessageType(seen.type)) return refuse(404, 'not_found')

  // Own message in an active room. The sender comparison keeps a member with a high power level from
  // deleting another person's message here, without an audit entry.
  const own = seen?.sender === userId
  if (own) {
    try {
      if (!(await isArchived(roomId))) {
        // A start or message that is deleted already is not redacted again, so that a repeated deletion
        // reaches what is left.
        if (!seen?.deleted) await mc.redactEvent(accessToken, roomId, eventId, reason)
        // The files read before the redaction, which empties the content.
        if (seen?.files) await removeFiles(seen.sender, seen.files.map((file) => file.mxc), roomId)
        // With the caller's own token: an end somebody else sent stays when they may not redact it.
        if (seen?.type === POLL_START) {
          await removePollEnds(
            roomId,
            () => mc.getPollEndIds(accessToken, roomId, eventId),
            (end) => mc.redactEvent(accessToken, roomId, end),
          )
          await removeAction(roomId, eventId)
        }
        return json({ success: true, data: null })
      }
    } catch (err) {
      return chatFailure(err)
    }
  }

  if (!hasRole(user.roles, Role.CouncilAdmin)) {
    if (!seen) return refuse(404, 'not_found')
    return refuse(403, own ? 'room_archived' : 'forbidden')
  }

  // Somebody else's message (or one that cannot be seen) goes only right after a sign-in.
  if (!own) {
    const again = requireRecentSignIn(event.locals)
    if (again) return again
  }

  try {
    const outcome = await deleteAsModerator({ roomId, eventId, seen, reason, userId: user.id })
    if (outcome === 'not_found') return refuse(404, 'not_found')
    // A poll with an action loses its waiting row. Also where the event was not seen: it may be one.
    if (!seen || seen.type === POLL_START) await removeAction(roomId, eventId)
    // The message is gone; only its audit entry is owed.
    if (outcome === 'audit_owed') return refuse(500, 'deleted_audit_owed')
    return json({ success: true, data: null })
  } catch (err) {
    return chatFailure(err)
  }
}
