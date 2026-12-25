// Leaf side of reading a single message, redacting it, and reporting deleted messages.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createMatrixClient } from '../src/matrix/matrix-client.ts'
import { OPERATIONS } from '../src/operations.ts'
import { dispatchOp } from '../src/http/dispatch.ts'
import { buildEnvDeps } from '../src/http/deps.ts'

const BASE = 'http://synapse.internal:8008'
const ROOM = '!room42:matrix.test'
// A slash in the id: an id that is not URL-encoded would change the request path.
const EVENT = '$ab/cd+ef:matrix.test'
const ROOM_URL = `${BASE}/_matrix/client/v3/rooms/${encodeURIComponent(ROOM)}`
const EVENT_URL = `${ROOM_URL}/event/${encodeURIComponent(EVENT)}`
const REDACT_PREFIX = `${ROOM_URL}/redact/${encodeURIComponent(EVENT)}/`

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const redactedMessage = {
  event_id: '$gone',
  sender: '@a:matrix.test',
  type: 'm.room.message',
  content: {},
  unsigned: { redacted_because: { type: 'm.room.redaction', sender: '@a:matrix.test' } },
  origin_server_ts: 10,
}
const emptyMessage = {
  event_id: '$empty',
  sender: '@a:matrix.test',
  type: 'm.room.message',
  content: { msgtype: 'm.text', body: '' },
  origin_server_ts: 11,
}

let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>

beforeEach(() => {
  process.env.MATRIX_URL = BASE
  fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json({}))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

const client = () => createMatrixClient({ baseUrl: BASE })

const call = (n = 0) => {
  const [url, init] = fetchMock.mock.calls[n] as [string, RequestInit | undefined]
  return {
    url,
    method: init?.method ?? 'GET',
    auth: (init?.headers as Record<string, string> | undefined)?.['Authorization'],
    body: init?.body as string | undefined,
  }
}

function serveSync(events: unknown[]): void {
  fetchMock.mockImplementation(async (url: string) =>
    url.includes('/notifications')
      ? json({ notifications: [] })
      : json({ next_batch: 's1', rooms: { join: { [ROOM]: { timeline: { events } } } } }),
  )
}

describe('leaf client: redacted messages in history and sync', () => {
  it('getMessages marks a redacted message deleted, with an empty body and no url', async () => {
    fetchMock.mockResolvedValueOnce(json({ chunk: [redactedMessage, emptyMessage], end: 'END' }))
    const { messages } = await client().getMessages('user-token', ROOM)

    expect(messages[0]).toMatchObject({ eventId: '$gone', deleted: true, body: '' })
    expect(messages[0]?.url).toBeUndefined()
    expect(messages[1]?.deleted).toBeFalsy()
  })

  it('sync marks a redacted message deleted', async () => {
    serveSync([redactedMessage, emptyMessage])
    const res = await client().sync('user-token')

    const events = res.rooms[0]?.events ?? []
    expect(events[0]).toMatchObject({ eventId: '$gone', deleted: true, body: '' })
    expect(events[0]?.url).toBeUndefined()
    expect(events[1]?.deleted).toBeFalsy()
  })

  it('history and sync blank a redacted message that still carries content', async () => {
    const leftover = { ...redactedMessage, content: { msgtype: 'm.text', body: 'left over', url: 'mxc://matrix.test/abc' } }
    fetchMock.mockResolvedValueOnce(json({ chunk: [leftover], end: 'END' }))
    const history = await client().getMessages('user-token', ROOM)
    serveSync([leftover])
    const live = await client().sync('user-token')

    for (const message of [history.messages[0], live.rooms[0]?.events[0]]) {
      expect(message).toMatchObject({ eventId: '$gone', deleted: true, body: '' })
      expect(message?.url).toBeUndefined()
    }
  })

  it('sync reports a live redaction from the top-level redacts and from content.redacts', async () => {
    serveSync([
      { event_id: '$r1', sender: '@a:matrix.test', type: 'm.room.redaction', redacts: '$one', content: {}, origin_server_ts: 20 },
      { event_id: '$r2', sender: '@a:matrix.test', type: 'm.room.redaction', content: { redacts: '$two' }, origin_server_ts: 21 },
    ])
    const res = await client().sync('user-token')

    expect(res.rooms[0]).toMatchObject({ redactions: ['$one', '$two'], events: [] })
  })

  it('sync always carries redactions, empty when there is none', async () => {
    serveSync([emptyMessage])
    const res = await client().sync('user-token')

    expect(res.rooms[0]).toMatchObject({ redactions: [] })
  })
})

describe('leaf client: getEvent / redactEvent', () => {
  it('getEvent GETs the single event with every id URL-encoded', async () => {
    fetchMock.mockResolvedValueOnce(json(redactedMessage))
    const event = await client().getEvent('user-token', ROOM, EVENT)

    expect(event).toMatchObject({ sender: '@a:matrix.test', type: 'm.room.message', deleted: true })
    expect(call()).toMatchObject({ url: EVENT_URL, method: 'GET', auth: 'Bearer user-token' })
  })

  it('getEvent answers null on 404 and throws on 403', async () => {
    const mc = client()
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_NOT_FOUND' }, 404))
    await expect(mc.getEvent('user-token', ROOM, EVENT)).resolves.toBeNull()
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_FORBIDDEN' }, 403))
    await expect(mc.getEvent('user-token', ROOM, EVENT)).rejects.toThrow(/403/)
  })

  it('redactEvent PUTs the redaction with a transaction id and the reason', async () => {
    fetchMock.mockResolvedValueOnce(json({ event_id: '$redaction' }))
    await client().redactEvent('user-token', ROOM, EVENT, 'off topic')

    const sent = call()
    expect(sent.method).toBe('PUT')
    expect(sent.auth).toBe('Bearer user-token')
    expect(sent.url.startsWith(REDACT_PREFIX)).toBe(true)
    expect(sent.url.slice(REDACT_PREFIX.length)).toMatch(/^[^/]+$/)
    expect(JSON.parse(sent.body as string)).toEqual({ reason: 'off topic' })
  })

  it('redactEvent sends an empty object without a reason and throws on 403', async () => {
    const mc = client()
    fetchMock.mockResolvedValueOnce(json({ event_id: '$redaction' }))
    await mc.redactEvent('user-token', ROOM, EVENT)
    expect(JSON.parse(call().body as string)).toEqual({})

    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_FORBIDDEN' }, 403))
    await expect(mc.redactEvent('user-token', ROOM, EVENT)).rejects.toThrow(/403/)
  })
})

describe('leaf dispatch: single-message read and redaction', () => {
  const run = (id: string, body: Record<string, unknown>) => {
    const op = OPERATIONS.find((o) => o.op === id)
    if (!op) throw new Error(`no such op ${id}`)
    return dispatchOp(op, body, buildEnvDeps())
  }

  it('messages.list with an eventId reads that one event, not the history', async () => {
    fetchMock.mockImplementation(async () => json(redactedMessage))
    const r = await run('messages.list', { userToken: 'tok', roomId: ROOM, eventId: EVENT })

    expect(r.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(call().url).toBe(EVENT_URL)
    expect(JSON.stringify(r.body)).toContain('"sender":"@a:matrix.test"')
    expect(JSON.stringify(r.body)).toContain('"deleted":true')
  })

  it('messages.list with an unknown eventId is not an upstream failure', async () => {
    fetchMock.mockImplementation(async () => json({ errcode: 'M_NOT_FOUND' }, 404))
    const r = await run('messages.list', { userToken: 'tok', roomId: ROOM, eventId: EVENT })

    expect(call().url).toBe(EVENT_URL)
    expect(r.status).toBe(200)
  })

  it('messages.list with an eventId answers exactly the { event } envelope', async () => {
    fetchMock.mockImplementation(async () => json(redactedMessage))
    const hit = await run('messages.list', { userToken: 'tok', roomId: ROOM, eventId: EVENT })
    expect(hit.body).toEqual({
      event: { sender: '@a:matrix.test', type: 'm.room.message', deleted: true, redactedBy: '@a:matrix.test' },
    })

    fetchMock.mockImplementation(async () => json({ errcode: 'M_NOT_FOUND' }, 404))
    const miss = await run('messages.list', { userToken: 'tok', roomId: ROOM, eventId: EVENT })
    expect(miss.body).toEqual({ event: null })
  })

  it.each(['messages.list', 'messages.redact'])('%s passes a 403 of the chat server on as 403', async (op) => {
    fetchMock.mockImplementation(async () => json({ errcode: 'M_FORBIDDEN', error: 'no' }, 403))
    const r = await run(op, { userToken: 'tok', roomId: ROOM, eventId: EVENT })

    expect(r.status).toBe(403)
    expect(r.body).toMatchObject({ success: false })
  })

  it.each(['messages.list', 'messages.redact'])('%s keeps any other chat-server failure a 502', async (op) => {
    fetchMock.mockImplementation(async () => json({ error: 'boom' }, 500))
    const r = await run(op, { userToken: 'tok', roomId: ROOM, eventId: EVENT })

    expect(r.status).toBe(502)
  })

  it('messages.redact PUTs the redaction', async () => {
    fetchMock.mockImplementation(async () => json({ event_id: '$redaction' }))
    const r = await run('messages.redact', { userToken: 'tok', roomId: ROOM, eventId: EVENT, reason: 'off topic' })

    expect(r.status).toBe(200)
    const sent = call()
    expect(sent.method).toBe('PUT')
    expect(sent.auth).toBe('Bearer tok')
    expect(sent.url.startsWith(REDACT_PREFIX)).toBe(true)
    expect(JSON.parse(sent.body as string)).toEqual({ reason: 'off topic' })
  })
})
