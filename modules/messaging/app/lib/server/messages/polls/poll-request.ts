// What the poll routes share: who is calling, with their own chat token, the answer for each failure, and for
// the writing routes the poll they act on. The routes that send a message, a poll or files share the caller, the
// key of a send and the answer to a failed send with them. Error answers are codes, never sentences.
import { createHash } from 'node:crypto'
import { json, type RequestEvent } from '@sveltejs/kit'
import type { z } from 'zod'
import { getMessagesBackend, type MatrixClientPort } from '$lib/server/messages/backend'
import { isRefused } from '../admin/message-moderation'
import { statusOf } from '../files/file-response'
import type { PollData } from './poll-events'
import { buildPollResult } from './poll-result'
import type { PollResult } from './poll-tally'

export function refuse(status: number, code: string): Response {
  return json({ success: false, error: code }, { status })
}

/** Whether the chat server asked to wait: a status of 429 (the messages service) or the in-process client's
 *  "→ 429:", read like isRefused. */
function isRateLimited(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const status = (err as { status?: unknown }).status
  return typeof status === 'number' ? status === 429 : err.message.includes('→ 429:')
}

/** A refusal of the chat server is 403 forbidden, its rate limit 429 rate_limited, any other failure
 *  503 chat_unavailable. */
export function chatFailure(err: unknown): Response {
  if (isRefused(err)) return refuse(403, 'forbidden')
  if (isRateLimited(err)) return refuse(429, 'rate_limited')
  console.error('[messages] a poll request failed', err instanceof Error ? err.message : String(err))
  return refuse(503, 'chat_unavailable')
}

/** The key of one message or poll: the send id of the page with what is sent. A repeat of the same has the same
 *  key; another content under an old send id is another one and is not swallowed. */
export function sendKey(sendId: string, content: Record<string, unknown>): string {
  return createHash('sha256').update(`${sendId}\n${JSON.stringify(content)}`).digest('hex')
}

/** The answer when a send failed. The log gets the status alone: the error of the read of the earlier messages
 *  names the chat id, and it and the error of a send name the room. */
export function sendFailure(err: unknown, what: string): Response {
  if (isRefused(err)) return refuse(403, 'forbidden')
  if (isRateLimited(err)) {
    const limited = refuse(429, 'rate_limited')
    limited.headers.set('Retry-After', '5')
    return limited
  }
  console.error(`[messages] sending ${what} failed`, statusOf(err))
  return refuse(503, 'chat_unavailable')
}

type Caller = { userId: string; accessToken: string; mc: MatrixClientPort }

/** The signed-in caller with their chat id and token, or the answer to send instead. */
export async function pollCaller(event: RequestEvent): Promise<Caller | Response> {
  if (!event.locals.user) return refuse(401, 'Unauthenticated')
  try {
    const backend = getMessagesBackend()
    const { userId, accessToken } = await backend.resolveMatrixCreds(event)
    if (!userId || !accessToken) return refuse(503, 'chat_unavailable')
    return { userId, accessToken, mc: backend.matrix() }
  } catch (err) {
    // A refused chat sign-in is thrown with a sentence for the user. Not chatFailure: a 403 from the
    // sign-in is not the "forbidden" of these routes.
    console.error('[messages] no chat sign-in for a request', err)
    return refuse(503, 'chat_unavailable')
  }
}

/** The JSON body of a request as the schema reads it; null when it is no JSON or does not fit. */
export async function readBody<T>(request: Request, schema: z.ZodType<T>): Promise<T | null> {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return null
  }
  const parsed = schema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/** The poll a write acts on, for who has joined the room, or the answer to send instead. A failed read is
 *  thrown. */
export async function joinedPoll(caller: Caller, roomId: string, eventId: string): Promise<PollData | Response> {
  const joined = await caller.mc.getJoinedRooms(caller.accessToken)
  if (!joined.includes(roomId)) return refuse(403, 'forbidden')
  return (await caller.mc.getPoll(caller.accessToken, roomId, eventId)) ?? refuse(404, 'not_found')
}

/** The answer after an event was sent: the poll as it now stands. The event stands when this read fails, so
 *  the answer is then a success without a result. */
export async function resultAfterSending(caller: Caller, roomId: string, eventId: string): Promise<Response> {
  let result: PollResult | null = null
  try {
    const data = await caller.mc.getPoll(caller.accessToken, roomId, eventId)
    if (data) result = await buildPollResult(data, caller.userId, roomId, eventId)
  } catch (err) {
    console.error('[messages] reading a poll after a write failed', err instanceof Error ? err.message : String(err))
  }
  return json({ success: true, data: result })
}
