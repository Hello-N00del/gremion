// @vitest-environment node
// POST /api/messages/rooms/[roomId]/media: one file, checked, stored in the chat server and answered with a
// receipt. DELETE takes such receipts back and removes their files. The chat server is a mocked backend and a
// mocked admin client; the files, the form and the receipts are real ones.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const chat = vi.hoisted(() => ({
  uploadMedia: vi.fn(),
  resolveMatrixCreds: vi.fn(),
  isRoomMember: vi.fn(),
  removeFilesOf: vi.fn(),
  isRoomArchived: vi.fn(),
  holdsFile: vi.fn(),
  getJoinedRooms: vi.fn(),
}))
vi.mock('$lib/server/messages/admin/room-admin', () => ({ isRoomArchived: chat.isRoomArchived }))
vi.mock('$lib/server/messages/synapse-admin', () => ({
  getSynapseAdmin: () => ({ removeFilesOf: chat.removeFilesOf }),
}))
vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    matrix: () => ({ uploadMedia: chat.uploadMedia, holdsFile: chat.holdsFile, getJoinedRooms: chat.getJoinedRooms }),
    resolveMatrixCreds: chat.resolveMatrixCreds,
    synapse: () => ({ isRoomMember: chat.isRoomMember }),
  }),
}))
const tenant = vi.hoisted(() => ({ id: 'default' }))
vi.mock('$lib/server/tenant/context', () => ({ currentTenantId: () => tenant.id }))

import { MAX_FILE_BYTES } from '$lib/components/messaging/attachment-rules'
import { readReceipt, signReceipt } from '$lib/server/messages/files/file-receipt'
import { DELETE, POST } from './+server'

const ROOM = '!room1:matrix.test'
const ANNA = '@anna:matrix.test'
const REQUEST_CAP = 20 * 1024 * 1024

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]
const WEBM = [0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d, 0]

const png = (name = 'pic.png', type = 'image/png') => new File([new Uint8Array(PNG)], name, { type })
/** A PNG of exactly `size` bytes. */
function pngOf(size: number): File {
  const bytes = new Uint8Array(size)
  bytes.set(PNG)
  return new File([bytes], 'large.png', { type: 'image/png' })
}

interface Sent {
  file?: File | string
  fields?: Record<string, string>
  length?: string | null
  user?: string | null
  /** A Content-Type and a body in place of the form. */
  raw?: { type: string | null; body: string }
  /** The connection ends while the body is read. */
  aborted?: boolean
  /** How many bytes of the body arrive at once. */
  chunk?: number
  /** Each such piece arrives a second after the one before it. */
  paced?: boolean
}

/** A real request, as a browser sends it; `read` is called when the first bytes of its body are asked for. */
async function request(sent: Sent) {
  const form = new FormData()
  if (sent.file !== undefined) form.set('file', sent.file)
  for (const [name, value] of Object.entries(sent.fields ?? {})) form.set(name, value)
  const whole = new Response(sent.raw ? sent.raw.body : form)
  const type = sent.raw ? sent.raw.type : whole.headers.get('content-type')
  const bytes = new Uint8Array(await whole.arrayBuffer())

  const headers = new Headers()
  if (type !== null) headers.set('content-type', type)
  if (sent.length) headers.set('content-length', sent.length === 'exact' ? String(bytes.length) : sent.length)
  const chunk = sent.chunk ?? 65536
  let at = 0
  const read = vi.fn(async (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (sent.paced) await new Promise((second) => setTimeout(second, 1000))
    if (sent.aborted) return controller.error(new Error('aborted'))
    controller.enqueue(bytes.slice(at, (at += chunk)))
    if (at >= bytes.length) controller.close()
  })
  const body = new ReadableStream<Uint8Array>({ pull: read }, { highWaterMark: 0 })
  const init = { method: 'POST', headers, body, duplex: 'half' }
  const user = sent.user === null ? null : { id: sent.user ?? 'anna' }
  const event = { locals: { user }, params: { roomId: ROOM }, request: new Request('http://localhost/', init) }
  return { read, event }
}

async function upload(sent: Sent) {
  const { read, event } = await request(sent)
  const response = await POST(event as never)
  const body = (await response.json()) as { success: boolean; error?: string; data?: Record<string, unknown> }
  return { status: response.status, body, read, response }
}

const failed = (code: string) => ({ success: false, error: code })

/** `count` uploads that stay running until `finish` is called, each of its own person unless one is given. */
async function hold(count: number, sent: (at: number) => Sent) {
  const waiting: ((mxc: string) => void)[] = []
  chat.uploadMedia.mockImplementation(() => new Promise<string>((done) => waiting.push(done)))
  const running = Array.from({ length: count }, (_, at) => upload(sent(at)))
  await vi.waitFor(() => expect(waiting).toHaveLength(count))
  return async () => {
    chat.uploadMedia.mockResolvedValue('mxc://matrix.test/abc123')
    for (const done of waiting) done('mxc://matrix.test/held')
    await Promise.all(running)
  }
}

/** The chat id follows the signed-in person, so that two people have two budgets. */
beforeEach(() => {
  tenant.id = 'default'
  vi.stubEnv('AUTH_SECRET', 'test-secret')
  chat.uploadMedia.mockReset().mockResolvedValue('mxc://matrix.test/abc123')
  chat.resolveMatrixCreds
    .mockReset()
    .mockImplementation(async (event: { locals: { user: { id: string } } }) => ({
      userId: `@${event.locals.user.id}:matrix.test`,
      accessToken: 'mx-token',
    }))
  chat.isRoomMember.mockReset().mockResolvedValue(true)
  chat.removeFilesOf.mockReset().mockResolvedValue(0)
  chat.isRoomArchived.mockReset().mockResolvedValue(false)
  chat.holdsFile.mockReset().mockResolvedValue(false)
  chat.getJoinedRooms.mockReset().mockResolvedValue([ROOM])
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('an accepted upload', () => {
  it('answers a receipt for this room and this person, with no address in the clear', async () => {
    const { status, body } = await upload({ file: png('Foto März.png'), fields: { width: '640', height: '480' } })

    expect(status).toBe(200)
    expect(body).toEqual({
      success: true,
      data: { receipt: expect.any(String), name: 'Foto März.png', type: 'image/png', size: PNG.length },
    })
    expect(JSON.stringify(body)).not.toContain('mxc:')
    expect(readReceipt(body.data!.receipt as string, ROOM, ANNA)).toEqual({
      file: {
        room: ROOM,
        user: ANNA,
        mxc: 'mxc://matrix.test/abc123',
        name: 'Foto März.png',
        type: 'image/png',
        size: PNG.length,
        width: 640,
        height: 480,
        expires: expect.any(Number),
      },
      expired: false,
    })
  })

  it('goes to the chat server with the token of the person, the type of the bytes and without a name', async () => {
    await upload({ file: png('secret-name.png', 'text/html') })

    expect(chat.uploadMedia).toHaveBeenCalledOnce()
    const [token, data, type, name] = chat.uploadMedia.mock.calls[0]!
    expect([token, type, name]).toEqual(['mx-token', 'image/png', ''])
    expect([...new Uint8Array(data as ArrayBuffer)]).toEqual(PNG)
  })

  it('cleans the name and gives it the ending of its type', async () => {
    const { body } = await upload({ file: new File(['%PDF-1.7'], '../report\u202e.exe', { type: 'image/png' }) })

    expect([body.data!.name, body.data!.type]).toEqual(['_report.exe.pdf', 'application/pdf'])
  })

  it.each<[width: string, height: string]>([
    ['0', '10'],
    ['10', '20001'],
    ['1.5', '10'],
    ['1e3', '10'],
    ['-4', '10'],
    ['abc', '10'],
    ['', ''],
  ])('takes no size from the page from %j and %j', async (width, height) => {
    const { body } = await upload({ file: png(), fields: { width, height } })
    const file = readReceipt(body.data!.receipt as string, ROOM, ANNA)!.file

    expect([file.width, file.height]).toEqual([undefined, undefined])
  })

  it('takes the sizes 1 and 20000', async () => {
    const { body } = await upload({ file: png(), fields: { width: '1', height: '20000' } })
    const file = readReceipt(body.data!.receipt as string, ROOM, ANNA)!.file

    expect([file.width, file.height]).toEqual([1, 20000])
  })

  it.each([
    ['audio', 'audio/webm'],
    ['video', 'video/webm'],
    ['', 'video/webm'],
  ])('takes a WebM file with the claim %j as %s', async (claim, type) => {
    const file = new File([new Uint8Array(WEBM)], 'take.webm', { type: 'video/webm' })
    const { body } = await upload({ file, fields: { claim } })

    expect(body.data!.type).toBe(type)
  })

  it.each([
    ['multipart/form-data; boundary=x', 'x'],
    ['Multipart/Form-Data; charset=utf-8; boundary="a(b)/c:d=e?"', 'a(b)/c:d=e?'],
    ['multipart/form-data;boundary=----WebKitFormBoundary7MA4YWxkTrZu0gW; charset=utf-8', '----WebKitFormBoundary7MA4YWxkTrZu0gW'],
  ])('takes a form sent as %s', async (type, boundary) => {
    const head = 'Content-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain'
    const { status, body } = await upload({ raw: { type, body: `--${boundary}\r\n${head}\r\n\r\nhello\r\n--${boundary}--\r\n` } })

    expect([status, body.data?.name, body.data?.size]).toEqual([200, 'a.txt', 5])
  })

  it('takes a file of exactly 20 MB in a request of up to 20 MiB', async () => {
    const { status, body } = await upload({ file: pngOf(MAX_FILE_BYTES), length: String(REQUEST_CAP) })

    expect([status, body.data?.size]).toEqual([200, 20_000_000])
  })
})

describe('a refused upload', () => {
  it('needs a signed-in person', async () => {
    const { status, body, read } = await upload({ file: png(), user: null })

    expect([status, body]).toEqual([401, failed('Unauthenticated')])
    expect(read).not.toHaveBeenCalled()
    expect(chat.uploadMedia).not.toHaveBeenCalled()
  })

  it.each([
    ['no chat token', () => chat.resolveMatrixCreds.mockResolvedValue({ userId: '', accessToken: '' })],
    ['a refused chat sign-in', () => chat.resolveMatrixCreds.mockRejectedValue(new Error('deactivated'))],
  ])('answers chat_unavailable with %s', async (_case, arrange) => {
    arrange()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { status, body, read } = await upload({ file: png() })

    expect([status, body]).toEqual([503, failed('chat_unavailable')])
    expect(read).not.toHaveBeenCalled()
  })

  it('is for who has joined the room only, and reads no body otherwise', async () => {
    chat.isRoomMember.mockResolvedValue(false)
    const { status, body, read } = await upload({ file: png() })

    expect([status, body]).toEqual([403, failed('forbidden')])
    expect(chat.isRoomMember).toHaveBeenCalledWith(ROOM, ANNA)
    expect(read).not.toHaveBeenCalled()
  })

  it('refuses a request above 20 MiB by its announced length, before reading it', async () => {
    const { status, body, read } = await upload({ file: png(), length: String(REQUEST_CAP + 1) })

    expect([status, body]).toEqual([413, failed('file_too_large')])
    expect(read).not.toHaveBeenCalled()
  })

  it.each<[type: string | null]>([
    ['application/x-www-form-urlencoded'],
    ['application/x-www-form-urlencoded; boundary=x'],
    ['multipart/mixed; boundary=x'],
    ['multipart/form-data'],
    ['multipart/form-data; boundary='],
    ['multipart/form-data; boundary=x, application/x-www-form-urlencoded'],
    [null],
  ])('answers invalid_request for the Content-Type %j before reading the body', async (type) => {
    const { status, body, read } = await upload({ raw: { type, body: 'a&a&a' } })

    expect([status, body]).toEqual([400, failed('invalid_request')])
    expect(read).not.toHaveBeenCalled()
  })

  it.each([1, 7, 65536])('takes a form of nine parts and none of ten, when %i bytes arrive at a time', async (chunk) => {
    const fields = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, at) => [`extra${at}`, '']))
    const nine = await upload({ file: png(), fields: fields(8), chunk })
    const ten = await upload({ file: png(), fields: fields(9), chunk })

    expect([nine.status, ten.status, ten.body]).toEqual([200, 400, failed('invalid_request')])
    expect(chat.uploadMedia).toHaveBeenCalledOnce()
  })

  // A part's header runs from its delimiter to the blank line, which belongs to it.
  const CAP = 16 * 1024
  const START = '\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nX-Fill: '
  /** A form whose one file part has a header of exactly `bytes` bytes; `before` is a part ahead of it. */
  const headerOf = (bytes: number, before = '') => ({
    type: 'multipart/form-data; boundary=x',
    body: `${before}--x${START}${'a'.repeat(bytes - START.length - 4)}\r\n\r\nhello\r\n--x--\r\n`,
  })
  const SMALL = '--x\r\nContent-Disposition: form-data; name="width"\r\n\r\n1\r\n'

  it.each([1, 7, 65536])('takes a part header of 16 KB and none of one byte more, when %i bytes arrive at a time', async (chunk) => {
    const exact = await upload({ raw: headerOf(CAP), chunk })
    const over = await upload({ raw: headerOf(CAP + 1), chunk })

    expect([exact.status, over.status, over.body]).toEqual([200, 400, failed('invalid_request')])
    expect(chat.uploadMedia).toHaveBeenCalledOnce()
  })

  it('counts the header of every part', async () => {
    const { status } = await upload({ raw: headerOf(CAP + 1, SMALL) })

    expect(status).toBe(400)
  })

  it('counts no byte of a file towards a header', async () => {
    const text = 'a line without a blank one\n'.repeat(4000)

    const { status } = await upload({ file: new File([text], 'long.txt', { type: 'text/plain' }), chunk: 7 })

    expect(status).toBe(200)
  })

  it('parses none of a form with a header above the cap', async () => {
    const parse = vi.spyOn(Response.prototype, 'formData')
    const { status } = await upload({ raw: headerOf(CAP * 4) })

    expect(status).toBe(400)
    await expect(parse.mock.results[0]!.value).rejects.toThrow('header too long')
  })

  it('parses none of a form of many parts', async () => {
    const part = '--x\r\nContent-Disposition: form-data; name="a"; filename=""\r\n\r\n\r\n'
    const parse = vi.spyOn(Response.prototype, 'formData')
    const { status } = await upload({ raw: { type: 'multipart/form-data; boundary=x', body: `${part.repeat(5000)}--x--\r\n` } })

    expect(status).toBe(400)
    await expect(parse.mock.results[0]!.value).rejects.toThrow('too many parts')
  })

  it.each<[what: string, sent: Sent]>([
    ['no file', {}],
    ['a text in place of the file', { file: 'hello' }],
    ['a body that is no form', { raw: { type: 'multipart/form-data; boundary=x', body: 'hello' } }],
    ['a form that ends early', { raw: { type: 'multipart/form-data; boundary=x', body: '--x\r\nContent-Disposition: form-data; name="file"' } }],
  ])('answers invalid_request for %s', async (_what, sent) => {
    const { status, body } = await upload(sent)

    expect([status, body]).toEqual([400, failed('invalid_request')])
    expect(chat.uploadMedia).not.toHaveBeenCalled()
  })

  it.each<[code: string, status: number, file: () => File]>([
    ['file_empty', 400, () => new File([], 'empty.png', { type: 'image/png' })],
    ['file_too_large', 413, () => pngOf(MAX_FILE_BYTES + 1)],
    ['type_not_allowed', 415, () => new File(['<svg/>'], 'a.svg', { type: 'image/png' })],
    ['type_not_allowed', 415, () => new File(['<!DOCTYPE html>'], 'a.png', { type: 'image/png' })],
  ])('answers %s (%i) and uploads nothing', async (code, status, file) => {
    const answer = await upload({ file: file() })

    expect([answer.status, answer.body]).toEqual([status, failed(code)])
    expect(chat.uploadMedia).not.toHaveBeenCalled()
  })

  it.each([
    ['the in-process client', 'Media upload failed: 403 M_USER_LIMIT_EXCEEDED'],
    ['the messages service', '[messages-service-client] Leaf returned 502: {"success":false,"error":"Media upload failed: 403 M_USER_LIMIT_EXCEEDED"}'],
  ])('answers upload_limit for the daily amount, from %s', async (_mode, message) => {
    chat.uploadMedia.mockRejectedValue(new Error(message))
    const { status, body } = await upload({ file: png() })

    expect([status, body]).toEqual([429, failed('upload_limit')])
  })

  it.each([
    'Media upload failed: 403 M_FORBIDDEN',
    'Media upload failed: 429 M_LIMIT_EXCEEDED',
    'Media upload failed: 500',
    'fetch failed',
  ])('answers chat_unavailable for %j and logs no name', async (message) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    chat.uploadMedia.mockRejectedValue(new Error(message))
    const { status, body } = await upload({ file: png('secret-name.png') })

    expect([status, body]).toEqual([503, failed('chat_unavailable')])
    expect(log).toHaveBeenCalled()
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret-name|anna|room1/)
  })
})

describe('the upload budget', () => {
  it('lets one person run three uploads, and answers busy to the fourth before its body is read', async () => {
    const finish = await hold(3, () => ({ file: png() }))
    const fourth = await upload({ file: png() })
    await finish()

    expect([fourth.status, fourth.body]).toEqual([503, failed('busy')])
    expect(fourth.response.headers.get('Retry-After')).toBe('2')
    expect(fourth.read).not.toHaveBeenCalled()
  })

  it('gives no place to a request that is no form', async () => {
    const finish = await hold(3, () => ({ file: png() }))
    const fourth = await upload({ raw: { type: 'application/x-www-form-urlencoded', body: 'a&a' } })
    await finish()

    expect([fourth.status, fourth.body]).toEqual([400, failed('invalid_request')])
  })

  it.each<[what: string, length: string | null]>([
    ['of the announced length', String(REQUEST_CAP)],
    ['with no announced length, which counts as the largest', null],
  ])('holds 120 MB in all, in requests %s', async (_what, length) => {
    const first = await hold(3, (at) => ({ file: png(), length, user: `user${at}` }))
    tenant.id = 'second'
    const second = await hold(2, (at) => ({ file: png(), length, user: `user${at + 3}` }))
    const sixth = await upload({ file: png(), length, user: 'user5' })
    // A request that still fits gets its place while the five run, and reaches the chat server.
    const small = upload({ file: png(), length: '100', user: 'user6' })
    await vi.waitFor(() => expect(chat.uploadMedia).toHaveBeenCalledTimes(6))
    await first()
    await second()

    expect([sixth.status, sixth.body, (await small).status]).toEqual([503, failed('busy'), 200])
  })

  it('keeps a part of the 120 MB from each customer while another uploads too', async () => {
    tenant.id = 'second'
    await upload({ file: png(), length: '100', user: 'user0' })
    chat.uploadMedia.mockClear()
    tenant.id = 'default'
    const finish = await hold(3, (at) => ({ file: png(), length: String(REQUEST_CAP), user: `user${at}` }))
    const own = await upload({ file: png(), length: String(REQUEST_CAP), user: 'user3' })
    tenant.id = 'second'
    const other = upload({ file: png(), length: String(REQUEST_CAP), user: 'user3' })
    await vi.waitFor(() => expect(chat.uploadMedia).toHaveBeenCalledTimes(4))
    await finish()

    expect([own.status, own.body, (await other).status]).toEqual([503, failed('busy'), 200])
  })

  it('gives the place back after every outcome', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const outcomes: string[] = []
    const run = async (sent: Sent) => {
      const { status, body } = await upload(sent)
      outcomes.push(`${status} ${body.error ?? 'ok'}`)
    }
    for (const sent of [{}, { file: png(), aborted: true }, { file: 'x' }, {}, { file: png() }]) await run(sent)
    chat.uploadMedia.mockRejectedValue(new Error('fetch failed'))
    for (let at = 0; at < 4; at++) await run({ file: png() })

    expect(outcomes).toEqual([
      ...Array<string>(4).fill('400 invalid_request'),
      '200 ok',
      ...Array<string>(4).fill('503 chat_unavailable'),
    ])
  })
})

describe('the time for reading the form', () => {
  /** An upload whose body begins and then stops arriving; `more` sends a further piece of it. */
  function stalled(length: string | null = '500') {
    let feed!: ReadableStreamDefaultController<Uint8Array>
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          feed = controller
          controller.enqueue(new TextEncoder().encode('--x\r\nContent-Disposition: form-data; name="a"\r\n\r\n'))
        },
        cancel,
      },
      { highWaterMark: 0 },
    )
    const headers = new Headers({ 'content-type': 'multipart/form-data; boundary=x' })
    if (length !== null) headers.set('content-length', length)
    const request = new Request('http://localhost/', { method: 'POST', headers, body, duplex: 'half' } as RequestInit)
    let status: number | null = null
    const event = { locals: { user: { id: 'anna' } }, params: { roomId: ROOM }, request }
    const answered = Promise.resolve(POST(event as never)).then(async (response) => {
      status = response.status
      return [status, await response.json()]
    })
    const more = (text: string) => feed.enqueue(new TextEncoder().encode(text))
    // Below zero while pieces wait unread.
    const room = () => feed.desiredSize
    return { answered, status: () => status, cancel, more, room }
  }

  afterEach(() => vi.useRealTimers())

  /** Moves the clock while every upload sends a byte each 50 seconds, so that only the time in all can end it. */
  async function trickle(ms: number, ...uploads: ReturnType<typeof stalled>[]) {
    for (let left = ms; left > 0; left -= 50_000) {
      await vi.advanceTimersByTimeAsync(Math.min(left, 50_000))
      if (left > 50_000) for (const one of uploads) one.more('x')
    }
  }

  it('answers upload_timeout after 60 seconds without a byte and gives the place back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const three = [stalled(), stalled(), stalled()]

    await vi.advanceTimersByTimeAsync(59_999)
    expect(three.map((one) => one.status())).toEqual([null, null, null])
    expect((await upload({ file: png() })).status).toBe(503)

    await vi.advanceTimersByTimeAsync(1)
    for (const one of three) expect(await one.answered).toEqual([408, failed('upload_timeout')])
    vi.useRealTimers()
    expect((await upload({ file: png() })).status).toBe(200)
  })

  it('counts the 60 seconds from the last byte', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const large = stalled(String(REQUEST_CAP))

    await vi.advanceTimersByTimeAsync(59_000)
    large.more('x')
    await vi.advanceTimersByTimeAsync(59_999)
    expect(large.status()).toBeNull()

    await vi.advanceTimersByTimeAsync(1)
    expect(await large.answered).toEqual([408, failed('upload_timeout')])
  })

  it('answers upload_timeout after 120 seconds in all and gives the place back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const three = [stalled(), stalled(), stalled()]

    await trickle(119_999, ...three)
    expect(three.map((one) => one.status())).toEqual([null, null, null])
    expect((await upload({ file: png() })).status).toBe(503)

    await vi.advanceTimersByTimeAsync(1)
    for (const one of three) expect(await one.answered).toEqual([408, failed('upload_timeout')])
    vi.useRealTimers()
    expect((await upload({ file: png() })).status).toBe(200)
    expect(chat.uploadMedia).toHaveBeenCalledOnce()
  })

  it.each<[what: string, length: string]>([
    ['its announced length', 'exact'],
    ['no announced length', ''],
  ])('takes a file of 20 MB that arrives at 1 Mbit/s, with %s', async (_what, length) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { event } = await request({ file: pngOf(MAX_FILE_BYTES), length, chunk: 125_000, paced: true })
    let done = false
    const answered = Promise.resolve(POST(event as never)).finally(() => (done = true))
    for (let second = 0; second < 600 && !done; second++) await vi.advanceTimersByTimeAsync(1000)

    expect((await answered).status).toBe(200)
  })

  it('gives the largest announced body 524 seconds, 40 KB for each, and then answers upload_timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const large = stalled(String(REQUEST_CAP))

    await trickle(524_287, large)
    expect(large.status()).toBeNull()

    await vi.advanceTimersByTimeAsync(1)
    expect(await large.answered).toEqual([408, failed('upload_timeout')])
  })

  it('counts a body without an announced length as the largest', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const unannounced = stalled(null)

    await trickle(120_000, unannounced)
    expect(unannounced.status()).toBeNull()

    unannounced.more('x')
    await trickle(404_288, unannounced)
    expect(await unannounced.answered).toEqual([408, failed('upload_timeout')])
  })

  it('reads and drops the rest of a late body, without cancelling it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const late = stalled()
    await vi.advanceTimersByTimeAsync(120_000)
    await late.answered

    for (const piece of ['one', 'two', 'three']) {
      late.more(piece)
      await vi.advanceTimersByTimeAsync(0)
    }

    expect(late.cancel).not.toHaveBeenCalled()
    expect(late.room()).toBe(0)
  })

  it('leaves no timer behind after a form that arrived', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    expect((await upload({ file: png() })).status).toBe(200)

    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('discarding what was uploaded and not sent', () => {
  const BEN = '@ben:matrix.test'

  const receipt = (id: string, user = ANNA, room = ROOM) =>
    signReceipt({ room, user, mxc: `mxc://matrix.test/${id}`, name: 'a.png', type: 'image/png', size: 10 })

  /** A receipt whose 60 minutes are over. */
  function expired(id: string): string {
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 2 * 60 * 60 * 1000)
    const old = receipt(id)
    now.mockRestore()
    return old
  }

  async function discard(body: unknown, user: string | null = 'anna') {
    const request = new Request('http://localhost/', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
    const event = { locals: { user: user === null ? null : { id: user } }, params: { roomId: ROOM }, request }
    const response = await DELETE(event as never)
    return { status: response.status, body: (await response.json()) as unknown }
  }

  it('removes the files of the caller\'s own receipts, as the files of the caller', async () => {
    const answered = await discard({ receipts: [receipt('one'), receipt('two')] })

    expect(answered).toEqual({ status: 200, body: { success: true, data: { failed: 0 } } })
    expect(chat.removeFilesOf.mock.calls).toEqual([[ANNA, ['mxc://matrix.test/one', 'mxc://matrix.test/two'], expect.any(Function)]])
  })

  it('410 and nothing removed for an expired receipt, also beside a fresh one', async () => {
    const old = expired('old')
    expect(readReceipt(old, ROOM, ANNA)?.expired).toBe(true)

    expect(await discard({ receipts: [old] })).toEqual({ status: 410, body: failed('upload_expired') })
    expect(await discard({ receipts: [receipt('one'), old] })).toEqual({ status: 410, body: failed('upload_expired') })
    expect(chat.removeFilesOf).not.toHaveBeenCalled()
  })

  it('403 and nothing removed for who is no member of the room any more', async () => {
    chat.getJoinedRooms.mockResolvedValue(['!other:matrix.test'])

    expect(await discard({ receipts: [receipt('one')] })).toEqual({ status: 403, body: failed('forbidden') })
    expect(chat.getJoinedRooms).toHaveBeenCalledWith('mx-token')
    expect(chat.removeFilesOf).not.toHaveBeenCalled()
  })

  it('403 room_archived and nothing removed in an archived room', async () => {
    chat.isRoomArchived.mockResolvedValue(true)

    expect(await discard({ receipts: [receipt('one')] })).toEqual({ status: 403, body: failed('room_archived') })
    expect(chat.isRoomArchived).toHaveBeenCalledWith(ROOM)
    expect(chat.removeFilesOf).not.toHaveBeenCalled()
  })

  it('409 file_sent and nothing removed when a message of the caller holds one of the files', async () => {
    chat.holdsFile.mockResolvedValue(true)

    expect(await discard({ receipts: [receipt('one'), receipt('two')] })).toEqual({ status: 409, body: failed('file_sent') })
    expect(chat.holdsFile).toHaveBeenCalledWith('mx-token', ROOM, ['mxc://matrix.test/one', 'mxc://matrix.test/two'])
    expect(chat.removeFilesOf).not.toHaveBeenCalled()
  })

  it.each([
    ['the messages of the caller', 'Error', () => chat.holdsFile.mockRejectedValue(new Error('secret-anna in !room1'))],
    [
      'the membership',
      '500',
      () => {
        // The admin lookup answers "no member" for any failure; a discard must not read it that way.
        chat.isRoomMember.mockResolvedValue(false)
        chat.getJoinedRooms.mockRejectedValue(new Error('Matrix GET /joined_rooms → 500: secret-anna in !room1'))
      },
    ],
    ['the archive', 'Error', () => chat.isRoomArchived.mockRejectedValue(new Error('secret-anna in !room1'))],
  ])('503 and nothing removed when %s cannot be read, with no name in the log', async (_what, logged, arrange) => {
    arrange()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(await discard({ receipts: [receipt('one')] })).toEqual({ status: 503, body: failed('chat_unavailable') })
    expect(chat.removeFilesOf).not.toHaveBeenCalled()
    expect(log.mock.calls).toEqual([['[messages] removing uploads failed', logged]])
  })

  it('tries the removal once: a message can take the file while a later try would wait', async () => {
    chat.removeFilesOf.mockImplementation(async (_sender: string, mxcs: string[], onFailure: (error: unknown, mxc: string) => void) => {
      for (const mxc of mxcs) onFailure(new Error('down'), mxc)
      return mxcs.length
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const answered = await discard({ receipts: [receipt('one')] })

    expect(answered).toEqual({ status: 200, body: { success: true, data: { failed: 1 } } })
    expect(chat.removeFilesOf).toHaveBeenCalledTimes(1)
  })

  it('answers how many files stayed', async () => {
    chat.removeFilesOf.mockImplementation(async (_sender: string, mxcs: string[], onFailure: (error: unknown, mxc: string) => void) => {
      const stayed = mxcs.filter((mxc) => mxc.endsWith('/two'))
      for (const mxc of stayed) onFailure(new Error('down'), mxc)
      return stayed.length
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const answered = await discard({ receipts: [receipt('one'), receipt('two')] })

    expect(answered).toEqual({ status: 200, body: { success: true, data: { failed: 1 } } })
  })

  it.each([
    ['of another person', () => receipt('theirs', BEN)],
    ['of another room', () => receipt('elsewhere', ANNA, '!room2:matrix.test')],
    ['with a changed signature', () => `${receipt('one').slice(0, -2)}xx`],
    ['that is an address', () => 'mxc://matrix.test/one'],
  ])('403 and nothing removed for a receipt %s, also beside one of the caller', async (_name, other) => {
    const answered = await discard({ receipts: [receipt('mine'), other()] })

    expect(answered).toEqual({ status: 403, body: failed('forbidden') })
    expect(chat.removeFilesOf).not.toHaveBeenCalled()
  })

  it('takes 20 receipts', async () => {
    const receipts = Array.from({ length: 20 }, (_, at) => receipt(`f${at}`))

    expect((await discard({ receipts })).status).toBe(200)
    expect(chat.removeFilesOf.mock.calls[0]![1]).toHaveLength(20)
  })

  it.each([
    ['no JSON', () => 'receipts'],
    ['no receipts', () => ({ receipts: [] })],
    ['21 receipts', () => ({ receipts: Array.from({ length: 21 }, (_, at) => receipt(`f${at}`)) })],
    ['a receipt that is no text', () => ({ receipts: [7] })],
    ['an address beside the receipts', () => ({ receipts: [receipt('one')], mxc: 'mxc://matrix.test/two' })],
  ])('400 and nothing removed for %s', async (_name, body) => {
    const answered = await discard(body())

    expect(answered).toEqual({ status: 400, body: failed('invalid_request') })
    expect(chat.removeFilesOf).not.toHaveBeenCalled()
  })

  it('401 without a sign-in and 503 without a chat sign-in, nothing removed', async () => {
    expect((await discard({ receipts: [receipt('one')] }, null)).status).toBe(401)

    vi.spyOn(console, 'error').mockImplementation(() => {})
    chat.resolveMatrixCreds.mockRejectedValue(new Error('no chat'))
    expect(await discard({ receipts: [receipt('one')] })).toEqual({ status: 503, body: failed('chat_unavailable') })
    expect(chat.removeFilesOf).not.toHaveBeenCalled()
  })
})
