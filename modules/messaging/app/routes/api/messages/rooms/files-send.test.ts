// @vitest-environment node
// POST /api/messages/rooms/[roomId]/files: the message is built from receipts of this person for this room, and
// goes out with their own token and the send id. The chat server is a mocked backend; the receipts are real.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const chat = vi.hoisted(() => ({ sendMessage: vi.fn(), resolveMatrixCreds: vi.fn() }))
vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    matrix: () => ({ sendMessage: chat.sendMessage }),
    resolveMatrixCreds: chat.resolveMatrixCreds,
  }),
}))
vi.mock('$lib/server/tenant/context', () => ({ currentTenantId: () => 'default' }))

import { parseFiles } from '$lib/server/messages/files/file-events'
import { signReceipt, type FileReceipt } from '$lib/server/messages/files/file-receipt'
import { POST } from './[roomId]/files/+server'

const ROOM = '!room1:matrix.test'
const ANNA = '@anna:matrix.test'
const SEND_ID = '11111111-2222-4333-8444-555555555555'
const GROUP = 'org.gremion.message.files'
const KEY = /^[0-9a-f]{64}$/
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

let uploads = 0
/** The receipt of one upload, of this person for this room unless said otherwise. */
function receipt(name: string, type: string, more: Partial<FileReceipt> = {}): string {
  return signReceipt({ room: ROOM, user: ANNA, mxc: `mxc://matrix.test/file${++uploads}`, name, type, size: 9, ...more })
}
const photo = (more: Partial<FileReceipt> = {}) => receipt('a.jpg', 'image/jpeg', { mxc: 'mxc://matrix.test/a', width: 4, height: 3, ...more })
const clip = () => receipt('b.mp4', 'video/mp4', { mxc: 'mxc://matrix.test/b' })

async function send(body: unknown, options: { user?: null } = {}) {
  const request = new Request('http://localhost/api/messages/rooms/r/files', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  const locals = { user: options.user === null ? null : { id: 'anna' } }
  const response = await POST({ locals, params: { roomId: ROOM }, request } as never)
  return { status: response.status, body: (await response.json()) as unknown, response }
}
const message = (receipts: string[], more: Record<string, unknown> = {}) => ({
  receipts,
  text: '',
  sendId: SEND_ID,
  asFile: false,
  ...more,
})

/** The content of the only message that was sent, as the chat server gets it. */
function content(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(chat.sendMessage.mock.calls[0]![2])) as Record<string, unknown>
}

const failed = (code: string) => ({ success: false, error: code })

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', 'test-secret')
  chat.sendMessage.mockReset().mockResolvedValue('$sent')
  chat.resolveMatrixCreds.mockReset().mockResolvedValue({ userId: ANNA, accessToken: 'mx-token' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('a message with one file', () => {
  it('is the standard form, sent with the token of the person and the send id', async () => {
    const answer = await send(message([photo()]))

    expect([answer.status, answer.body]).toEqual([200, { success: true, data: { eventId: '$sent' } }])
    expect(chat.sendMessage).toHaveBeenCalledOnce()
    expect(content()).toStrictEqual({
      msgtype: 'm.image',
      body: 'a.jpg',
      filename: 'a.jpg',
      url: 'mxc://matrix.test/a',
      info: { mimetype: 'image/jpeg', size: 9, w: 4, h: 3 },
    })
    expect(chat.sendMessage).toHaveBeenCalledWith('mx-token', ROOM, expect.anything(), expect.stringMatching(KEY))
    expect(parseFiles(content())).toEqual({
      text: '',
      files: [{ mxc: 'mxc://matrix.test/a', name: 'a.jpg', type: 'image/jpeg', view: 'image', size: 9, width: 4, height: 3 }],
    })
  })

  it('has the trimmed text as its body', async () => {
    await send(message([photo()], { text: '  The garden\nin May  ' }))

    expect([content().body, content().filename]).toEqual(['The garden\nin May', 'a.jpg'])
    expect(parseFiles(content())!.text).toBe('The garden\nin May')
  })

  it('takes a text that is the name of the file for no text', async () => {
    await send(message([photo()], { text: ' a.jpg ' }))

    expect([content().body, parseFiles(content())!.text]).toEqual(['a.jpg', ''])
  })

  it.each<[type: string, msgtype: string, view: string]>([
    ['image/png', 'm.image', 'image'],
    ['image/gif', 'm.image', 'image'],
    ['image/webp', 'm.image', 'image'],
    ['image/avif', 'm.image', 'image'],
    ['image/heic', 'm.file', 'download'],
    ['video/quicktime', 'm.video', 'video'],
    ['video/webm', 'm.video', 'video'],
    ['audio/mpeg', 'm.audio', 'audio'],
    ['audio/mp4', 'm.audio', 'audio'],
    ['audio/webm', 'm.audio', 'audio'],
    ['application/pdf', 'm.file', 'download'],
    ['text/plain', 'm.file', 'download'],
    [DOCX, 'm.file', 'download'],
  ])('of %s is %s', async (type, msgtype, view) => {
    await send(message([receipt('x', type)]))

    expect([content().msgtype, parseFiles(content())!.files[0]!.view]).toEqual([msgtype, view])
  })

  it.each<[type: string, msgtype: string]>([
    ['image/jpeg', 'm.file'],
    ['video/mp4', 'm.file'],
    ['audio/ogg', 'm.audio'],
  ])('sent as a file, %s is %s', async (type, msgtype) => {
    await send(message([receipt('x', type)], { asFile: true }))

    expect(content().msgtype).toBe(msgtype)
  })
})

describe('a message with several files', () => {
  const info = { mimetype: 'image/jpeg', size: 9, w: 4, h: 3 }
  const items = [
    { msgtype: 'm.image', url: 'mxc://matrix.test/a', filename: 'a.jpg', info },
    { msgtype: 'm.video', url: 'mxc://matrix.test/b', filename: 'b.mp4', info: { mimetype: 'video/mp4', size: 9 } },
  ]

  it('holds the first file in the standard fields and every file under our own key, in the order given', async () => {
    await send(message([photo(), clip()], { text: 'Our trip' }))

    expect(content()).toStrictEqual({ ...items[0], body: 'Our trip\na.jpg\nb.mp4', [GROUP]: { text: 'Our trip', items } })
    expect(parseFiles(content())).toEqual({
      text: 'Our trip',
      files: [
        { mxc: 'mxc://matrix.test/a', name: 'a.jpg', type: 'image/jpeg', view: 'image', size: 9, width: 4, height: 3 },
        { mxc: 'mxc://matrix.test/b', name: 'b.mp4', type: 'video/mp4', view: 'video', size: 9 },
      ],
    })
  })

  it('has the names alone as its body without a text, and follows the order of the receipts', async () => {
    await send(message([clip(), photo()]))

    expect([content().body, content().msgtype, content().url]).toEqual(['b.mp4\na.jpg', 'm.video', 'mxc://matrix.test/b'])
    expect(parseFiles(content())!.files.map((file) => file.name)).toEqual(['b.mp4', 'a.jpg'])
  })

  it('takes 20 files', async () => {
    const answer = await send(message(Array.from({ length: 20 }, (_, at) => receipt(`${at}.jpg`, 'image/jpeg'))))

    expect(answer.status).toBe(200)
    expect(parseFiles(content())!.files).toHaveLength(20)
  })

  it.each<[what: string, receipts: () => string[], asFile?: boolean]>([
    ['a PDF beside a photo', () => [photo(), receipt('c.pdf', 'application/pdf')]],
    ['sound beside a photo', () => [photo(), receipt('c.mp3', 'audio/mpeg')]],
    ['two photos sent as files', () => [photo(), clip()], true],
  ])('is not made of %s', async (_what, receipts, asFile = false) => {
    const answer = await send(message(receipts(), { asFile }))

    expect([answer.status, answer.body]).toEqual([400, failed('invalid_request')])
    expect(chat.sendMessage).not.toHaveBeenCalled()
  })

  // An event of the chat server may have 65536 bytes.
  it.each<[what: string, character: string]>([
    ['quotes', '"'],
    ['control characters, the longest in JSON', '\u0001'],
  ])('stays below 60000 bytes at its largest, with a text of %s', async (_what, character) => {
    const name = '🎉'.repeat(120)
    const server = `${'s'.repeat(200)}.example`
    const receipts = Array.from({ length: 20 }, (_, at) =>
      receipt(name, 'image/jpeg', { mxc: `mxc://${server}/${String(at).padStart(128, 'm')}`, size: 20_000_000, width: 20000, height: 20000 }),
    )

    const answer = await send(message(receipts, { text: character.repeat(2000) }))

    expect(answer.status).toBe(200)
    expect(Buffer.byteLength(JSON.stringify(content()))).toBeLessThan(60_000)
  })
})

describe('the key of a message', () => {
  /** The key of each message that was sent, in turn. */
  const keys = () => chat.sendMessage.mock.calls.map((call) => call[3] as string)

  it('is the same for a repeat, so that no second message is made', async () => {
    const receipts = [photo()]
    await send(message(receipts))
    await send(message(receipts))

    const [first, second] = keys()
    expect(first).toMatch(KEY)
    expect(second).toBe(first)
  })

  it.each<[what: string, receipts: () => string[], more: Record<string, unknown>]>([
    ['another text', () => [photo()], { text: 'in May' }],
    ['another file of the same name', () => [photo({ mxc: 'mxc://matrix.test/other' })], {}],
  ])('is another one with %s under the same send id', async (_what, receipts, more) => {
    await send(message([photo()]))
    await send(message(receipts(), more))

    const [first, second] = keys()
    expect(second).toMatch(KEY)
    expect(second).not.toBe(first)
  })
})

describe('receipts that are refused', () => {
  const refused: [what: string, receipt: () => string][] = [
    ['one of another person', () => photo({ user: '@ben:matrix.test' })],
    ['one of another room', () => photo({ room: '!other:matrix.test' })],
    ['a forged one', () => photo().replace(/.$/, (last) => (last === 'A' ? 'B' : 'A'))],
    ['claims without the right signature', () => `${Buffer.from('{"room":"!room1:matrix.test"}').toString('base64url')}.abc`],
  ]

  it.each(refused)('%s is forbidden, and nothing is sent, also beside a good one', async (_what, bad) => {
    const answer = await send(message([clip(), bad()]))

    expect([answer.status, answer.body]).toEqual([403, failed('forbidden')])
    expect(chat.sendMessage).not.toHaveBeenCalled()
  })

  it('an expired one is upload_expired', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const old = photo()
    vi.setSystemTime(Date.now() + 60 * 60 * 1000)

    const answer = await send(message([old, clip()]))

    expect([answer.status, answer.body]).toEqual([410, failed('upload_expired')])
    expect(chat.sendMessage).not.toHaveBeenCalled()
  })

  it('a foreign one beside an expired one is forbidden', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const old = photo()
    vi.setSystemTime(Date.now() + 60 * 60 * 1000)

    expect((await send(message([old, photo({ user: '@ben:matrix.test' })]))).status).toBe(403)
  })

  it.each<[what: string, receipts: () => string[]]>([
    ['the same receipt twice', () => Array<string>(2).fill(photo())],
    ['two receipts of one file', () => [photo(), photo({ name: 'copy.jpg' })]],
  ])('%s is refused', async (_what, receipts) => {
    const answer = await send(message(receipts()))

    expect([answer.status, answer.body]).toEqual([400, failed('invalid_request')])
    expect(chat.sendMessage).not.toHaveBeenCalled()
  })
})

describe('a request that does not fit', () => {
  it.each<[what: string, body: () => unknown]>([
    ['no JSON', () => 'receipts='],
    ['no receipts', () => message([])],
    ['21 receipts', () => message(Array.from({ length: 21 }, () => receipt('x.jpg', 'image/jpeg')))],
    ['an address in place of a receipt', () => message(['mxc://matrix.test/abc'])],
    ['an address as a key of its own', () => ({ ...message([photo()]), mxc: 'mxc://matrix.test/abc' })],
    ['a content of its own', () => ({ ...message([photo()]), url: 'mxc://matrix.test/abc' })],
    ['no send id', () => ({ receipts: [photo()], text: '', asFile: false })],
    ['a send id that is no UUID', () => message([photo()], { sendId: 'a/b' })],
    ['no text', () => ({ receipts: [photo()], sendId: SEND_ID, asFile: false })],
    ['a text of 2001 characters', () => message([photo()], { text: 'a'.repeat(2001) })],
    ['asFile as a word', () => message([photo()], { asFile: 'yes' })],
  ])('with %s is invalid_request', async (_what, body) => {
    const answer = await send(body())

    expect([answer.status, answer.body]).toEqual([400, failed('invalid_request')])
    expect(chat.sendMessage).not.toHaveBeenCalled()
  })

  it('takes a text of 2000 characters with spaces around it', async () => {
    const answer = await send(message([photo()], { text: `  ${'a'.repeat(2000)}  ` }))

    expect(answer.status).toBe(200)
    expect(content().body).toHaveLength(2000)
  })

  it('needs a signed-in person and their chat token', async () => {
    const anonymous = await send(message([photo()]), { user: null })
    chat.resolveMatrixCreds.mockResolvedValue({ userId: '', accessToken: '' })
    const without = await send(message([photo()]))

    expect([anonymous.status, anonymous.body]).toEqual([401, failed('Unauthenticated')])
    expect([without.status, without.body]).toEqual([503, failed('chat_unavailable')])
    expect(chat.sendMessage).not.toHaveBeenCalled()
  })
})

describe('a failed send', () => {
  const status = (code: number) => Object.assign(new Error(`Leaf returned ${code}`), { status: code })

  it.each([
    ['the in-process client', new Error('Matrix PUT /_matrix/client/v3/rooms/x/send/m.room.message/t → 403: not allowed')],
    ['the messages service', status(403)],
  ])('is forbidden when the chat server refuses it, from %s', async (_mode, error) => {
    chat.sendMessage.mockRejectedValue(error)
    const answer = await send(message([photo()]))

    expect([answer.status, answer.body]).toEqual([403, failed('forbidden')])
  })

  it.each([
    ['the in-process client', new Error('Matrix PUT /_matrix/client/v3/rooms/x/send/m.room.message/t → 429: slow down')],
    ['the messages service', status(429)],
  ])('is rate_limited with a time to wait, from %s', async (_mode, error) => {
    chat.sendMessage.mockRejectedValue(error)
    const answer = await send(message([photo()]))

    expect([answer.status, answer.body]).toEqual([429, failed('rate_limited')])
    expect(answer.response.headers.get('Retry-After')).toBe('5')
  })

  it('is chat_unavailable otherwise, and the log holds no name, text, receipt or address', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    chat.sendMessage.mockRejectedValue(new Error('fetch failed for a.jpg "secret words" mxc://matrix.test/a'))
    const sent = photo()

    const answer = await send(message([sent], { text: 'secret words' }))

    expect([answer.status, answer.body]).toEqual([503, failed('chat_unavailable')])
    expect(log).toHaveBeenCalled()
    const lines = JSON.stringify(log.mock.calls)
    expect(['a.jpg', 'secret words', 'mxc:', sent].filter((part) => lines.includes(part))).toEqual([])
  })
})
