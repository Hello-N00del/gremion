// The multipart form of an upload. The parser makes an object of every part, however small, and reads other
// kinds of form as well, so the Content-Type is checked before the body is read and the parts are counted
// before they are parsed.

// The upload has four fields: file, width, height and claim. The end of the form counts as one more.
const MAX_DELIMITERS = 10

// The characters RFC 2046 allows in a boundary, without the space.
const FORM_TYPE = /^multipart\/form-data\s*;(?:.*;)?\s*boundary=("?)([\w'()+,./:=?-]{1,70})\1\s*(?:;|$)/i

/** The boundary a Content-Type names; null when it is not that of a multipart form. */
export function formBoundary(contentType: string | null): string | null {
  return FORM_TYPE.exec(contentType ?? '')?.[2] ?? null
}

/** Passes the body on while it counts the delimiters in it, and fails at its end when there are too many. The
 *  rest of such a body is read and dropped: cancelling it would close the connection before the answer. */
function limitParts(boundary: string): TransformStream<Uint8Array, Uint8Array> {
  const delimiter = Buffer.from(`--${boundary}`)
  let found = 0
  // The end of what was seen, one byte short of a delimiter, for one that arrives in two pieces.
  let tail = Buffer.alloc(0)
  return new TransformStream({
    transform(chunk, controller) {
      if (found > MAX_DELIMITERS) return
      const seen = Buffer.concat([tail, chunk])
      let at = seen.indexOf(delimiter)
      while (at !== -1 && ++found <= MAX_DELIMITERS) at = seen.indexOf(delimiter, at + 1)
      tail = seen.subarray(1 - delimiter.length)
      if (found <= MAX_DELIMITERS) controller.enqueue(chunk)
    },
    flush() {
      if (found > MAX_DELIMITERS) throw new Error('too many parts')
    },
  })
}

// How long the body of an upload may take to arrive. The upload holds one of the few places until then.
const FORM_READ_MS = 120_000

/** The body until `signal` aborts. It then fails for its reader, which releases what was read, and the rest is
 *  read and dropped: cancelling it would close the connection before the answer. */
function until(body: ReadableStream<Uint8Array>, signal: AbortSignal): ReadableStream<Uint8Array> {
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
      const { done, value } = await reader.read()
      if (signal.aborted) return
      if (done) controller.close()
      else controller.enqueue(value)
    },
  })
}

/** The form in the body, read with the boundary its parts were counted by; null when the body took longer to
 *  arrive than the limit. Throws when it cannot be read. */
export async function readUploadForm(body: ReadableStream<Uint8Array>, boundary: string): Promise<FormData | null> {
  const headers = { 'Content-Type': `multipart/form-data; boundary="${boundary}"` }
  const late = new AbortController()
  const timer = setTimeout(() => late.abort(), FORM_READ_MS)
  try {
    return await new Response(until(body, late.signal).pipeThrough(limitParts(boundary)), { headers }).formData()
  } catch (err) {
    if (late.signal.aborted) return null
    throw err
  } finally {
    clearTimeout(timer)
  }
}
