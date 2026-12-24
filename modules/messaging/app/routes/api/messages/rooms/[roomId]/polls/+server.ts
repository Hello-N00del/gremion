// POST /api/messages/rooms/[roomId]/polls: create a poll. The start event goes out with the caller's own chat
// token, so the chat server decides who may write in the room.
import { json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { pollStartContent } from '$lib/server/messages/polls/poll-content'
import { POLL_START } from '$lib/server/messages/polls/poll-events'
import { chatFailure, pollCaller, readBody, refuse } from '$lib/server/messages/polls/poll-request'

const text = (max: number) => z.string().trim().min(1).max(max)
const bodySchema = z.object({
  question: text(300),
  answers: z.array(text(200)).min(2).max(20).refine((answers) => new Set(answers).size === answers.length),
  several: z.boolean().default(false),
  hidden: z.boolean().default(false),
  // Chosen here once; no route changes it later.
  showVoters: z.boolean().default(false),
})

export const POST: RequestHandler = async (event) => {
  const caller = await pollCaller(event)
  if (caller instanceof Response) return caller
  const { accessToken, mc } = caller
  const { roomId } = event.params
  if (!roomId) return refuse(404, 'not_found')
  const body = await readBody(event.request, bodySchema)
  if (!body) return refuse(400, 'invalid_request')

  try {
    const eventId = await mc.sendPollEvent(accessToken, roomId, POLL_START, pollStartContent(body))
    return json({ success: true, data: { eventId } })
  } catch (err) {
    return chatFailure(err)
  }
}
