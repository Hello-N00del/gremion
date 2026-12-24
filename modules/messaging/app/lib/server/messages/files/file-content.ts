// The content of the message that holds uploaded files, built from their receipts. parseFiles of file-events.ts
// reads it back.
import type { FileReceipt } from './file-receipt'
import { FILE_KINDS } from './file-type'

// Our own key for a message with several files: { text, items }.
const GROUP = 'org.gremion.message.files'

/** The standard fields of one file. Sent as a file, everything but sound is a file to download. */
function fields(file: FileReceipt, asFile: boolean) {
  const own = FILE_KINDS.get(file.type)?.msgtype ?? 'm.file'
  return {
    msgtype: asFile && own !== 'm.audio' ? 'm.file' : own,
    url: file.mxc,
    filename: file.name,
    info: { mimetype: file.type, size: file.size, w: file.width, h: file.height }
  }
}

/** One file is a message in the standard form: its body is the text or, without one, the name. Several are one
 *  message that another chat app shows as the first file, with the text and every name in its body. */
export function fileContent(files: FileReceipt[], text: string, asFile: boolean): Record<string, unknown> {
  const items = files.map((file) => fields(file, asFile))
  const first = items[0]!
  // With a body that is the name, the message has no text.
  if (items.length === 1) return { ...first, body: text || first.filename }
  const body = [text, ...items.map((item) => item.filename)].filter(Boolean).join('\n')
  return { ...first, body, [GROUP]: { text, items } }
}
