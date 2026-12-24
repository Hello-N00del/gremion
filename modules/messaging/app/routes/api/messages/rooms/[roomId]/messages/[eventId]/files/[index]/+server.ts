// GET /api/messages/rooms/[roomId]/messages/[eventId]/files/[index]: one file of a message, for who has joined
// the room. The address names the message and the place in it, never a file of the chat server: the message is
// read with the caller's own token, so the chat server decides who may read it, and the address of the file is
// taken from there. A deleted message has no files. Error answers are codes, never sentences.
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { getMessagesBackend, type MatrixClientPort, type MessagesBackendPort } from '$lib/server/messages/backend'
import { isRefused } from '$lib/server/messages/admin/message-moderation'
import { fileResponse, notModified } from '$lib/server/messages/files/file-response'

function refuse(status: number, code: string): Response {
  return json({ success: false, error: code }, { status })
}

/** The status of a failed chat-server call, for the log. Not its message: it can name a room, an event, a
 *  person or a file. */
function statusOf(err: unknown): number | string {
  const status = (err as { status?: unknown } | null)?.status
  if (typeof status === 'number') return status
  return /(?:→ |failed: )(\d{3})/.exec(err instanceof Error ? err.message : '')?.[1] ?? 'no status'
}

export const GET: RequestHandler = async (event) => {
  if (!event.locals.user) return refuse(401, 'Unauthenticated')
  const { roomId, eventId, index = '' } = event.params
  if (!roomId || !eventId) return refuse(404, 'not_found')

  let backend: MessagesBackendPort
  let userId: string
  let accessToken: string
  try {
    backend = getMessagesBackend()
    const creds = await backend.resolveMatrixCreds(event)
    userId = creds.userId
    accessToken = creds.accessToken
  } catch (err) {
    // A refused chat sign-in is thrown with a sentence for the user; here it is a code like every other answer.
    console.error('[messages] no chat sign-in for a file', statusOf(err))
    return refuse(503, 'chat_unavailable')
  }
  if (!userId || !accessToken) return refuse(503, 'chat_unavailable')

  try {
    if (!(await backend.synapse().isRoomMember(roomId, userId))) return refuse(403, 'forbidden')
    // A message holds at most 20 files: 0 to 19.
    if (!/^1?\d$/.test(index)) return refuse(404, 'not_found')

    const mc = backend.matrix()
    let message: Awaited<ReturnType<MatrixClientPort['getEvent']>>
    try {
      message = await mc.getEvent(accessToken, roomId, eventId)
    } catch (err) {
      if (isRefused(err)) return refuse(403, 'forbidden')
      throw err
    }
    const file = message && !message.deleted && message.type === 'm.room.message' ? message.files?.[Number(index)] : undefined
    if (!file?.mxc) return refuse(404, 'not_found')

    const unchanged = notModified(event.request)
    if (unchanged) return unchanged
    const download = await mc.downloadMedia(file.mxc)
    if (!download) return refuse(404, 'file_gone')
    return fileResponse(event.request, download, file.name)
  } catch (err) {
    console.error('[messages] serving a file of a message failed', statusOf(err))
    return refuse(503, 'chat_unavailable')
  }
}
