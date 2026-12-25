// Leaf side of files in the conversation: the entries of sync and history, the files of one event, and the
// download in the base64 envelope.
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMatrixClient } from '../src/matrix/matrix-client.ts'
import { OPERATIONS } from '../src/operations.ts'
import { dispatchOp } from '../src/http/dispatch.ts'
import { buildEnvDeps } from '../src/http/deps.ts'

const ROOM = '!room42:matrix.test'
const ANNA = '@anna:matrix.test'
const POLL_START = 'org.matrix.msc3381.poll.start'
const GROUP = 'org.gremion.message.files'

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
const photo = message('$photo', photoContent)
const several = message('$group', {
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
})
const redacted = message('$kept', photoContent, { unsigned: { redacted_because: {} } })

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

const fetchMock = vi.fn()
beforeEach(() => {
  process.env.MATRIX_URL = 'http://synapse.internal:8008'
  process.env.SYNAPSE_ADMIN_TOKEN = 'admtok'
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

const client = () => createMatrixClient({ baseUrl: 'http://synapse.internal:8008', adminToken: 'admtok' })

const run = (id: string, body: Record<string, unknown>) =>
  dispatchOp(OPERATIONS.find((o) => o.op === id)!, body, buildEnvDeps())

async function fromSync(events: unknown[]) {
  fetchMock.mockImplementation((url: string) =>
    Promise.resolve(
      url.includes('/notifications')
        ? json({ notifications: [] })
        : json({ next_batch: 's1', rooms: { join: { [ROOM]: { timeline: { events } } } } }),
    ),
  )
  return (await client().sync('user-token', 's0')).rooms[0]!.events
}

async function fromHistory(chunk: unknown[]) {
  fetchMock.mockResolvedValueOnce(json({ chunk, end: 'END' }))
  return (await client().getMessages('user-token', ROOM)).messages
}

describe('the leaf: files in sync and history', () => {
  it.each([
    ['sync', fromSync],
    ['the history', fromHistory],
  ])('%s gives a photo and a group with their files and without an address', async (_name, read) => {
    const events = await read([photo, several])

    expect(events).toEqual([photoEntry, groupEntry])
    expect(JSON.stringify(events)).not.toContain('mxc:')
  })

  it('a poll keeps its question, whatever stands beside it', async () => {
    const poll = {
      ...message('$poll', {
        ...photoContent,
        'org.matrix.msc3381.poll.start': {
          kind: 'org.matrix.msc3381.poll.disclosed',
          question: { 'org.matrix.msc1767.text': 'Which day?' },
          answers: [{ id: '1', 'org.matrix.msc1767.text': 'Monday' }],
        },
      }),
      type: 'org.matrix.msc3381.poll.start',
    }

    const [shown] = await fromHistory([poll])

    expect(shown!.body).toBe('Which day?')
    expect(shown).not.toHaveProperty('files')
  })

  it('a redacted message has no files', async () => {
    const events = await fromHistory([redacted])

    expect([events[0]!.deleted, events[0]!.body, events[0]!.files]).toEqual([true, '', undefined])
  })
})

describe('the leaf: files of one event', () => {
  const read = async (event: unknown) => {
    fetchMock.mockResolvedValueOnce(json(event))
    const answer = await run('messages.list', { userToken: 'tok', roomId: ROOM, eventId: '$e' })
    return (answer.body as { event: Record<string, unknown> }).event
  }

  it('messages.list with an eventId gives them with their address', async () => {
    expect(await read(photo)).toEqual({
      sender: ANNA,
      type: 'm.room.message',
      deleted: false,
      files: [{ mxc: 'mxc://matrix.test/photo1', name: 'foto.jpg', type: 'image/jpeg', view: 'image', size: 5, width: 4, height: 3 }],
    })
  })

  it.each([
    ['a redacted message', redacted],
    ['an event of another type', { ...photo, type: 'org.example.note' }],
    ['a text message', message('$t', { msgtype: 'm.text', body: 'hello' })],
  ])('%s has no files', async (_name, event) => {
    expect(await read(event)).not.toHaveProperty('files')
  })
})

describe('the leaf: the download', () => {
  const download = () => run('messages.media.download', { mxcUri: 'mxc://matrix.test/abc' })

  it('passes the stream of the chat server on, with its length', async () => {
    fetchMock.mockResolvedValueOnce(new Response('BYTES', { status: 200, headers: { 'content-type': 'image/gif', 'content-length': '5' } }))

    const file = await client().downloadMedia('mxc://matrix.test/abc')

    expect([file!.size, file!.contentType, await new Response(file!.body).text()]).toEqual([5, 'image/gif', 'BYTES'])
    expect(fetchMock.mock.calls[0]![1].headers).toEqual({ Authorization: 'Bearer admtok', 'Accept-Encoding': 'identity' })
  })

  it('answers the base64 envelope', async () => {
    fetchMock.mockResolvedValueOnce(new Response('BYTES', { status: 200, headers: { 'content-type': 'image/gif' } }))

    expect(await download()).toEqual({
      status: 200,
      body: { data: Buffer.from('BYTES').toString('base64'), contentType: 'image/gif' },
    })
  })

  it('answers { data: null } for a file that is gone', async () => {
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_NOT_FOUND' }, 404))

    expect(await download()).toEqual({ status: 200, body: { data: null } })
  })

  it('answers 502 for any other failure', async () => {
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_UNKNOWN' }, 500))

    expect((await download()).status).toBe(502)
  })
})

describe('the leaf: sending a file', () => {
  const content = { msgtype: 'm.image', body: 'a.jpg', filename: 'a.jpg', url: 'mxc://matrix.test/a' }
  const sent = () => fetchMock.mock.calls[0]! as [string, RequestInit]
  const send = (body: Record<string, unknown>) =>
    run('messages.send', { userToken: 'tok', roomId: ROOM, content, ...body })

  const who = () => json({ user_id: ANNA })

  it('looks for an earlier send, then sends the content with the send id in it and as the transaction id', async () => {
    fetchMock.mockResolvedValueOnce(who())
    fetchMock.mockResolvedValueOnce(json({ chunk: [] }))
    fetchMock.mockResolvedValueOnce(json({ event_id: '$sent' }))

    expect(await send({ txnId: 'send-1' })).toEqual({ status: 200, body: { eventId: '$sent' } })

    const calls = fetchMock.mock.calls as [string, RequestInit][]
    expect(calls.map(([url, init]) => `${init.method} ${new URL(url).pathname}`)).toEqual([
      'GET /_matrix/client/v3/account/whoami',
      `GET /_matrix/client/v3/rooms/${encodeURIComponent(ROOM)}/messages`,
      `PUT /_matrix/client/v3/rooms/${encodeURIComponent(ROOM)}/send/m.room.message/send-1`,
    ])
    expect(JSON.parse(new URL(calls[1]![0]).searchParams.get('filter')!)).toEqual({ types: ['m.room.message'], senders: [ANNA] })
    expect(JSON.parse(calls[2]![1].body as string)).toEqual({ ...content, 'org.gremion.send_id': 'send-1' })
  })

  it('answers a repeat with another token of the person with the first message and sends nothing', async () => {
    const events: Record<string, unknown>[] = []
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith('/account/whoami')) return who()
      if (init.method === 'GET') return json({ chunk: events })
      const event = { event_id: `$event${events.length + 1}`, sender: ANNA, origin_server_ts: Date.now(), content: JSON.parse(init.body as string) }
      events.unshift(event)
      return json({ event_id: event.event_id })
    })

    const first = await send({ userToken: 'token-a', txnId: 'key-1' })
    const second = await send({ userToken: 'token-b', txnId: 'key-1' })

    expect([second, events.length]).toEqual([first, 1])
  })

  it('looks for an earlier poll before it sends one with a send id', async () => {
    const events: Record<string, unknown>[] = []
    const read: string[][] = []
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith('/account/whoami')) return who()
      if (init.method === 'GET') {
        const { types } = JSON.parse(new URL(url).searchParams.get('filter')!) as { types: string[] }
        read.push(types)
        return json({ chunk: events.filter((event) => types.includes(event.type as string)) })
      }
      const type = decodeURIComponent(new URL(url).pathname.split('/').at(-2)!)
      const event = { event_id: `$poll${events.length + 1}`, type, sender: ANNA, origin_server_ts: Date.now(), content: JSON.parse(init.body as string) }
      events.unshift(event)
      return json({ event_id: event.event_id })
    })
    const poll = { type: POLL_START, content: { [POLL_START]: {} }, txnId: 'key-1' }

    const first = await send({ userToken: 'token-a', ...poll })
    const second = await send({ userToken: 'token-b', ...poll })

    expect([second, events.length, read]).toEqual([first, 1, [[POLL_START], [POLL_START]]])
  })

  it.each<[string, string, Record<string, unknown>]>([
    ['text', 'm.room.message', {}],
    ['poll', POLL_START, { type: POLL_START }],
  ])('makes one call for the first try of a %s, also when the chat server cannot be read', async (_name, type, more) => {
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) =>
      init.method === 'PUT' ? json({ event_id: '$sent' }) : json({ errcode: 'M_UNKNOWN' }, 500)
    )

    const answer = await send({ ...more, txnId: 'key-1', firstTry: true })

    expect(answer).toEqual({ status: 200, body: { eventId: '$sent' } })
    const calls = fetchMock.mock.calls as [string, RequestInit][]
    expect(calls.map(([url, init]) => `${init.method} ${new URL(url).pathname}`)).toEqual([
      `PUT /_matrix/client/v3/rooms/${encodeURIComponent(ROOM)}/send/${type}/key-1`,
    ])
    expect(JSON.parse(calls[0]![1].body as string)['org.gremion.send_id']).toBe('key-1')
  })

  it('looks first unless the request says in so many words that it is a first try', async () => {
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith('/account/whoami')) return who()
      return init.method === 'GET' ? json({ chunk: [] }) : json({ event_id: '$sent' })
    })

    await send({ txnId: 'key-1', firstTry: 'true' })

    expect((fetchMock.mock.calls as [string, RequestInit][]).map(([, init]) => init.method)).toEqual(['GET', 'GET', 'PUT'])
  })

  it('makes a transaction id of its own without one', async () => {
    fetchMock.mockResolvedValueOnce(json({ event_id: '$sent' }))

    await send({})

    expect(sent()[0]).toMatch(/\/send\/m\.room\.message\/[0-9a-f-]{36}$/)
  })

  it.each([403, 429])('keeps a %i of a file message, from the read of the earlier messages', async (status) => {
    fetchMock.mockResolvedValueOnce(who())
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_X' }, status))

    expect((await send({ txnId: 'send-1' })).status).toBe(status)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([403, 429])('keeps a %i of a file message, from the send', async (status) => {
    fetchMock.mockResolvedValueOnce(who())
    fetchMock.mockResolvedValueOnce(json({ chunk: [] }))
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_X' }, status))

    expect((await send({ txnId: 'send-1' })).status).toBe(status)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  // The app logs the body of an error answer, and the lookup names the chat id in the query of its read.
  it('names no chat id in the error of a failed read', async () => {
    fetchMock.mockResolvedValueOnce(who())
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_FORBIDDEN' }, 403))

    const answer = await send({ txnId: 'send-1' })

    expect(answer.status).toBe(403)
    expect(JSON.stringify(answer.body)).toContain('403')
    expect(JSON.stringify(answer.body)).not.toMatch(/anna|senders|filter/)
  })

  it.each([403, 429])('answers 502 for a %i of a message without a send id, as before', async (status) => {
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_X' }, status))

    expect((await send({})).status).toBe(502)
  })

  it('uploads without a name in the address when there is none', async () => {
    fetchMock.mockResolvedValueOnce(json({ content_uri: 'mxc://matrix.test/new' }))

    const answer = await run('messages.media.upload', { userToken: 'tok', mimeType: 'image/png', filename: '', data: 'AAAA' })

    expect(answer).toEqual({ status: 200, body: { mxc: 'mxc://matrix.test/new' } })
    expect(sent()[0]).toBe('http://synapse.internal:8008/_matrix/media/v3/upload')
  })

  it('names the errcode of a refused upload', async () => {
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_USER_LIMIT_EXCEEDED' }, 403))

    const answer = await run('messages.media.upload', { userToken: 'tok', mimeType: 'image/png', filename: '', data: 'AAAA' })

    expect(answer).toEqual({
      status: 502,
      body: { success: false, error: 'Media upload failed: 403 M_USER_LIMIT_EXCEEDED' },
    })
  })
})

describe('the leaf: whether a message of the person holds a file', () => {
  const ask = (files: unknown) => run('messages.list', { userToken: 'tok', roomId: ROOM, files })
  const room = (page: () => Response) =>
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/account/whoami') ? json({ user_id: ANNA }) : page()))

  it.each<[mxcs: string[], held: boolean]>([
    [['mxc://matrix.test/b'], true],
    [['mxc://matrix.test/new'], false],
  ])('messages.list with the files %j answers held %s', async (mxcs, held) => {
    room(() => json({ chunk: [photo, several] }))

    expect(await ask(mxcs)).toEqual({ status: 200, body: { held } })
  })

  it('answers 502 when the messages cannot be read', async () => {
    room(() => json({ errcode: 'M_UNKNOWN' }, 500))

    expect((await ask(['mxc://matrix.test/b'])).status).toBe(502)
  })
})

describe.each([
  ['the file parser', 'file-events.ts', 'files/file-events.ts'],
  ['the lookup of an earlier send', 'send-once.ts', 'send-once.ts'],
])('%s of the leaf', (_what, leaf, app) => {
  const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

  it('is the same as the one of the app', () => {
    expect(source(`../src/matrix/${leaf}`)).toBe(source(`../app/lib/server/messages/${app}`))
  })
})
