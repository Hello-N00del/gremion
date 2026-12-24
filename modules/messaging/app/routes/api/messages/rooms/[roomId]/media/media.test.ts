// @vitest-environment node
// POST /api/messages/rooms/[roomId]/media: one file, checked, stored in the chat server and answered with a
// receipt. The chat server is a mocked backend; the files and the form are real ones.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const chat = vi.hoisted(() => ({
  uploadMedia: vi.fn(),
  resolveMatrixCreds: vi.fn(),
  isRoomMember: vi.fn(),
}))
vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    matrix: () => ({ uploadMedia: chat.uploadMedia }),
    resolveMatrixCreds: chat.resolveMatrixCreds,
    synapse: () => ({ isRoomMember: chat.isRoomMember }),
  }),
}))
vi.mock('$lib/server/tenant/context', () => ({ currentTenantId: () => 'default' }))

import { MAX_FILE_BYTES } from '$lib/components/messaging/attachment-rules'
import { readReceipt } from '$lib/server/messages/files/file-receipt'
import { POST } from './+server'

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
  formData?: () => Promise<FormData>
}

/** The route reads headers.get() and formData() of the request only; `read` counts whether the body was read. */
function request(sent: Sent) {
  const headers = new Headers({ 'content-type': 'multipart/form-data; boundary=x' })
  if (sent.length) headers.set('content-length', sent.length)
  const form = new FormData()
  if (sent.file !== undefined) form.set('file', sent.file)
  for (const [name, value] of Object.entries(sent.fields ?? {})) form.set(name, value)
  const read = vi.fn(sent.formData ?? (async () => form))
  const user = sent.user === null ? null : { id: sent.user ?? 'anna' }
  const event = { locals: { user }, params: { roomId: ROOM }, request: { headers, formData: read } }
  return { read, answer: () => Promise.resolve(POST(event as never)) }
}

async function upload(sent: Sent) {
  const { read, answer } = request(sent)
  const response = await answer()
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
  vi.stubEnv('AUTH_SECRET', 'test-secret')
  chat.uploadMedia.mockReset().mockResolvedValue('mxc://matrix.test/abc123')
  chat.resolveMatrixCreds
    .mockReset()
    .mockImplementation(async (event: { locals: { user: { id: string } } }) => ({
      userId: `@${event.locals.user.id}:matrix.test`,
      accessToken: 'mx-token',
    }))
  chat.isRoomMember.mockReset().mockResolvedValue(true)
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

  it.each<[what: string, sent: Sent]>([
    ['no file', {}],
    ['a text in place of the file', { file: 'hello' }],
    ['a body that is no form', { formData: () => Promise.reject(new TypeError('no multipart')) }],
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

  it.each<[what: string, length: string | null]>([
    ['of the announced length', String(REQUEST_CAP)],
    ['with no announced length, which counts as the largest', null],
  ])('holds 120 MB in all, in requests %s', async (_what, length) => {
    const finish = await hold(5, (at) => ({ file: png(), length, user: `user${at}` }))
    const sixth = await upload({ file: png(), length, user: 'user5' })
    // A request that still fits gets its place while the five run, and reaches the chat server.
    const small = upload({ file: png(), length: '100', user: 'user6' })
    await vi.waitFor(() => expect(chat.uploadMedia).toHaveBeenCalledTimes(6))
    await finish()

    expect([sixth.status, sixth.body, (await small).status]).toEqual([503, failed('busy'), 200])
  })

  it('gives the place back after every outcome', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const outcomes: string[] = []
    const run = async (sent: Sent) => {
      const { status, body } = await upload(sent)
      outcomes.push(`${status} ${body.error ?? 'ok'}`)
    }
    for (const sent of [{}, { formData: () => Promise.reject(new Error('aborted')) }, { file: 'x' }, {}, { file: png() }]) await run(sent)
    chat.uploadMedia.mockRejectedValue(new Error('fetch failed'))
    for (let at = 0; at < 4; at++) await run({ file: png() })

    expect(outcomes).toEqual([
      ...Array<string>(4).fill('400 invalid_request'),
      '200 ok',
      ...Array<string>(4).fill('503 chat_unavailable'),
    ])
  })
})
