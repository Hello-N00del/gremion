// What the poll routes share: who is calling, with their own chat token, and the answer for each failure.
// Error answers are codes, never sentences.
import { json, type RequestEvent } from '@sveltejs/kit'
import { getMessagesBackend, type MatrixClientPort } from '$lib/server/messages/backend'
import { isRefused } from '../admin/message-moderation'

export function refuse(status: number, code: string): Response {
  return json({ success: false, error: code }, { status })
}

/** A refusal of the chat server is 403 forbidden, any other failure 503 chat_unavailable. */
export function chatFailure(err: unknown): Response {
  if (isRefused(err)) return refuse(403, 'forbidden')
  console.error('[messages] a poll request failed', err instanceof Error ? err.message : String(err))
  return refuse(503, 'chat_unavailable')
}

/** The signed-in caller with their chat id and token, or the answer to send instead. */
export async function pollCaller(
  event: RequestEvent,
): Promise<{ userId: string; accessToken: string; mc: MatrixClientPort } | Response> {
  if (!event.locals.user) return refuse(401, 'Unauthenticated')
  try {
    const backend = getMessagesBackend()
    const { userId, accessToken } = await backend.resolveMatrixCreds(event)
    if (!userId || !accessToken) return refuse(503, 'chat_unavailable')
    return { userId, accessToken, mc: backend.matrix() }
  } catch (err) {
    // A refused chat sign-in is thrown with a sentence for the user. Not chatFailure: a 403 from the
    // sign-in is not the "forbidden" of these routes.
    console.error('[messages] no chat sign-in for a poll request', err)
    return refuse(503, 'chat_unavailable')
  }
}
