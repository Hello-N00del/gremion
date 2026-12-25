// The answer that hands a file of a chat message to the browser. Who may have it is decided before this; here
// are its headers and the parts of it. The file is passed on as it arrives from the chat server and is never
// held whole.
import type { MediaDownload } from '../backend/port'

// What the chat server says a file is, answered as that only when it is one of these; anything else, HTML and
// SVG among it, goes out as bytes to save. video/quicktime is what iPhones record.
const SAFE_DOWNLOAD_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif',
  'video/mp4', 'video/webm', 'video/quicktime',
  'audio/mpeg', 'audio/ogg', 'audio/mp4', 'audio/webm', 'audio/wav',
  'application/pdf', 'text/plain',
])

// A browser may keep a file but asks every time it wants it again, so that sign-in, membership of the room and
// the message are checked again: a file is not shown to who has left, and not after its message was deleted.
const CACHE_CONTROL = 'private, no-cache'
// The same for every file: the file behind one address does not change.
const ETAG = '"chat-file-1"'

/** The status of a failed chat-server call, for the log; without one the class of the error and, for a failed
 *  fetch, the network code. Never its message: it can name a room, an event, a person or a file. */
export function statusOf(err: unknown): number | string {
  const status = (err as { status?: unknown } | null)?.status
  if (typeof status === 'number') return status
  if (!(err instanceof Error)) return 'no status'
  const named = /(?:→ |failed: )(\d{3})/.exec(err.message)?.[1]
  if (named) return named
  const name = /^\w{1,40}$/.test(err.name) ? err.name : 'no status'
  const code = (err.cause as { code?: unknown } | undefined)?.code
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? `${name} ${code}` : name
}

/** The 304 for a browser that holds the file already; null when it does not. */
export function notModified(request: Request): Response | null {
  const held = (request.headers.get('If-None-Match') ?? '').split(',').map((tag) => tag.trim().replace(/^W\//, ''))
  if (!held.includes(ETAG)) return null
  return new Response(null, { status: 304, headers: { ETag: ETAG, 'Cache-Control': CACHE_CONTROL } })
}

/** The one part a Range header asks for, as first and last byte; 'outside' when the file has none of it; null
 *  for the whole file: no header, several parts, or one that cannot be read. */
function wantedPart(header: string | null, size: number): [number, number] | 'outside' | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header ?? '')
  if (!match) return null
  const [, first, last] = match
  if (!first) {
    if (!last) return null
    const length = Math.min(Number(last), size)
    return length === 0 ? 'outside' : [size - length, size - 1]
  }
  const start = Number(first)
  if (last && Number(last) < start) return null
  if (start >= size) return 'outside'
  return [start, last ? Math.min(Number(last), size - 1) : size - 1]
}

const discard = (stream: ReadableStream): void => {
  stream.cancel().catch(() => {})
}

/** The bytes from `start` to `end`, both included, of a stream. What comes before is read and dropped; after
 *  the last byte, and when the reader goes away, the source is cancelled. */
function cut(source: ReadableStream<Uint8Array>, start: number, end: number): ReadableStream<Uint8Array> {
  const reader = source.getReader()
  const stop = (reason?: unknown) => reader.cancel(reason).catch(() => {})
  // Where the next chunk of the source begins in the file.
  let offset = 0
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) throw new Error('The file ended early')
          const from = Math.max(start - offset, 0)
          const to = Math.min(end + 1 - offset, value.byteLength)
          offset += value.byteLength
          if (to > from) controller.enqueue(value.subarray(from, to))
          if (offset > end) {
            controller.close()
            await stop()
            return
          }
          if (to > from) return
        }
      },
      cancel: stop,
    },
    // Nothing is read ahead of the browser.
    { highWaterMark: 0 },
  )
}

export function fileResponse(request: Request, file: MediaDownload, name: string): Response {
  const { body, size } = file
  const type = file.contentType.split(';')[0]!.trim().toLowerCase()
  const encodedName = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  const headers = new Headers({
    'Content-Type': SAFE_DOWNLOAD_TYPES.has(type) ? type : 'application/octet-stream',
    // Always a download: pictures and players show the file all the same, and an opened address never
    // becomes a page.
    'Content-Disposition': `attachment; filename*=UTF-8''${encodedName}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': CACHE_CONTROL,
    ETag: ETAG,
  })
  if (size !== null) {
    headers.set('Accept-Ranges', 'bytes')
    headers.set('Content-Length', String(size))
  }
  if (request.method === 'HEAD') {
    discard(body)
    return new Response(null, { headers })
  }

  // Safari plays a video only from a server that can send parts of it, which the chat server cannot, so the
  // part is cut out here.
  const part = size === null ? null : wantedPart(request.headers.get('Range'), size)
  if (part === null) return new Response(body, { headers })
  if (part === 'outside') {
    discard(body)
    headers.set('Content-Range', `bytes */${size}`)
    headers.set('Content-Length', '0')
    return new Response(null, { status: 416, headers })
  }
  const [start, end] = part
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
  headers.set('Content-Length', String(end - start + 1))
  return new Response(cut(body, start, end), { status: 206, headers })
}
