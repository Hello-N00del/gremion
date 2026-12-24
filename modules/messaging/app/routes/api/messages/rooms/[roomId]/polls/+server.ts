// POST /api/messages/rooms/[roomId]/polls: create a poll. The start event goes out with the caller's own chat
// token, so the chat server decides who may write in the room.
import { json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { pollStartContent } from '$lib/server/messages/polls/poll-content'
import { POLL_START } from '$lib/server/messages/polls/poll-events'
import { chatFailure, pollCaller, readBody, refuse } from '$lib/server/messages/polls/poll-request'

// A question and an answer are one line of text each: composed (NFC), with every run of line breaks as one
// space, and with at least one character that can be seen.
const LINE_BREAKS = /[\n\v\f\r\u0085\u2028\u2029]+/
const VISIBLE = /[^\s\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/u
const oneLine = (value: string) =>
  value.normalize('NFC').split(LINE_BREAKS).map((part) => part.trim()).filter(Boolean).join(' ')
const text = (max: number) => z.string().transform(oneLine).pipe(z.string().max(max).regex(VISIBLE))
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
