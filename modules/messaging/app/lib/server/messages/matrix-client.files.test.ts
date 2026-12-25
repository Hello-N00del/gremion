// Files in the conversation: what sync, the history and the single-event read give for a message with files,
// and the download. The chat server is a replaced fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('$lib/server/env/service-env', async () => {
  const { env } = await import('$env/dynamic/private')
  return { serviceEnv: (name: string) => (env as Record<string, string | undefined>)[name] }
})
vi.mock('$env/dynamic/private', () => ({
  env: {
    MATRIX_URL: 'http://matrix.test:8008',
    SYNAPSE_ADMIN_TOKEN: 'admin-token',
    SYNAPSE_ADMIN_BOT_USER_ID: '@bot:matrix.test',
  },
}))
vi.mock('$lib/server/tenant/context', () => ({
  getTenant: () => ({ id: 'default', slug: 'default' }),
  currentTenantId: () => 'default',
}))

const ROOM = '!room42:matrix.test'
const ANNA = '@anna:matrix.test'
const POLL_START = 'org.matrix.msc3381.poll.start'
const GROUP = 'org.gremion.message.files'
const SEND_ID = 'org.gremion.send_id'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const message = (id: string, content: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  event_id: id,
  sender: ANNA,
  type: 'm.room.message',
  origin_server_ts: 10,
  content,
  ...extra,
})

const photoContent = {
  msgtype: 'm.image',
  url: 'mxc://matrix.test/photo1',
  body: 'foto.jpg',
  info: { mimetype: 'image/jpeg', size: 5, w: 4, h: 3 },
}
const groupContent = {
  msgtype: 'm.image',
  url: 'mxc://matrix.test/a',
  filename: 'a.jpg',
  body: 'Our trip\na.jpg\nb.pdf',
  info: { mimetype: 'image/jpeg' },
  [GROUP]: {
    text: 'Our trip',
    items: [
      { msgtype: 'm.image', url: 'mxc://matrix.test/a', filename: 'a.jpg', info: { mimetype: 'image/jpeg' } },
      { msgtype: 'm.file', url: 'mxc://matrix.test/b', filename: 'b.pdf', info: { mimetype: 'application/pdf', size: 9 } },
    ],
  },
}
const photo = message('$photo', photoContent)
const several = message('$group', groupContent)
const plain = message('$text', { msgtype: 'm.text', body: 'hello' })
const redacted = message('$gone', {}, { unsigned: { redacted_because: { type: 'm.room.redaction' } } })
// A redacted message whose content the server did not empty: its files are gone all the same.
const redactedKept = message('$kept', photoContent, { unsigned: { redacted_because: {} } })

const entry = (eventId: string, body: string, files: unknown[]) => ({
  eventId,
  sender: ANNA,
  senderDisplayName: ANNA,
  type: 'm.image',
  body,
  url: undefined,
  ts: 10,
  files,
})
const photoEntry = entry('$photo', '', [{ name: 'foto.jpg', type: 'image/jpeg', view: 'image', size: 5, width: 4, height: 3 }])
const groupEntry = entry('$group', 'Our trip', [
  { name: 'a.jpg', type: 'image/jpeg', view: 'image' },
  { name: 'b.pdf', type: 'application/pdf', view: 'download', size: 9 },
])

let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>

beforeEach(() => {
  fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json({}))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const client = async () => (await import('./matrix-client')).getMatrixClient()

async function fromSync(events: unknown[]) {
  fetchMock.mockImplementation(async (url: string) =>
    url.includes('/notifications')
      ? json({ notifications: [] })
      : json({ next_batch: 's1', rooms: { join: { [ROOM]: { timeline: { events } } } } }),
  )
  return (await (await client()).sync('user-token', 's0')).rooms[0]!.events
}

async function fromHistory(chunk: unknown[]) {
  fetchMock.mockResolvedValueOnce(json({ chunk, end: 'END' }))
  return (await (await client()).getMessages('user-token', ROOM)).messages
}

describe('MatrixClient: files in sync and history', () => {
  it.each([
    ['sync', fromSync],
    ['the history', fromHistory],
  ])('%s gives a photo and a group with their files and without an address', async (_name, read) => {
    const events = await read([photo, several])

    expect(events).toEqual([photoEntry, groupEntry])
    expect(JSON.stringify(events)).not.toContain('mxc:')
  })

  it('a message without files has no files', async () => {
    const [entryOfText] = await fromHistory([plain])

    expect(entryOfText).not.toHaveProperty('files')
    expect(entryOfText!.body).toBe('hello')
  })

  it('a redacted message has no files, also when its content was left', async () => {
    const events = await fromHistory([redacted, redactedKept])

    expect(events.map((e) => [e.deleted, e.body, e.files])).toEqual([
      [true, '', undefined],
      [true, '', undefined],
    ])
    expect(JSON.stringify(events)).not.toContain('mxc:')
  })

  it('a poll keeps its question, whatever stands beside it', async () => {
    const poll = {
      ...message('$poll', {
        ...photoContent,
        [POLL_START]: {
          kind: 'org.matrix.msc3381.poll.disclosed',
          question: { 'org.matrix.msc1767.text': 'Which day?' },
          answers: [{ id: '1', 'org.matrix.msc1767.text': 'Monday' }],
        },
      }),
      type: POLL_START,
    }

    const [shown] = await fromHistory([poll])

    expect(shown!.body).toBe('Which day?')
    expect(shown).not.toHaveProperty('files')
  })
})

describe('MatrixClient.getEvent: files with their address', () => {
  const read = async (event: unknown) => {
    fetchMock.mockResolvedValueOnce(json(event))
    return (await client()).getEvent('user-token', ROOM, '$e')
  }

  it('gives the files of a message with their address', async () => {
    await expect(read(several)).resolves.toEqual({
      sender: ANNA,
      type: 'm.room.message',
      deleted: false,
      files: [
        { mxc: 'mxc://matrix.test/a', name: 'a.jpg', type: 'image/jpeg', view: 'image' },
        { mxc: 'mxc://matrix.test/b', name: 'b.pdf', type: 'application/pdf', view: 'download', size: 9 },
      ],
    })
  })

  it('the read as the service account gives them too', async () => {
    fetchMock.mockResolvedValueOnce(json(photo))

    const event = await (await client()).getEventAsAdmin(ROOM, '$photo')

    expect(event!.files!.map((f) => f.mxc)).toEqual(['mxc://matrix.test/photo1'])
  })

  it.each([
    ['a text message', plain],
    ['a redacted message', redactedKept],
    ['an event of another type', { ...photo, type: 'org.example.note' }],
    ['an encrypted event', { ...photo, type: 'm.room.encrypted' }],
    ['an event without content', { event_id: '$x', sender: ANNA, type: 'm.room.message' }],
  ])('%s has no files', async (_name, event) => {
    await expect(read(event)).resolves.not.toHaveProperty('files')
  })
})

describe('MatrixClient.downloadMedia', () => {
  const bytes = (headers: Record<string, string>) =>
    new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers })

  it('gives the stream of the chat server with its length and type, asked with the server token', async () => {
    fetchMock.mockResolvedValueOnce(bytes({ 'content-type': 'image/png', 'content-length': '4' }))

    const file = await (await client()).downloadMedia('mxc://matrix.test/abc')

    expect([file!.size, file!.contentType]).toEqual([4, 'image/png'])
    expect(new Uint8Array(await new Response(file!.body).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://matrix.test:8008/_matrix/client/v1/media/download/matrix.test/abc')
    expect(init!.headers).toEqual({ Authorization: 'Bearer admin-token', 'Accept-Encoding': 'identity' })
  })

  it('does not read the file before its reader does', async () => {
    let pulled = 0
    const source = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled += 1
          controller.enqueue(new Uint8Array(1))
          if (pulled === 100) controller.close()
        },
      },
      { highWaterMark: 0 },
    )
    fetchMock.mockResolvedValueOnce(new Response(source, { status: 200 }))

    await (await client()).downloadMedia('mxc://matrix.test/abc')

    expect(pulled).toBeLessThan(2)
  })

  it.each([
    ['without a length', {}],
    ['with a length that is no number', { 'content-length': '4, 4' }],
    ['compressed, so that the length is not that of the file', { 'content-length': '4', 'content-encoding': 'gzip' }],
  ])('an answer %s has no size', async (_name, headers: Record<string, string>) => {
    fetchMock.mockResolvedValueOnce(bytes(headers))

    const file = await (await client()).downloadMedia('mxc://matrix.test/abc')

    expect(file!.size).toBeNull()
    expect(file!.contentType).toBe('application/octet-stream')
  })

  it('a file that is gone is null', async () => {
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_NOT_FOUND' }, 404))

    await expect((await client()).downloadMedia('mxc://matrix.test/abc')).resolves.toBeNull()
  })

  it('any other failure throws, without the address in the message', async () => {
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_UNKNOWN' }, 500))

    await expect((await client()).downloadMedia('mxc://matrix.test/abc')).rejects.toThrow(/^Media download failed: 500$/)
  })

  it('refuses an address that is no mxc address before any request', async () => {
    await expect((await client()).downloadMedia('https://matrix.test/x')).rejects.toThrow('mxc')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('service twin: files go through the messages leaf', () => {
  beforeEach(() => {
    process.env.MESSAGES_SERVICE_URL = 'http://leaf.test:8080'
    process.env.INTERNAL_MESSAGES_SECRET = 'test-only-secret'
  })
  afterEach(() => {
    delete process.env.MESSAGES_SERVICE_URL
    delete process.env.INTERNAL_MESSAGES_SECRET
  })

  const twin = async () => {
    const { ServiceMessagesClient } = await import('./backend/service-client')
    return new ServiceMessagesClient().matrix()
  }

  it('downloadMedia decodes the answer into a stream of exactly its bytes', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: Buffer.from('BINARY').toString('base64'), contentType: 'image/gif' }))

    const file = await (await twin()).downloadMedia('mxc://matrix.test/abc')

    expect([file!.size, file!.contentType]).toEqual([6, 'image/gif'])
    expect(await new Response(file!.body).text()).toBe('BINARY')
  })

  it('an empty file is a file', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: '', contentType: 'text/plain' }))

    const file = await (await twin()).downloadMedia('mxc://matrix.test/abc')

    expect(file!.size).toBe(0)
  })

  it('downloadMedia is null only for an explicit null', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: null }))

    await expect((await twin()).downloadMedia('mxc://matrix.test/abc')).resolves.toBeNull()
  })

  it('an answer without a data key is an error', async () => {
    fetchMock.mockResolvedValueOnce(json({}))

    await expect((await twin()).downloadMedia('mxc://matrix.test/abc')).rejects.toThrow('without data')
  })

  it('sendMessage passes the content and the send id on', async () => {
    fetchMock.mockResolvedValueOnce(json({ eventId: '$sent' }))
    const content = { msgtype: 'm.file', body: 'a.pdf', url: 'mxc://matrix.test/a', info: { size: 3 } }

    const eventId = await (await twin()).sendMessage('user-token', ROOM, content, 'send-1')

    expect(eventId).toBe('$sent')
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual({
      userToken: 'user-token',
      roomId: ROOM,
      content,
      txnId: 'send-1',
    })
  })

  it('sendPollEvent passes the send id on', async () => {
    fetchMock.mockResolvedValueOnce(json({ eventId: '$sent' }))

    await (await twin()).sendPollEvent('user-token', ROOM, POLL_START, { a: 1 }, 'key-1')

    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual({
      userToken: 'user-token',
      roomId: ROOM,
      type: POLL_START,
      content: { a: 1 },
      txnId: 'key-1',
    })
  })

  it('sendMessage and sendPollEvent say that it is a first try', async () => {
    fetchMock.mockImplementation(async () => json({ eventId: '$sent' }))
    const mc = await twin()

    await mc.sendMessage('user-token', ROOM, { a: 1 }, 'key-1', true)
    await mc.sendPollEvent('user-token', ROOM, POLL_START, { a: 1 }, 'key-2', true)

    expect(fetchMock.mock.calls.map((call) => JSON.parse(call[1]!.body as string).firstTry)).toEqual([true, true])
  })

  it('an upload refused for the daily amount names the errcode in the error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(json({ success: false, error: 'Media upload failed: 403 M_USER_LIMIT_EXCEEDED' }, 502))

    await expect((await twin()).uploadMedia('user-token', new ArrayBuffer(1), 'image/png', '')).rejects.toThrow(
      'M_USER_LIMIT_EXCEEDED',
    )
  })

  it('holdsFile asks the leaf with the addresses and gives its answer', async () => {
    fetchMock.mockResolvedValueOnce(json({ held: true }))

    await expect((await twin()).holdsFile('user-token', ROOM, ['mxc://matrix.test/a'])).resolves.toBe(true)

    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/api\/v1\/messages\/list$/)
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual({
      userToken: 'user-token',
      roomId: ROOM,
      files: ['mxc://matrix.test/a'],
    })
  })

  it('holdsFile takes an answer that does not say for an error', async () => {
    fetchMock.mockResolvedValueOnce(json({ messages: [], end: 'END' }))

    await expect((await twin()).holdsFile('user-token', ROOM, ['mxc://matrix.test/a'])).rejects.toThrow('without whether')
  })

  it('getEvent gives the files of the leaf as they are', async () => {
    const event = {
      sender: ANNA,
      type: 'm.room.message',
      deleted: false,
      files: [{ mxc: 'mxc://matrix.test/a', name: 'a.jpg', type: 'image/jpeg', view: 'image' }],
    }
    fetchMock.mockResolvedValueOnce(json({ event }))

    await expect((await twin()).getEvent('user-token', ROOM, '$e')).resolves.toEqual(event)
  })
})

describe('sending a file', () => {
  const calls = () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), init: init! }))
  const content = { msgtype: 'm.image', body: 'a.jpg', filename: 'a.jpg', url: 'mxc://matrix.test/a' }

  it('uploads with the type and, for an empty name, without a name in the address', async () => {
    fetchMock.mockResolvedValueOnce(json({ content_uri: 'mxc://matrix.test/new' }))

    const mxc = await (await client()).uploadMedia('user-token', new ArrayBuffer(3), 'image/jpeg', '')

    expect(mxc).toBe('mxc://matrix.test/new')
    expect(calls()[0]!.url).toMatch(/\/_matrix\/media\/v3\/upload$/)
    expect(calls()[0]!.init.headers).toEqual({ Authorization: 'Bearer user-token', 'Content-Type': 'image/jpeg' })
  })

  it('still names a file that has a name', async () => {
    fetchMock.mockResolvedValueOnce(json({ content_uri: 'mxc://matrix.test/new' }))

    await (await client()).uploadMedia('user-token', new ArrayBuffer(3), 'image/jpeg', 'a b.jpg')

    expect(calls()[0]!.url).toMatch(/\/_matrix\/media\/v3\/upload\?filename=a\+b\.jpg$/)
  })

  it('names the errcode of a refused upload in its error', async () => {
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_USER_LIMIT_EXCEEDED', error: 'limit of this person' }, 403))

    await expect((await client()).uploadMedia('user-token', new ArrayBuffer(3), 'image/jpeg', '')).rejects.toThrow(
      /^Media upload failed: 403 M_USER_LIMIT_EXCEEDED$/,
    )
  })

  const who = () => json({ user_id: ANNA })

  it('looks for an earlier send, then sends the content with the send id in it and as the transaction id', async () => {
    fetchMock.mockResolvedValueOnce(who())
    fetchMock.mockResolvedValueOnce(json({ chunk: [] }))
    fetchMock.mockResolvedValueOnce(json({ event_id: '$sent' }))

    const eventId = await (await client()).sendMessage('user-token', ROOM, content, '11111111-2222-4333-8444-555555555555')

    expect(eventId).toBe('$sent')
    expect(calls().map(({ url, init }) => `${init.method} ${new URL(url).pathname}`)).toEqual([
      'GET /_matrix/client/v3/account/whoami',
      `GET /_matrix/client/v3/rooms/${encodeURIComponent(ROOM)}/messages`,
      `PUT /_matrix/client/v3/rooms/${encodeURIComponent(ROOM)}/send/m.room.message/11111111-2222-4333-8444-555555555555`,
    ])
    expect(JSON.parse(new URL(calls()[1]!.url).searchParams.get('filter')!)).toEqual({ types: ['m.room.message'], senders: [ANNA] })
    expect(JSON.parse(calls()[2]!.init.body as string)).toEqual({ ...content, [SEND_ID]: '11111111-2222-4333-8444-555555555555' })
  })

  it('sends nothing when the earlier messages cannot be read', async () => {
    fetchMock.mockResolvedValueOnce(who())
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_UNKNOWN' }, 500))

    await expect((await client()).sendMessage('user-token', ROOM, content, 'key-1')).rejects.toThrow('500')

    expect(calls().map(({ init }) => init.method)).toEqual(['GET', 'GET'])
  })

  it('reads nothing and adds no field without a send id', async () => {
    fetchMock.mockResolvedValueOnce(json({ event_id: '$sent' }))

    await (await client()).sendMessage('user-token', ROOM, content)

    expect(calls().map(({ init }) => init.method)).toEqual(['PUT'])
    expect(JSON.parse(calls()[0]!.init.body as string)).toEqual(content)
  })

  it('makes a transaction id of its own for a message without a send id', async () => {
    fetchMock.mockImplementation(async () => json({ event_id: '$sent' }))

    await (await client()).sendMessage('user-token', ROOM, content)
    await (await client()).sendMessage('user-token', ROOM, content)

    const ids = calls().map(({ url }) => url.split('/').at(-1)!)
    expect(ids.every((id) => /^[0-9a-f-]{36}$/.test(id))).toBe(true)
    expect(ids[0]).not.toBe(ids[1])
  })
})

/** A chat server that keeps what is sent and reads it back by type. Like the real one for a token without a
 *  device, it remembers a transaction id for that token only. */
function fakeChat() {
  const events: { event_id: string; type: string; sender: string; origin_server_ts: number; content: Record<string, unknown> }[] = []
  const transactions = new Map<string, string>()
  let puts = 0
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(url)
    const token = new Headers(init!.headers).get('Authorization')!
    if (pathname.endsWith('/account/whoami')) return json({ user_id: ANNA })
    if (pathname.endsWith('/messages')) {
      const { types } = JSON.parse(searchParams.get('filter')!) as { types: string[] }
      return json({ chunk: events.filter((event) => types.includes(event.type)).reverse() })
    }
    puts += 1
    const transaction = `${token} ${pathname}`
    let eventId = transactions.get(transaction)
    if (!eventId) {
      eventId = `$event${events.length + 1}`
      const type = decodeURIComponent(pathname.split('/').at(-2)!)
      events.push({ event_id: eventId, type, sender: ANNA, origin_server_ts: Date.now(), content: JSON.parse(init!.body as string) })
      transactions.set(transaction, eventId)
    }
    return json({ event_id: eventId })
  })
  return { events, puts: () => puts }
}

describe('a send that is repeated', () => {
  const content = { msgtype: 'm.file', body: 'a.pdf', url: 'mxc://matrix.test/a' }

  it.each([
    ['with another token of the person', async () => {}],
    ['by another process of the app', async () => (await import('./matrix-client')).__resetMatrixCachesForTests()],
  ])('%s gives the first message and sends nothing', async (_name, between) => {
    const chat = fakeChat()

    const first = await (await client()).sendMessage('token-a', ROOM, content, 'key-1')
    await between()
    const second = await (await client()).sendMessage('token-b', ROOM, content, 'key-1')

    expect([second, chat.puts(), chat.events.length]).toEqual([first, 1, 1])
  })

  it('gives the first poll for a poll that is sent again with another token, and sends nothing', async () => {
    const chat = fakeChat()
    const poll = { [POLL_START]: { question: 'Which day?' } }

    const first = await (await client()).sendPollEvent('token-a', ROOM, POLL_START, poll, 'key-1')
    const second = await (await client()).sendPollEvent('token-b', ROOM, POLL_START, poll, 'key-1')

    expect([second, chat.puts(), chat.events.length]).toEqual([first, 1, 1])
    expect(chat.events[0]!.content).toEqual({ ...poll, [SEND_ID]: 'key-1' })
  })

  it.each([
    ['text', 'm.room.message', (mc: Awaited<ReturnType<typeof client>>) => mc.sendMessage('token-a', ROOM, { a: 1 }, 'key-1', true)],
    ['poll', POLL_START, (mc: Awaited<ReturnType<typeof client>>) => mc.sendPollEvent('token-a', ROOM, POLL_START, { a: 1 }, 'key-1', true)],
  ])('makes one call for the first try of a %s, also when the chat server cannot be read', async (_name, type, send) => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init!.method === 'PUT' ? json({ event_id: '$sent' }) : json({ errcode: 'M_UNKNOWN' }, 500)
    )

    await expect(send(await client())).resolves.toBe('$sent')

    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit]
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(new URL(url).pathname).toBe(`/_matrix/client/v3/rooms/${encodeURIComponent(ROOM)}/send/${type}/key-1`)
    expect(JSON.parse(init.body as string)).toEqual({ a: 1, [SEND_ID]: 'key-1' })
  })

  it('finds the first try when the same send is then made again', async () => {
    const chat = fakeChat()

    const first = await (await client()).sendMessage('token-a', ROOM, content, 'key-1', true)
    const second = await (await client()).sendMessage('token-b', ROOM, content, 'key-1')

    expect([second, chat.puts(), chat.events.length]).toEqual([first, 1, 1])
  })

  it.each([
    ['a text', (mc: Awaited<ReturnType<typeof client>>) => mc.sendMessage('token-a', ROOM, { msgtype: 'm.text', body: 'yes' })],
    ['a poll', (mc: Awaited<ReturnType<typeof client>>) => mc.sendPollEvent('token-a', ROOM, POLL_START, { [POLL_START]: {} })],
  ])('sends %s without a send id twice when it is asked twice', async (_name, send) => {
    const chat = fakeChat()

    await send(await client())
    await send(await client())

    expect(chat.events).toHaveLength(2)
    expect(chat.events.map((event) => SEND_ID in event.content)).toEqual([false, false])
  })
})

describe('MatrixClient: whether a message of the person holds a file', () => {
  const theirs = message('$ben', { ...photoContent, url: 'mxc://matrix.test/theirs' }, { sender: '@ben:matrix.test' })

  /** The chat server: who the token is, and one page of the messages of the room. */
  function room(page: () => Response) {
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/account/whoami') ? json({ user_id: ANNA }) : page()))
  }

  it.each<[what: string, mxcs: string[], held: boolean]>([
    ['the one file of a message', ['mxc://matrix.test/photo1'], true],
    ['a later file of a group', ['mxc://matrix.test/new', 'mxc://matrix.test/b'], true],
    ['no file of any message', ['mxc://matrix.test/new'], false],
    ['a file in the message of another person', ['mxc://matrix.test/theirs'], false],
  ])('answers for %s', async (_what, mxcs, held) => {
    room(() => json({ chunk: [theirs, plain, redacted, photo, several] }))

    await expect((await client()).holdsFile('user-token', ROOM, mxcs)).resolves.toBe(held)
  })

  it('reads the newest messages of the person, as the person', async () => {
    room(() => json({ chunk: [] }))

    await (await client()).holdsFile('user-token', ROOM, ['mxc://matrix.test/a'])

    const [url, init] = fetchMock.mock.calls[1]!
    expect(new URL(url).pathname).toBe(`/_matrix/client/v3/rooms/${encodeURIComponent(ROOM)}/messages`)
    expect(JSON.parse(new URL(url).searchParams.get('filter')!)).toEqual({ types: ['m.room.message'], senders: [ANNA] })
    expect(init!.headers).toMatchObject({ Authorization: 'Bearer user-token' })
  })

  it('gives no answer when the messages cannot be read', async () => {
    room(() => json({ errcode: 'M_UNKNOWN' }, 500))

    await expect((await client()).holdsFile('user-token', ROOM, ['mxc://matrix.test/a'])).rejects.toThrow('500')
  })
})
