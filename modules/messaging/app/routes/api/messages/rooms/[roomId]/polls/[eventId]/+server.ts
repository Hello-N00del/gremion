// GET /api/messages/rooms/[roomId]/polls/[eventId]: the result of a poll, for who has joined the room. The
// answer holds no chat id, and names only for a poll whose creator chose to show who voted.
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { chatFailure, pollCaller, refuse } from '$lib/server/messages/polls/poll-request'
import { buildPollResult } from '$lib/server/messages/polls/poll-result'

export const GET: RequestHandler = async (event) => {
  const caller = await pollCaller(event)
  if (caller instanceof Response) return caller
  const { userId, accessToken, mc } = caller
  const { roomId, eventId } = event.params
  if (!roomId || !eventId) return refuse(404, 'not_found')

  try {
    // As the history route does; the same holds for an archived room.
    const joined = await mc.getJoinedRooms(accessToken)
    if (!joined.includes(roomId)) return refuse(403, 'forbidden')

    const data = await mc.getPoll(accessToken, roomId, eventId)
    if (!data) return refuse(404, 'not_found')
    const result = await buildPollResult(data, userId, roomId, eventId)
    return json({ success: true, data: result }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    return chatFailure(err)
  }
}
