// POST /api/messages/rooms/[roomId]/media: one file of a message to come, in the multipart field "file", with
// the optional fields width, height and claim. It is checked, stored in the chat server with the caller's own
// token and answered with a receipt, from which POST .../files builds the message. No address of the chat
// server is answered. DELETE { receipts } removes the files of uploads that were then not sent, while their
// receipts are valid. Error answers are codes, never sentences.
import { json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { MAX_FILE_BYTES, MAX_FILES } from '$lib/components/messaging/attachment-rules'
import { isRoomArchived } from '$lib/server/messages/admin/room-admin'
import { getMessagesBackend } from '$lib/server/messages/backend'
import { cleanFileName } from '$lib/server/messages/files/file-name'
import { readReceipt, signReceipt } from '$lib/server/messages/files/file-receipt'
import { statusOf } from '$lib/server/messages/files/file-response'
import { detectFileType } from '$lib/server/messages/files/file-type'
import { takeUploadPlace } from '$lib/server/messages/files/upload-budget'
import { removeFiles } from '$lib/server/messages/files/remove-files'
import { formBoundary, readUploadForm } from '$lib/server/messages/files/upload-form'
import { pollCaller, readBody, refuse } from '$lib/server/messages/polls/poll-request'
import { currentTenantId } from '$lib/server/tenant/context'

// The cap of the request: the file with its form around it. The body size guard holds the same figure.
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024 // 20 MiB

const discardSchema = z.object({ receipts: z.array(z.string()).min(1).max(MAX_FILES) }).strict()

/** A side of a picture as the page says it: a whole number from 1 to 20000. */
function side(value: FormDataEntryValue | null): number | undefined {
  const number = typeof value === 'string' && /^\d{1,5}$/.test(value) ? Number(value) : 0
  return number >= 1 && number <= 20000 ? number : undefined
}

export const POST: RequestHandler = async (event) => {
  const caller = await pollCaller(event)
  if (caller instanceof Response) return caller
  const { userId, accessToken, mc } = caller
  const { roomId } = event.params
  if (!roomId) return refuse(404, 'not_found')
  if (!(await getMessagesBackend().synapse().isRoomMember(roomId, userId))) return refuse(403, 'forbidden')

  const header = event.request.headers.get('Content-Length') ?? ''
  // Without an announced length the request counts as the largest.
  const length = /^\d+$/.test(header) ? Number(header) : MAX_UPLOAD_BYTES
  if (length > MAX_UPLOAD_BYTES) return refuse(413, 'file_too_large')

  const boundary = formBoundary(event.request.headers.get('Content-Type'))
  if (!boundary || !event.request.body) return refuse(400, 'invalid_request')

  // Before the body is read: the place stands for the memory the file takes.
  const release = takeUploadPlace(currentTenantId(), userId, length)
  if (!release) {
    const busy = refuse(503, 'busy')
    busy.headers.set('Retry-After', '2')
    return busy
  }
  try {
    let form: FormData | null
    try {
      form = await readUploadForm(event.request.body, boundary, length)
    } catch {
      return refuse(400, 'invalid_request')
    }
    if (!form) return refuse(408, 'upload_timeout')
    const file = form.get('file')
    if (!(file instanceof File)) return refuse(400, 'invalid_request')
    if (file.size === 0) return refuse(400, 'file_empty')
    if (file.size > MAX_FILE_BYTES) return refuse(413, 'file_too_large')

    const data = await file.arrayBuffer()
    const claim = form.get('claim')
    const type = detectFileType(new Uint8Array(data), file.name, typeof claim === 'string' ? claim : undefined)
    if (!type) return refuse(415, 'type_not_allowed')
    const name = cleanFileName(file.name, type)

    let mxc: string
    try {
      // Without its name: the name is in the message, and an address with a name in it would stand in logs.
      mxc = await mc.uploadMedia(accessToken, data, type, '')
    } catch (err) {
      // The daily amount of a person, which the chat server counts.
      if (err instanceof Error && err.message.includes('M_USER_LIMIT_EXCEEDED')) return refuse(429, 'upload_limit')
      console.error('[messages] an upload failed', statusOf(err))
      return refuse(503, 'chat_unavailable')
    }

    // Width and height are the only values taken from the page. They only reserve space on the screen.
    const [width, height] = [side(form.get('width')), side(form.get('height'))]
    const receipt = signReceipt({
      room: roomId,
      user: userId,
      mxc,
      name,
      type,
      size: file.size,
      ...(width && height ? { width, height } : {}),
    })
    return json({ success: true, data: { receipt, name, type, size: file.size } })
  } finally {
    release()
  }
}

export const DELETE: RequestHandler = async (event) => {
  const caller = await pollCaller(event)
  if (caller instanceof Response) return caller
  const { userId, accessToken, mc } = caller
  const { roomId } = event.params
  if (!roomId) return refuse(404, 'not_found')
  const body = await readBody(event.request, discardSchema)
  if (!body) return refuse(400, 'invalid_request')

  // A receipt proves that its file is the caller's own upload for this room.
  const read = body.receipts.map((receipt) => readReceipt(receipt, roomId, userId))
  const valid = read.filter((receipt) => receipt !== null)
  if (valid.length < read.length) return refuse(403, 'forbidden')
  // It removes the file for its 60 minutes only, as long as it can build a message. A message that holds the file
  // is then among the newest of the caller.
  if (valid.some((receipt) => receipt.expired)) return refuse(410, 'upload_expired')
  const mxcs = valid.map((receipt) => receipt.file.mxc)

  try {
    // Only an upload that was not sent is removed here: who has left the room, or an archived room, removes
    // nothing, and a file that a message holds goes only with the deletion of the message.
    // Asked with the caller's own token: a failed call is thrown here, while isRoomMember answers "no" to it.
    if (!(await mc.getJoinedRooms(accessToken)).includes(roomId)) return refuse(403, 'forbidden')
    if (await isRoomArchived(roomId)) return refuse(403, 'room_archived')
    if (await mc.holdsFile(accessToken, roomId, mxcs)) return refuse(409, 'file_sent')
  } catch (err) {
    console.error('[messages] removing uploads failed', statusOf(err))
    return refuse(503, 'chat_unavailable')
  }

  // One try: after a pause, a message may hold a file that none held when it was looked for.
  const failed = await removeFiles(userId, mxcs, roomId, { again: false })
  return json({ success: true, data: { failed } })
}
