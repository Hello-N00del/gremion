// PUT /api/messages/rooms/[roomId]/polls/[eventId]/vote: vote, change the vote or, with an empty list,
// withdraw it. The vote goes out with the caller's own chat token; the answer is the poll as it now stands.
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { pollResponseContent } from '$lib/server/messages/polls/poll-content'
import { POLL_RESPONSE } from '$lib/server/messages/polls/poll-events'
import { chatFailure, joinedPoll, pollCaller, readBody, refuse, resultAfterSending } from '$lib/server/messages/polls/poll-request'

const bodySchema = z.object({ answers: z.array(z.string()) })

export const PUT: RequestHandler = async (event) => {
  const caller = await pollCaller(event)
  if (caller instanceof Response) return caller
  const { roomId, eventId } = event.params
  if (!roomId || !eventId) return refuse(404, 'not_found')
  const body = await readBody(event.request, bodySchema)
  if (!body) return refuse(400, 'invalid_request')
  const { answers } = body

  try {
    const data = await joinedPoll(caller, roomId, eventId)
    if (data instanceof Response) return data
    if (data.endedAt !== null) return refuse(409, 'poll_ended')

    // Each answer of the poll at most once, and no more than the poll allows.
    const known = new Set(data.poll.answers.map((answer) => answer.id))
    const repeated = new Set(answers).size !== answers.length
    if (repeated || answers.length > data.poll.maxSelections || !answers.every((id) => known.has(id))) {
      return refuse(400, 'invalid_request')
    }

    await caller.mc.sendPollEvent(caller.accessToken, roomId, POLL_RESPONSE, pollResponseContent(eventId, answers))
  } catch (err) {
    return chatFailure(err)
  }
  return resultAfterSending(caller, roomId, eventId)
}
