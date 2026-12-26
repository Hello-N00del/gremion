// POST /api/messages/rooms/[roomId]/polls/[eventId]/end: end a poll. Only who created it may; an admin can
// delete the poll of somebody else, not end it. The end event goes out with the creator's own chat token and
// the answer is the ended poll.
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { pollEndContent } from '$lib/server/messages/polls/poll-content'
import { POLL_END } from '$lib/server/messages/polls/poll-events'
import { wakeAction } from '$lib/server/messages/poll-actions/state'
import { chatFailure, joinedPoll, pollCaller, refuse, resultAfterSending } from '$lib/server/messages/polls/poll-request'
import { buildPollResult } from '$lib/server/messages/polls/poll-result'
import { tallyPoll } from '$lib/server/messages/polls/poll-tally'

export const POST: RequestHandler = async (event) => {
  const caller = await pollCaller(event)
  if (caller instanceof Response) return caller
  const { userId, accessToken, mc } = caller
  const { roomId, eventId } = event.params
  if (!roomId || !eventId) return refuse(404, 'not_found')

  try {
    const data = await joinedPoll(caller, roomId, eventId)
    if (data instanceof Response) return data
    if (data.sender !== userId) return refuse(403, 'forbidden')
    // Ended already: nothing to send, the answer is its result.
    if (data.endedAt !== null) return json({ success: true, data: await buildPollResult(data, userId, roomId, eventId) })

    // The text of the end event needs the counts before the end exists. The third argument of tallyPoll makes
    // the result visible, also for a hidden poll, which is right because this call ends the poll. Only the
    // numbers are used, and only for this text. A vote that arrives between this read and the end event can
    // be missing in the text; the result counts it.
    const { answers } = tallyPoll(data, userId, true)
    await mc.sendPollEvent(accessToken, roomId, POLL_END, pollEndContent(eventId, data.poll, answers))
  } catch (err) {
    return chatFailure(err)
  }
  // A poll with an action is carried out as soon as it is over.
  await wakeAction(roomId, eventId)
  return resultAfterSending(caller, roomId, eventId)
}
