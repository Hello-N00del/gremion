// The answer that hands a file of a message to the browser: its headers, the parts of it, and the stream it
// is cut from.
import { describe, expect, it, vi } from 'vitest'
import { fileResponse, notModified, statusOf } from './file-response'

const BYTES = new TextEncoder().encode('0123456789')

/** The stream of the chat server: the given chunks, and whether it was cancelled. */
function source(chunks: Uint8Array[] = [BYTES.slice(0, 3), BYTES.slice(3, 4), BYTES.slice(4, 8), BYTES.slice(8)]) {
  const state = { pulled: 0, cancelled: vi.fn() }
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = chunks[state.pulled]
        state.pulled += 1
        if (chunk) controller.enqueue(chunk)
        else controller.close()
      },
      cancel: state.cancelled,
    },
    { highWaterMark: 0 },
  )
  return { body, state }
}

const request = (headers: Record<string, string> = {}, method = 'GET') =>
  new Request('http://localhost/api/x', { headers, method })

function answer(
  over: { name?: string; contentType?: string; size?: number | null; range?: string; method?: string } = {},
  from = source(),
) {
  const { name = 'photo.jpg', contentType = 'image/jpeg', size = BYTES.length, range, method } = over
  return fileResponse(request(range === undefined ? {} : { Range: range }, method), { body: from.body, size, contentType }, name)
}

const text = async (res: Response) => new TextDecoder().decode(await res.arrayBuffer())

describe('fileResponse: headers', () => {
  it('serves the whole file as a download that never becomes a page', async () => {
    const res = answer()

    expect(res.status).toBe(200)
    expect(Object.fromEntries(res.headers)).toEqual({
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-cache',
      'content-disposition': "attachment; filename*=UTF-8''photo.jpg",
      'content-length': '10',
      'content-security-policy': "sandbox; default-src 'none'",
      'content-type': 'image/jpeg',
      'cross-origin-resource-policy': 'same-origin',
      etag: expect.stringMatching(/^"[a-z0-9-]+"$/),
      'x-content-type-options': 'nosniff',
    })
    expect(await text(res)).toBe('0123456789')
  })

  it.each([
    'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'video/mp4', 'video/webm',
    'video/quicktime', 'audio/mpeg', 'audio/ogg', 'audio/mp4', 'audio/webm', 'audio/wav', 'application/pdf',
    'text/plain',
  ])('keeps the type %s', (type) => {
    expect(answer({ contentType: type }).headers.get('Content-Type')).toBe(type)
  })

  it.each([
    ['text/html', 'application/octet-stream'],
    ['image/svg+xml', 'application/octet-stream'],
    ['application/xhtml+xml', 'application/octet-stream'],
    ['text/javascript', 'application/octet-stream'],
    ['', 'application/octet-stream'],
    ['IMAGE/PNG', 'image/png'],
    ['text/plain; charset=utf-8', 'text/plain'],
    ['text/html; x=image/png', 'application/octet-stream'],
  ])('answers %s from the chat server as %s', (type, expected) => {
    expect(answer({ contentType: type }).headers.get('Content-Type')).toBe(expected)
  })

  it.each([
    ['quotes and umlauts', 'Über "uns".pdf', '%C3%9Cber%20%22uns%22.pdf'],
    ['characters the extended form may not hold', "it's (1)*.txt", 'it%27s%20%281%29%2A.txt'],
    ['a semicolon and a percent sign', 'a;b=100%.txt', 'a%3Bb%3D100%25.txt'],
    ['an emoji', '🎉.png', '%F0%9F%8E%89.png'],
  ])('names a file with %s', (_name, name, encoded) => {
    expect(answer({ name }).headers.get('Content-Disposition')).toBe(`attachment; filename*=UTF-8''${encoded}`)
  })

  it('without a known size it names no length and takes no parts', async () => {
    const res = answer({ size: null, range: 'bytes=0-1' })

    expect([res.status, res.headers.get('Content-Length'), res.headers.get('Accept-Ranges')]).toEqual([200, null, null])
    expect(await text(res)).toBe('0123456789')
  })

  it('a HEAD request gets the headers and no stream is left open', () => {
    const from = source()

    const res = answer({ method: 'HEAD' }, from)

    expect([res.status, res.body, res.headers.get('Content-Length')]).toEqual([200, null, '10'])
    expect(from.state.cancelled).toHaveBeenCalledTimes(1)
  })
})

describe('fileResponse: parts of a file', () => {
  it.each([
    ['bytes=0-0', '0', 'bytes 0-0/10'],
    ['bytes=9-9', '9', 'bytes 9-9/10'],
    ['bytes=2-8', '2345678', 'bytes 2-8/10'],
    ['bytes=3-3', '3', 'bytes 3-3/10'],
    ['bytes=0-9', '0123456789', 'bytes 0-9/10'],
    ['bytes=4-', '456789', 'bytes 4-9/10'],
    ['bytes=-3', '789', 'bytes 7-9/10'],
    ['bytes=-100', '0123456789', 'bytes 0-9/10'],
    ['bytes=8-100', '89', 'bytes 8-9/10'],
    ['Bytes=1-2', '12', 'bytes 1-2/10'],
  ])('%s gives 206 with that part', async (range, part, contentRange) => {
    const res = answer({ range })

    expect([res.status, res.headers.get('Content-Range'), res.headers.get('Content-Length')]).toEqual([
      206,
      contentRange,
      String(part.length),
    ])
    expect([res.headers.get('Content-Type'), res.headers.get('Accept-Ranges')]).toEqual(['image/jpeg', 'bytes'])
    expect(await text(res)).toBe(part)
  })

  it.each(['bytes=10-', 'bytes=10-12', 'bytes=-0', 'bytes=99999999999999999999-'])('%s lies outside: 416', async (range) => {
    const from = source()

    const res = answer({ range }, from)

    expect([res.status, res.headers.get('Content-Range'), await text(res)]).toEqual([416, 'bytes */10', ''])
    expect(from.state.cancelled).toHaveBeenCalledTimes(1)
  })

  it('any part of an empty file lies outside', () => {
    expect(answer({ size: 0, range: 'bytes=0-' }, source([])).status).toBe(416)
  })

  it.each([
    'bytes=0-1,4-5', 'bytes=5-2', 'bytes=-', 'bytes=a-b', 'bytes=1', 'items=0-1', 'bytes=0-1x', 'bytes= 0 - 1', '',
  ])('%j gives the whole file', async (range) => {
    const res = answer({ range })

    expect([res.status, res.headers.get('Content-Range')]).toEqual([200, null])
    expect(await text(res)).toBe('0123456789')
  })

  it('reads no further than the part and then cancels the source', async () => {
    const from = source()

    expect(await text(answer({ range: 'bytes=2-3' }, from))).toBe('23')

    expect(from.state.pulled).toBe(2)
    expect(from.state.cancelled).toHaveBeenCalledTimes(1)
  })

  it('reads the source only as far as the browser takes the part', async () => {
    const from = source()
    const res = answer({ range: 'bytes=5-' }, from)

    expect(from.state.pulled).toBe(0)

    const reader = res.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('567')
    expect(from.state.pulled).toBe(3)
  })

  it('cancels the source when the browser goes away', async () => {
    const from = source()
    const reader = answer({ range: 'bytes=0-9' }, from).body!.getReader()
    await reader.read()

    await reader.cancel()

    expect(from.state.cancelled).toHaveBeenCalledTimes(1)
  })

  it('cancels the source when the browser goes away from the whole file', async () => {
    const from = source()
    const reader = answer({}, from).body!.getReader()
    await reader.read()

    await reader.cancel()

    expect(from.state.cancelled).toHaveBeenCalledTimes(1)
  })

  it('a source that ends before the part is complete is an error, not a shorter part', async () => {
    const res = answer({ range: 'bytes=0-9' }, source([BYTES.slice(0, 4)]))

    await expect(res.arrayBuffer()).rejects.toThrow('ended early')
  })

  it('a failing source is an error', async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('connection lost'))
      },
    })
    const res = fileResponse(request({ Range: 'bytes=0-1' }), { body, size: 10, contentType: 'video/mp4' }, 'a.mp4')

    await expect(res.arrayBuffer()).rejects.toThrow('connection lost')
  })
})

describe('notModified', () => {
  const tag = () => answer().headers.get('ETag')!

  it.each([
    ['our tag', (t: string) => t],
    ['our tag marked as weak', (t: string) => `W/${t}`],
    ['a list that holds our tag', (t: string) => `"other", ${t}`],
  ])('answers 304 with the tag and the cache rule to %s', (_name, header) => {
    const res = notModified(request({ 'If-None-Match': header(tag()) }))!

    expect([res.status, res.headers.get('ETag'), res.headers.get('Cache-Control'), res.body]).toEqual([
      304,
      tag(),
      'private, no-cache',
      null,
    ])
  })

  it.each([
    ['no header', {}],
    ['another tag', { 'If-None-Match': '"other"' }],
    ['a part of our tag', { 'If-None-Match': 'file' }],
  ])('is null for %s', (_name, headers: Record<string, string>) => {
    expect(notModified(request(headers))).toBeNull()
  })
})

describe('what of a failed chat-server call goes into the log', () => {
  const WORDS = 'Anna in !room1:matrix.test sent budget.pdf'

  /** A failed fetch as Node throws it: the network code stands on the cause. */
  const fetchFailed = (code: unknown) => new TypeError('fetch failed', { cause: Object.assign(new Error(WORDS), { code }) })

  it.each<[what: string, error: unknown, logged: number | string]>([
    ['the status of the error', Object.assign(new Error(WORDS), { status: 502 }), 502],
    ['the status named in the message', new Error('Synapse GET /x → 500'), '500'],
    ['the class of an error without a status', new Error(WORDS), 'Error'],
    ['the class of a mistake in the code', new TypeError(WORDS), 'TypeError'],
    ['the network code of a failed fetch', fetchFailed('ECONNREFUSED'), 'TypeError ECONNREFUSED'],
    ['the class alone when the code is no network code', fetchFailed(WORDS), 'TypeError'],
    ['the class alone when the code is no text', fetchFailed(7), 'TypeError'],
    ['nothing of a name that is no class name', Object.assign(new Error(WORDS), { name: WORDS }), 'no status'],
    ['nothing of what is no error', WORDS, 'no status'],
  ])('is %s', (_what, error, logged) => {
    expect(statusOf(error)).toBe(logged)
  })
})
