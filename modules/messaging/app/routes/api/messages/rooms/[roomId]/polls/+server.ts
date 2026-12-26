// POST /api/messages/rooms/[roomId]/polls: create a poll. The start event goes out with the caller's own chat
// token, so the chat server decides who may write in the room. With a send id, a poll that is sent again after a
// lost answer stands in the room once, like a message with files.
import { json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import type { SessionUser } from '$lib/auth/types'
import { statusOf } from '$lib/server/messages/files/file-response'
import { planMeeting } from '$lib/server/messages/poll-actions/create'
import { pollStartContent } from '$lib/server/messages/polls/poll-content'
import { isPollEndDate, POLL_START } from '$lib/server/messages/polls/poll-events'
import { chatFailure, pollCaller, readBody, refuse, sendFailure, sendKey } from '$lib/server/messages/polls/poll-request'

// A question and an answer are one line of text each: composed (NFC), with every run of line breaks as one
// space, and with at least one character that can be seen.
const LINE_BREAKS = /[\n\v\f\r\u0085\u2028\u2029]+/
const VISIBLE = /[^\s\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/u
const oneLine = (value: string) =>
  value.normalize('NFC').split(LINE_BREAKS).map((part) => part.trim()).filter(Boolean).join(' ')
const text = (max: number) => z.string().transform(oneLine).pipe(z.string().max(max).regex(VISIBLE))
// What the result of a poll can do: enter the winning date into the calendar (poll-actions/create.ts).
const meeting = z.object({
  kind: z.literal('meeting'),
  title: text(200),
  place: z.string().transform(oneLine).pipe(z.string().max(200)).default(''),
  minutes: z.number().int().min(1).max(1440),
  starts: z.array(z.string().datetime({ offset: true })).min(2).max(20),
})
const bodySchema = z.object({
  question: text(300),
  // Without an action only: a date poll gets its answers from the server.
  answers: z.array(text(200)).min(2).max(20).refine((answers) => new Set(answers).size === answers.length).optional(),
  action: meeting.optional(),
  several: z.boolean().default(false),
  hidden: z.boolean().default(false),
  // Chosen here once; no route changes it later.
  showVoters: z.boolean().default(false),
  // When the poll ends by itself, in milliseconds since 1970; no route changes it later either. Checked in the
  // handler, which answers a bad one with a code of its own.
  endsAt: z.unknown().optional(),
  // Made by the page for one poll, and sent again with it.
  sendId: z.string().uuid().optional(),
  // The send id is new: there is nothing in the room to look for.
  firstTry: z.boolean().optional(),
}).refine((body) => (body.answers === undefined) !== (body.action === undefined))

export const POST: RequestHandler = async (event) => {
  const caller = await pollCaller(event)
  if (caller instanceof Response) return caller
  const { accessToken, mc } = caller
  const { roomId } = event.params
  if (!roomId) return refuse(404, 'not_found')
  const body = await readBody(event.request, bodySchema)
  if (!body) return refuse(400, 'invalid_request')
  // In the future and at most a year ahead, by the clock of the server.
  const { endsAt, action, answers = [], sendId, firstTry, ...poll } = body
  if (endsAt !== undefined && !isPollEndDate(endsAt, Date.now())) return refuse(400, 'invalid_end')

  // What a poll with an action is refused with tells who holds the room: only for somebody who is in it.
  if (action) {
    try {
      if (!(await mc.getJoinedRooms(accessToken)).includes(roomId)) return refuse(403, 'forbidden')
    } catch (err) {
      return chatFailure(err)
    }
  }
  // A poll with an action: checked before anything is sent; its row is written once the poll stands.
  const planned = action ? await planMeeting(event.locals.user as SessionUser, roomId, action, endsAt) : undefined
  if (planned instanceof Response) return planned

  try {
    const content = pollStartContent({ ...poll, answers: planned?.answers ?? answers, endsAt })
    // The key is of everything that is written: a proposal with another title or place is a new poll.
    const key = sendId ? sendKey(sendId, planned ? { ...content, plan: planned.plan } : content) : undefined
    const eventId = await mc.sendPollEvent(accessToken, roomId, POLL_START, content, key, firstTry)
    if (planned) {
      // A key can be answered with the event of an earlier try that was taken back: the chat server keeps the
      // transaction, and a deleted event has no content the look-up could tell it by. The poll is read whatever
      // the page says about first tries, before anything is written for it.
      if (key) {
        let sent: Awaited<ReturnType<typeof mc.getEvent>>
        try {
          sent = await mc.getEvent(accessToken, roomId, eventId)
          if (!sent) throw new Error('the poll that was sent is not found')
        } catch (err) {
          // Never the status of the chat server: the poll is sent, and a refusal would read as if nothing was.
          console.error('[messages] reading a poll that was sent failed', statusOf(err))
          return refuse(503, 'chat_unavailable')
        }
        // Nothing is sent in its place: under another transaction a later repeat could not find it.
        if (sent.deleted) return refuse(409, 'poll_deleted')
      }
      const failed = await planned.keep(eventId, () => mc.redactEvent(accessToken, roomId, eventId))
      if (failed) return failed
    }
    return json({ success: true, data: { eventId } })
  } catch (err) {
    return sendFailure(err, 'a poll')
  }
}
