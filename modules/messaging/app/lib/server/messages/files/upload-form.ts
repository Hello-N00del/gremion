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

/** The form in the body, read with the boundary its parts were counted by. Throws when it cannot be read. */
export function readUploadForm(body: ReadableStream<Uint8Array>, boundary: string): Promise<FormData> {
  const headers = { 'Content-Type': `multipart/form-data; boundary="${boundary}"` }
  return new Response(body.pipeThrough(limitParts(boundary)), { headers }).formData()
}
