import { error, json } from '@sveltejs/kit'
import type { RequestEvent, RequestHandler } from '@sveltejs/kit'
import { z } from 'zod'
import { getMessagesBackend, type MatrixClientPort } from '$lib/server/messages/backend'
import type { SessionUser } from '$lib/auth'
import { withSenderNames } from '$lib/server/messages/sender-names'
import { ownUserId } from '$lib/server/messages/own-user-id'
import { sendFailure, sendKey } from '$lib/server/messages/polls/poll-request'

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

async function getKeycloakJwt(event: RequestEvent): Promise<string> {
  const authHeader = event.request.headers.get('Authorization')
  if (authHeader?.startsWith('Bearer ')) return authHeader.slice(7)
  const session = await event.locals.auth()
  const accessToken = (session as unknown as { accessToken?: string })?.accessToken
  if (!accessToken) throw error(401, 'No Keycloak access token in session')
  return accessToken
}

async function getTokenForEvent(event: RequestEvent): Promise<{ mc: MatrixClientPort; matrixToken: string; user: SessionUser }> {
  const user = requireAuth(event)
  const mc = getMessagesBackend().matrix()
  const keycloakJwt = await getKeycloakJwt(event)
  const matrixToken = await mc.getMatrixToken(keycloakJwt)
  return { mc, matrixToken, user }
}

export const GET: RequestHandler = async (event) => {
  requireAuth(event)
  const { mc, matrixToken } = await getTokenForEvent(event)
  const roomId = event.params.roomId
  if (!roomId) throw error(400, 'Missing room ID')

  // Validate room membership
  const joinedRooms = await mc.getJoinedRooms(matrixToken)
  if (!joinedRooms.includes(roomId)) throw error(403, 'Not a member of this room')

  const from = event.url.searchParams.get('from') ?? undefined
  const { messages: raw, end } = await mc.getMessages(matrixToken, roomId, from)
  // The caller's chat id, from the token already held; without one nothing is marked as their own.
  const userId = await ownUserId(mc, matrixToken)
  // Marked before the senders are named: naming replaces the id of a sender who is unknown or removed.
  const marked = raw.map((message) => (userId && message.sender === userId ? { ...message, own: true } : message))
  // The client returns the Matrix id as the display name; name each sender from the tenant's
  // identity data (one lookup per sender, never throws).
  const messages = await withSenderNames(marked)

  return json({ success: true, data: { messages, end } })
}

const messageSchema = z.object({
  body: z.string().min(1).max(32768),
  // Made by the page for one message, and sent again with it: the message then stands in the room once.
  sendId: z.string().uuid().optional(),
  // The send id is new: there is nothing in the room to look for.
  firstTry: z.boolean().optional()
})

export const POST: RequestHandler = async (event) => {
  requireAuth(event)
  const { mc, matrixToken } = await getTokenForEvent(event)
  const roomId = event.params.roomId
  if (!roomId) throw error(400, 'Missing room ID')

  let body: unknown
  try {
    body = await event.request.json()
  } catch {
    throw error(400, 'Invalid JSON')
  }

  const result = messageSchema.safeParse(body)
  if (!result.success) {
    throw error(422, result.error.issues.map((i) => i.message).join(', '))
  }

  const content = { msgtype: 'm.text', body: result.data.body }
  const { sendId, firstTry } = result.data
  // Without a send id the call and its failures are as they were; a page opened before a release sends none.
  if (!sendId) {
    const eventId = await mc.sendMessage(matrixToken, roomId, content)
    return json({ success: true, data: { eventId } })
  }

  try {
    const eventId = await mc.sendMessage(matrixToken, roomId, content, sendKey(sendId, content), firstTry)
    return json({ success: true, data: { eventId } })
  } catch (err) {
    return sendFailure(err, 'a message')
  }
}
