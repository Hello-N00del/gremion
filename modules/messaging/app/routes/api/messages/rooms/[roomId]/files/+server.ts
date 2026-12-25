// POST /api/messages/rooms/[roomId]/files: one message with the uploaded files named by their receipts. Only
// receipts of the caller for this room are taken, so no address of a file comes from the page. The message goes
// out with the caller's own chat token, so the chat server decides who may write in the room. A double click, or a
// repeat after a lost answer, makes one message, also after a new chat token: the message carries a key of the
// send id, which is looked up before the send. Error answers are codes, never sentences.
import { createHash } from 'node:crypto'
import { json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { MAX_FILES, MAX_TEXT } from '$lib/components/messaging/attachment-rules'
import { isRefused } from '$lib/server/messages/admin/message-moderation'
import { fileContent } from '$lib/server/messages/files/file-content'
import { readReceipt } from '$lib/server/messages/files/file-receipt'
import { statusOf } from '$lib/server/messages/files/file-response'
import { isRateLimited, pollCaller, readBody, refuse } from '$lib/server/messages/polls/poll-request'

// The shape of a receipt: two parts of base64url with a dot between them, which no address has.
const RECEIPT = /^[\w-]+\.[\w-]+$/
const bodySchema = z.strictObject({
  receipts: z.array(z.string().max(4000).regex(RECEIPT)).min(1).max(MAX_FILES),
  text: z.string().trim().max(MAX_TEXT),
  sendId: z.string().uuid(),
  asFile: z.boolean(),
})

export const POST: RequestHandler = async (event) => {
  const caller = await pollCaller(event)
  if (caller instanceof Response) return caller
  const { userId, accessToken, mc } = caller
  const { roomId } = event.params
  if (!roomId) return refuse(404, 'not_found')
  const body = await readBody(event.request, bodySchema)
  if (!body) return refuse(400, 'invalid_request')

  const read = body.receipts.map((receipt) => readReceipt(receipt, roomId, userId))
  const valid = read.filter((receipt) => receipt !== null)
  if (valid.length < read.length) return refuse(403, 'forbidden')
  if (valid.some((receipt) => receipt.expired)) return refuse(410, 'upload_expired')
  const files = valid.map((receipt) => receipt.file)
  if (new Set(files.map((file) => file.mxc)).size < files.length) return refuse(400, 'invalid_request')
  // Only photos and videos, sent as such, go together into one message.
  const gallery = !body.asFile && files.every((file) => /^(?:image|video)\//.test(file.type))
  if (files.length > 1 && !gallery) return refuse(400, 'invalid_request')

  try {
    const content = fileContent(files, body.text, body.asFile)
    // The key of this message: the send id with what is sent. A repeat of the same message has the same key; another
    // text or file under an old send id is another message and is not swallowed.
    const key = createHash('sha256').update(`${body.sendId}\n${JSON.stringify(content)}`).digest('hex')
    const eventId = await mc.sendMessage(accessToken, roomId, content, key)
    return json({ success: true, data: { eventId } })
  } catch (err) {
    if (isRefused(err)) return refuse(403, 'forbidden')
    if (isRateLimited(err)) {
      const limited = refuse(429, 'rate_limited')
      limited.headers.set('Retry-After', '5')
      return limited
    }
    // The status alone: a message of the error can name the room, and the request holds names and a text.
    console.error('[messages] sending files failed', statusOf(err))
    return refuse(503, 'chat_unavailable')
  }
}
