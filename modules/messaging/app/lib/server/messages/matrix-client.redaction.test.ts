// Reading a single message, redacting it, and reporting deleted messages in history and sync.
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
// A slash in the id: an id that is not URL-encoded would change the request path.
const EVENT = '$ab/cd+ef:matrix.test'
const ROOM_URL = `http://matrix.test:8008/_matrix/client/v3/rooms/${encodeURIComponent(ROOM)}`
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
// Empty body but never redacted: must not be taken for a deleted one.
const emptyMessage = {
  event_id: '$empty',
  sender: '@a:matrix.test',
  type: 'm.room.message',
  content: { msgtype: 'm.text', body: '' },
  origin_server_ts: 11,
}

let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>

beforeEach(() => {
  fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json({}))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const client = async () => (await import('./matrix-client')).getMatrixClient()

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

describe('MatrixClient: redacted messages in history and sync', () => {
  it('getMessages marks a redacted message deleted, with an empty body and no url', async () => {
    fetchMock.mockResolvedValueOnce(json({ chunk: [redactedMessage, emptyMessage], end: 'END' }))
    const { messages } = await (await client()).getMessages('user-token', ROOM)

    expect(messages[0]).toMatchObject({ eventId: '$gone', deleted: true, body: '' })
    expect(messages[0]?.url).toBeUndefined()
    expect(messages[1]?.deleted).toBeFalsy()
  })

  it('sync marks a redacted message deleted', async () => {
    serveSync([redactedMessage, emptyMessage])
    const res = await (await client()).sync('user-token')

    const events = res.rooms[0]?.events ?? []
    expect(events[0]).toMatchObject({ eventId: '$gone', deleted: true, body: '' })
    expect(events[0]?.url).toBeUndefined()
    expect(events[1]?.deleted).toBeFalsy()
  })

  it('history and sync blank a redacted message that still carries content', async () => {
    const leftover = { ...redactedMessage, content: { msgtype: 'm.text', body: 'left over', url: 'mxc://matrix.test/abc' } }
    const mc = await client()
    fetchMock.mockResolvedValueOnce(json({ chunk: [leftover], end: 'END' }))
    const history = await mc.getMessages('user-token', ROOM)
    serveSync([leftover])
    const live = await mc.sync('user-token')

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
    const res = await (await client()).sync('user-token')

    expect(res.rooms[0]).toMatchObject({ redactions: ['$one', '$two'], events: [] })
  })

  it('sync always carries redactions, empty when there is none', async () => {
    serveSync([emptyMessage])
    const res = await (await client()).sync('user-token')

    expect(res.rooms[0]).toMatchObject({ redactions: [] })
  })
})

describe('MatrixClient.getEvent / redactEvent (user token)', () => {
  it('getEvent GETs the single event with every id URL-encoded', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ event_id: EVENT, sender: '@a:matrix.test', type: 'm.room.message', content: { msgtype: 'm.text', body: 'hi' } }),
    )
    const event = await (await client()).getEvent('user-token', ROOM, EVENT)

    expect(event).toMatchObject({ sender: '@a:matrix.test', type: 'm.room.message' })
    expect(event?.deleted).toBeFalsy()
    expect(call()).toMatchObject({ url: EVENT_URL, method: 'GET', auth: 'Bearer user-token' })
  })

  it('getEvent reports a redacted event as deleted, and who deleted it', async () => {
    fetchMock.mockResolvedValueOnce(json(redactedMessage))
    const event = await (await client()).getEvent('user-token', ROOM, EVENT)

    expect(event).toMatchObject({ sender: '@a:matrix.test', type: 'm.room.message', deleted: true, redactedBy: '@a:matrix.test' })
  })

  it('getEvent answers null on 404 and throws on 403', async () => {
    const mc = await client()
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_NOT_FOUND' }, 404))
    await expect(mc.getEvent('user-token', ROOM, EVENT)).resolves.toBeNull()
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_FORBIDDEN' }, 403))
    await expect(mc.getEvent('user-token', ROOM, EVENT)).rejects.toThrow(/403/)
  })

  it('redactEvent PUTs the redaction with a transaction id and the reason', async () => {
    fetchMock.mockResolvedValueOnce(json({ event_id: '$redaction' }))
    await (await client()).redactEvent('user-token', ROOM, EVENT, 'off topic')

    const sent = call()
    expect(sent.method).toBe('PUT')
    expect(sent.auth).toBe('Bearer user-token')
    expect(sent.url.startsWith(REDACT_PREFIX)).toBe(true)
    expect(sent.url.slice(REDACT_PREFIX.length)).toMatch(/^[^/]+$/)
    expect(JSON.parse(sent.body as string)).toEqual({ reason: 'off topic' })
  })

  it('redactEvent sends an empty object without a reason, with a new transaction id each time', async () => {
    fetchMock.mockImplementation(async () => json({ event_id: '$redaction' }))
    const mc = await client()
    await mc.redactEvent('user-token', ROOM, EVENT)
    await mc.redactEvent('user-token', ROOM, EVENT)

    expect(JSON.parse(call(0).body as string)).toEqual({})
    expect(call(1).url).not.toBe(call(0).url)
  })

  it('redactEvent throws on 403', async () => {
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_FORBIDDEN' }, 403))
    await expect((await client()).redactEvent('user-token', ROOM, EVENT)).rejects.toThrow(/403/)
  })
})

describe('MatrixClient.getEventAsAdmin / redactEventAsAdmin (admin bot token)', () => {
  it('getEventAsAdmin reads the event with the admin token', async () => {
    fetchMock.mockResolvedValueOnce(json(redactedMessage))
    const event = await (await client()).getEventAsAdmin(ROOM, EVENT)

    expect(event).toMatchObject({ sender: '@a:matrix.test', type: 'm.room.message', deleted: true })
    expect(call()).toMatchObject({ url: EVENT_URL, method: 'GET', auth: 'Bearer admin-token' })
  })

  it('getEventAsAdmin answers null on 404 and throws on 403', async () => {
    const mc = await client()
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_NOT_FOUND' }, 404))
    await expect(mc.getEventAsAdmin(ROOM, EVENT)).resolves.toBeNull()
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_FORBIDDEN' }, 403))
    await expect(mc.getEventAsAdmin(ROOM, EVENT)).rejects.toThrow(/403/)
  })

  it('redactEventAsAdmin redacts with the admin token and throws on 403', async () => {
    const mc = await client()
    fetchMock.mockResolvedValueOnce(json({ event_id: '$redaction' }))
    await mc.redactEventAsAdmin(ROOM, EVENT, 'moderation')

    const sent = call()
    expect(sent.method).toBe('PUT')
    expect(sent.auth).toBe('Bearer admin-token')
    expect(sent.url.startsWith(REDACT_PREFIX)).toBe(true)
    expect(sent.url.slice(REDACT_PREFIX.length)).toMatch(/^[^/]+$/)
    expect(JSON.parse(sent.body as string)).toEqual({ reason: 'moderation' })

    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_FORBIDDEN' }, 403))
    await expect(mc.redactEventAsAdmin(ROOM, EVENT)).rejects.toThrow(/403/)
  })
})

describe('service twin: getEvent / redactEvent go to the messages leaf', () => {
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

  it('getEvent resolves the event of the { event } envelope as it is', async () => {
    const event = { sender: '@a:matrix.test', type: 'm.room.message', deleted: false }
    fetchMock.mockResolvedValueOnce(json({ event }))

    await expect((await twin()).getEvent('user-token', ROOM, EVENT)).resolves.toEqual(event)
  })

  it('getEvent resolves null only for an explicit null', async () => {
    fetchMock.mockResolvedValueOnce(json({ event: null }))

    await expect((await twin()).getEvent('user-token', ROOM, EVENT)).resolves.toBeNull()
  })

  it('getEvent treats an answer without an event key as an error', async () => {
    fetchMock.mockResolvedValueOnce(json({}))

    await expect((await twin()).getEvent('user-token', ROOM, EVENT)).rejects.toThrow('without an event')
  })

  it('getEvent and redactEvent keep the status of a refusal of the leaf', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const mc = await twin()
    fetchMock.mockResolvedValueOnce(json({ success: false }, 403))
    await expect(mc.getEvent('user-token', ROOM, EVENT)).rejects.toMatchObject({ status: 403 })
    fetchMock.mockResolvedValueOnce(json({ success: false }, 403))
    await expect(mc.redactEvent('user-token', ROOM, EVENT)).rejects.toMatchObject({ status: 403 })
  })

  it('getEvent asks messages.list for one eventId', async () => {
    fetchMock.mockResolvedValueOnce(json({ event: null }))
    await (await twin()).getEvent('user-token', ROOM, EVENT)

    const sent = call()
    expect(sent.url).toBe('http://leaf.test:8080/api/v1/messages/list')
    expect(JSON.parse(sent.body as string)).toEqual({ userToken: 'user-token', roomId: ROOM, eventId: EVENT })
  })

  it('redactEvent calls messages.redact', async () => {
    await (await twin()).redactEvent('user-token', ROOM, EVENT, 'off topic')

    const sent = call()
    expect(sent.url).toBe('http://leaf.test:8080/api/v1/messages/redact')
    expect(JSON.parse(sent.body as string)).toEqual({ userToken: 'user-token', roomId: ROOM, eventId: EVENT, reason: 'off topic' })
  })
})
