// The multipart form of an upload. The parser makes an object of every part, however small, and reads other
// kinds of form as well, so the Content-Type is checked before the body is read, and the parts are counted and
// their headers measured before they are parsed.

// The upload has four fields: file, width, height and claim. The end of the form counts as one more.
const MAX_DELIMITERS = 10
// The most bytes the header of one part may have, counted from its delimiter to the blank line that ends it.
const MAX_HEADER_BYTES = 16 * 1024
const BLANK_LINE = Buffer.from('\r\n\r\n')

// The characters RFC 2046 allows in a boundary, without the space.
const FORM_TYPE = /^multipart\/form-data\s*;(?:.*;)?\s*boundary=("?)([\w'()+,./:=?-]{1,70})\1\s*(?:;|$)/i

/** The boundary a Content-Type names; null when it is not that of a multipart form. */
export function formBoundary(contentType: string | null): string | null {
  return FORM_TYPE.exec(contentType ?? '')?.[2] ?? null
}

/** Passes the body on while it counts the delimiters in it and measures the header behind each, and fails at
 *  its end when there are too many or one is too long. The rest of such a body is read and dropped: cancelling
 *  it would close the connection before the answer. */
function limitParts(boundary: string): TransformStream<Uint8Array, Uint8Array> {
  const delimiter = Buffer.from(`--${boundary}`)
  // The end of what was seen is kept, one byte short of a delimiter or of a blank line, for one that arrives in
  // two pieces.
  const keep = Math.max(delimiter.length, BLANK_LINE.length) - 1
  let tail = Buffer.alloc(0)
  let found = 0
  // Where the open header begins, counted in what is looked at now: below zero when it began before. null
  // between headers.
  let header: number | null = null
  let refused = ''

  /** Takes the next piece; false when the form is refused with it. */
  function measure(chunk: Uint8Array): boolean {
    const seen = Buffer.concat([tail, chunk])
    const starts: number[] = []
    // A delimiter that lies wholly in the kept end was counted with the piece before.
    let at = seen.indexOf(delimiter, Math.max(0, tail.length - delimiter.length + 1))
    while (at !== -1) {
      if (++found > MAX_DELIMITERS) {
        refused = 'too many parts'
        return false
      }
      starts.push(at + delimiter.length)
      at = seen.indexOf(delimiter, at + 1)
    }
    // A delimiter inside an open header does not begin it anew.
    let closed = 0
    for (;;) {
      if (header === null) {
        const start = starts.find((position) => position >= closed)
        if (start === undefined) break
        header = start
      }
      const end = seen.indexOf(BLANK_LINE, Math.max(header, 0))
      closed = end === -1 ? seen.length : end + BLANK_LINE.length
      if (closed - header > MAX_HEADER_BYTES) {
        refused = 'header too long'
        return false
      }
      if (end === -1) break
      header = null
    }
    const from = Math.max(0, seen.length - keep)
    if (header !== null) header -= from
    tail = seen.subarray(from)
    return true
  }

  return new TransformStream({
    transform(chunk, controller) {
      if (!refused && measure(chunk)) controller.enqueue(chunk)
    },
    flush() {
      if (refused) throw new Error(refused)
    },
  })
}

// How long the body of an upload may take to arrive: 120 seconds, and longer for one that needs more than that at
// 40 KB a second. The largest then has about 524 seconds, inside the 600 of the edge and the app server. The
// upload holds one of the few places until then, and so it may not stand still either: 60 seconds without a byte
// end it too.
const FORM_READ_MS = 120_000
const SLOWEST_BYTES_PER_MS = 40
const IDLE_MS = 60_000

/** The body until `late` aborts, which it also does itself when a piece is waited for and none arrives for
 *  IDLE_MS. The body then fails for its reader, which releases what was read, and the rest is read and dropped:
 *  cancelling it would close the connection before the answer. */
function until(body: ReadableStream<Uint8Array>, late: AbortController): ReadableStream<Uint8Array> {
  const { signal } = late
  const reader = body.getReader()
  const drain = async () => {
    while (!(await reader.read()).done);
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      signal.addEventListener('abort', () => {
        controller.error(signal.reason)
        // Nothing is left to tell when the connection ends while the rest arrives.
        drain().catch(() => {})
      })
    },
    async pull(controller) {
      // Only while a piece is waited for: the time the reader of this stream takes does not count.
      const idle = setTimeout(() => late.abort(), IDLE_MS)
      const { done, value } = await reader.read().finally(() => clearTimeout(idle))
      if (signal.aborted) return
      if (done) controller.close()
      else controller.enqueue(value)
    },
  })
}

/** The form in the body, read with the boundary its parts were counted by; null when the body took longer to
 *  arrive than the limit for its announced `length` in bytes, or stood still for too long. Throws when it cannot
 *  be read. */
export async function readUploadForm(
  body: ReadableStream<Uint8Array>,
  boundary: string,
  length: number,
): Promise<FormData | null> {
  const headers = { 'Content-Type': `multipart/form-data; boundary="${boundary}"` }
  const late = new AbortController()
  const timer = setTimeout(() => late.abort(), Math.max(FORM_READ_MS, length / SLOWEST_BYTES_PER_MS))
  try {
    return await new Response(until(body, late).pipeThrough(limitParts(boundary)), { headers }).formData()
  } catch (err) {
    if (late.signal.aborted) return null
    throw err
  } finally {
    clearTimeout(timer)
  }
}
