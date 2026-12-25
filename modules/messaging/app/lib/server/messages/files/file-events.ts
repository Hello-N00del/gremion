// Files in the chat: which messages have photos, videos, sound or other files, and what is read of each. The
// app and the messages service each hold this file, byte for byte the same, so it imports nothing.
//
// A message holds either one file in the standard form of Matrix, or a group under a key of our own with the
// first file also in the standard fields, so that another chat app shows it. All of the content is chosen by
// whoever wrote the message: nothing in it is taken on trust, and reading it never fails.

// Our own key in the content of a message with several files: { text, items }.
const GROUP = 'org.gremion.message.files'
const MAX_FILES = 20
const MAX_NAME = 200
const MAX_TYPE = 127
const MAX_SIDE = 20000
const UNKNOWN_TYPE = 'application/octet-stream'

/** A file of a message as the page gets it. Its address in the chat server does not leave the server. */
export interface MessageFile {
  name: string
  type: string
  /** How the conversation shows it; "unavailable" has no address that can be read. */
  view: 'image' | 'video' | 'audio' | 'download' | 'unavailable'
  size?: number
  width?: number
  height?: number
}

/** A file as read from a message, with its address in the chat server. */
export interface StoredFile extends MessageFile {
  mxc: string | null
}

// The msgtypes that carry a file, and what each may show in the conversation. Both the msgtype and the type of
// the file have to agree: a picture sent as a file is a download, and so is everything not listed here.
const SHOWN = new Map<unknown, { view: MessageFile['view']; types: string[] }>([
  ['m.image', { view: 'image', types: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'] }],
  ['m.video', { view: 'video', types: ['video/mp4', 'video/webm', 'video/quicktime'] }],
  ['m.audio', { view: 'audio', types: ['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/webm', 'audio/wav'] }],
  ['m.file', { view: 'download', types: [] }]
])

// An mxc address of a server name and a media id. The server name starts with a letter, a digit or a bracket,
// so that it is never a path step such as ".."; the media id has no dot, slash or escape.
const ADDRESS = /^mxc:\/\/(?:\[[0-9a-f:.]+\]|[a-z0-9][a-z0-9.-]*)(?::\d{1,5})?\/[a-z0-9_-]+$/i
const TYPE = /^[a-z0-9][a-z0-9.+_-]*\/[a-z0-9][a-z0-9.+_-]*$/
// Control characters, halves of a surrogate pair, line separators and the characters that change the writing
// direction.
const UNWANTED = /[\p{Cc}\p{Cs}\u2028\u2029\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu

type Fields = Record<string, unknown>

const fields = (value: unknown): Fields => (typeof value === 'object' && value !== null ? (value as Fields) : {})
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const whole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

/** A name that is safe to show and to save under; never empty. */
function cleanName(raw: string): string {
  const kept = raw.replace(UNWANTED, '').replace(/[/\\]/g, '_')
  return kept.trim() === '' ? 'file' : Array.from(kept).slice(0, MAX_NAME).join('')
}

/** The mimetype without its parameters, in lower case. */
function cleanType(raw: unknown): string {
  const type = text(raw).split(';')[0]!.trim().toLowerCase()
  return type.length <= MAX_TYPE && TYPE.test(type) ? type : UNKNOWN_TYPE
}

function readFile(msgtype: unknown, url: unknown, info: unknown, name: string): StoredFile {
  const { mimetype, size, w, h } = fields(info)
  const mxc = typeof url === 'string' && ADDRESS.test(url) ? url : null
  const type = cleanType(mimetype)
  const shown = SHOWN.get(msgtype)
  const view = mxc === null ? 'unavailable' : shown?.types.includes(type) ? shown.view : 'download'
  return {
    mxc,
    name: cleanName(name),
    type,
    view,
    ...(whole(size, 0, Number.MAX_SAFE_INTEGER) ? { size } : {}),
    ...(whole(w, 1, MAX_SIDE) && whole(h, 1, MAX_SIDE) ? { width: w, height: h } : {})
  }
}

/** The files in the content of an m.room.message and the text that goes with them; null when it has none.
 *  The place of a file in the list is part of its address, so an item that cannot be read keeps its place. */
export function parseFiles(content: unknown): { text: string; files: StoredFile[] } | null {
  const message = fields(content)

  const group = fields(message[GROUP])
  if (Array.isArray(group.items) && group.items.length > 0) {
    return {
      text: text(group.text),
      files: group.items.slice(0, MAX_FILES).map((entry) => {
        const { msgtype, url, filename, info } = fields(entry)
        return readFile(msgtype, url, info, text(filename))
      })
    }
  }

  const { msgtype, url, info, body, filename } = message
  if (!SHOWN.has(msgtype)) return null
  // With a filename of its own the body is a text about the file, else it is the name.
  const named = text(filename)
  return {
    text: named !== '' && text(body) !== named ? text(body) : '',
    files: [readFile(msgtype, url, info, named || text(body))]
  }
}
