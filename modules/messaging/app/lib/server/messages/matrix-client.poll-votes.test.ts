// Reading a poll with all its votes and sending poll events: the in-process client and the service twin.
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
const POLL = '$ab/cd+ef:matrix.test'
const BASE = 'http://matrix.test:8008/_matrix/client'
const ROOM_URL = `${BASE}/v3/rooms/${encodeURIComponent(ROOM)}`
const EVENT_URL = `${ROOM_URL}/event/${encodeURIComponent(POLL)}`
const LEVELS_URL = `${ROOM_URL}/state/m.room.power_levels/`
const RELATIONS_URL = `${BASE}/v1/rooms/${encodeURIComponent(ROOM)}/relations/${encodeURIComponent(POLL)}/m.reference?limit=500`

const START = 'org.matrix.msc3381.poll.start'
const RESPONSE = 'org.matrix.msc3381.poll.response'
const END = 'org.matrix.msc3381.poll.end'
const TEXT = 'org.matrix.msc1767.text'

const CREATOR = '@creator:matrix.test'
const OTHER = '@other:matrix.test'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const start = {
  event_id: POLL,
  sender: CREATOR,
  type: START,
  origin_server_ts: 10,
  content: {
    [START]: {
      kind: 'org.matrix.msc3381.poll.disclosed',
      max_selections: 1,
      question: { [TEXT]: 'Which day?' },
      answers: [{ id: '1', [TEXT]: 'Monday' }, { id: '2', [TEXT]: 'Tuesday' }],
    },
  },
}
const PARSED = {
  question: 'Which day?',
  answers: [{ id: '1', text: 'Monday' }, { id: '2', text: 'Tuesday' }],
  maxSelections: 1,
  hidden: false,
}

const vote = (id: string, content: unknown, sender = OTHER, ts = 20) => ({
  event_id: id,
  sender,
  type: RESPONSE,
  origin_server_ts: ts,
  content,
})
const chosen = (...answers: string[]) => ({ [RESPONSE]: { answers } })
const end = (sender: string, ts: number) => ({
  event_id: `$end-${ts}`,
  sender,
  type: END,
  origin_server_ts: ts,
  content: { [END]: {} },
})

let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>

beforeEach(() => {
  fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json({}))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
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
const urls = () => fetchMock.mock.calls.map(([url]) => url)

/** A chat server with one poll: the start event, its relations in pages, and the power levels of the room. */
function serve({ event = start as unknown, pages = [[]] as unknown[][], levels = {} as unknown } = {}): void {
  fetchMock.mockImplementation(async (url: string) => {
    if (url.includes('/event/')) return json(event)
    if (!url.includes('/relations/')) return json(levels)
    const n = Number(new URL(url).searchParams.get('from')?.slice(1) ?? 0)
    return json({ chunk: pages[n], ...(n + 1 < pages.length ? { next_batch: `p${n + 1}` } : {}) })
  })
}

const read = async () => (await client()).getPoll('user-token', ROOM, POLL)
const readWith = async (relations: unknown[], levels: unknown = {}) => {
  serve({ pages: [relations], levels })
  return read()
}

describe('MatrixClient.getPoll', () => {
  it('reads the start event and its relations as the user, every id encoded', async () => {
    serve({ pages: [[vote('$v1', chosen('1'))]] })

    await expect(read()).resolves.toStrictEqual({
      poll: PARSED,
      sender: CREATOR,
      endedAt: null,
      votes: [{ eventId: '$v1', sender: OTHER, ts: 20, answers: ['1'] }],
    })
    expect(urls()).toEqual([EVENT_URL, RELATIONS_URL])
    expect([call(0).auth, call(1).auth]).toEqual(['Bearer user-token', 'Bearer user-token'])
  })

  it('joins the pages of the relations, following next_batch', async () => {
    serve({ pages: [[vote('$v1', chosen('1'))], [vote('$v2', chosen('2'), CREATOR)]] })
    const data = await read()

    expect(data?.votes.map((v) => v.eventId)).toEqual(['$v1', '$v2'])
    expect(urls()).toEqual([EVENT_URL, RELATIONS_URL, `${RELATIONS_URL}&from=p1`])
  })

  it('accepts exactly 10 pages', async () => {
    serve({ pages: Array.from({ length: 10 }, (_, i) => [vote(`$v${i}`, chosen('1'))]) })

    expect((await read())?.votes).toHaveLength(10)
  })

  it('throws when an 11th page would follow, and does not ask for it', async () => {
    serve({ pages: Array.from({ length: 11 }, (_, i) => [vote(`$v${i}`, chosen('1'))]) })

    await expect(read()).rejects.toThrow(/10 pages/)
    expect(urls().filter((url) => url.includes('/relations/'))).toHaveLength(10)
  })

  it.each([500, 429])('rejects when the second page of the relations answers %i', async (status) => {
    fetchMock.mockResolvedValueOnce(json(start))
    fetchMock.mockResolvedValueOnce(json({ chunk: [vote('$v1', chosen('1'))], next_batch: 'p1' }))
    fetchMock.mockResolvedValueOnce(json({ error: 'no' }, status))

    await expect(read()).rejects.toThrow(`→ ${status}:`)
    expect(urls()).toEqual([EVENT_URL, RELATIONS_URL, `${RELATIONS_URL}&from=p1`])
  })

  it.each([
    ['an empty content', {}],
    ['no content at all', undefined],
    ['a text instead of a list', { [RESPONSE]: { answers: '1' } }],
    ['a number in the list', { [RESPONSE]: { answers: ['1', 2] } }],
  ])('passes a vote with %s on with answers null', async (_name, content) => {
    const data = await readWith([vote('$v1', content)])

    expect(data?.votes).toStrictEqual([{ eventId: '$v1', sender: OTHER, ts: 20, answers: null }])
  })

  it('keeps an empty list and ids that are not answers of the poll', async () => {
    const data = await readWith([vote('$v1', chosen()), vote('$v2', chosen('', '9'))])

    expect(data?.votes.map((v) => v.answers)).toEqual([[], ['', '9']])
  })

  it('counts only response events as votes', async () => {
    const reference = { ...vote('$r', chosen('1')), type: 'm.room.message' }
    const data = await readWith([reference, end(CREATOR, 30), vote('$v1', chosen('1'))])

    expect(data?.votes.map((v) => v.eventId)).toEqual(['$v1'])
  })

  it.each([
    ['a message', { ...start, type: 'm.room.message' }],
    ['a redacted poll', { ...start, unsigned: { redacted_because: { type: 'm.room.redaction' } } }],
    ['a malformed poll', { ...start, content: {} }],
    ['an edit of a poll', { ...start, content: { ...start.content, 'm.relates_to': { rel_type: 'm.replace' } } }],
  ])('answers null for %s and reads no relations', async (_name, event) => {
    serve({ event })

    await expect(read()).resolves.toBeNull()
    expect(urls()).toEqual([EVENT_URL])
  })

  it('answers null when there is no such event', async () => {
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_NOT_FOUND' }, 404))

    await expect(read()).resolves.toBeNull()
  })

  it('throws a refused event read and a refused relations read', async () => {
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_FORBIDDEN' }, 403))
    await expect(read()).rejects.toThrow('→ 403:')

    fetchMock.mockResolvedValueOnce(json(start))
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_FORBIDDEN' }, 403))
    await expect(read()).rejects.toThrow('→ 403:')
  })
})

describe('MatrixClient.getPoll: the end of a poll', () => {
  it('takes the end of the creator without reading the power levels', async () => {
    const data = await readWith([end(CREATOR, 30)])

    expect(data?.endedAt).toBe(30)
    expect(urls()).not.toContain(LEVELS_URL)
  })

  it('ignores the end of somebody below the redaction level', async () => {
    const data = await readWith([end(OTHER, 30)], { users: { [OTHER]: 49 }, redact: 50 })

    expect(data?.endedAt).toBeNull()
    expect(urls()).toContain(LEVELS_URL)
    expect(call(2).auth).toBe('Bearer user-token')
  })

  it.each([
    ['a level of their own', { users: { [OTHER]: 50 }, redact: 50 }],
    ['the default level of users', { users_default: 25, redact: 25 }],
    ['the usual redaction level of 50', { users: { [OTHER]: 50 } }],
  ])('takes the end of somebody who reaches it by %s', async (_name, levels) => {
    expect((await readWith([end(OTHER, 30)], levels))?.endedAt).toBe(30)
  })

  it('ignores a stranger when the room names no level at all', async () => {
    expect((await readWith([end(OTHER, 30)], {}))?.endedAt).toBeNull()
  })

  it('takes the earliest of the valid ends', async () => {
    const data = await readWith([end(CREATOR, 50), end('@mod:matrix.test', 30), end(OTHER, 20)], {
      users: { '@mod:matrix.test': 100 },
    })

    expect(data?.endedAt).toBe(30)
  })

  it('throws when the power levels cannot be read', async () => {
    fetchMock.mockResolvedValueOnce(json(start))
    fetchMock.mockResolvedValueOnce(json({ chunk: [end(OTHER, 30)] }))
    fetchMock.mockResolvedValueOnce(json({ error: 'boom' }, 500))

    await expect(read()).rejects.toThrow('→ 500:')
  })
})

describe('MatrixClient.sendPollEvent', () => {
  it.each([START, RESPONSE, END])('PUTs a %s event with a transaction id', async (type) => {
    fetchMock.mockResolvedValueOnce(json({ event_id: '$sent' }))
    const content = { [type]: { answers: ['1'] } }

    await expect((await client()).sendPollEvent('user-token', ROOM, type, content)).resolves.toBe('$sent')

    const sent = call()
    const prefix = `${ROOM_URL}/send/${type}/`
    expect([sent.method, sent.auth]).toEqual(['PUT', 'Bearer user-token'])
    expect(sent.url.startsWith(prefix)).toBe(true)
    expect(sent.url.slice(prefix.length)).toMatch(/^[^/]+$/)
    expect(JSON.parse(sent.body as string)).toEqual(content)
  })

  it.each(['m.room.message', 'm.room.redaction', 'org.matrix.msc3381.poll.start/x', ''])(
    'refuses the type %j before a request goes out',
    async (type) => {
      await expect((await client()).sendPollEvent('user-token', ROOM, type, {})).rejects.toThrow('poll event type')
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it.each([403, 429])('throws a %i of the chat server with its status in the message', async (status) => {
    fetchMock.mockResolvedValueOnce(json({ error: 'no' }, status))

    await expect((await client()).sendPollEvent('user-token', ROOM, RESPONSE, {})).rejects.toThrow(`→ ${status}:`)
  })
})

describe('service twin: polls go through messages.list and messages.send', () => {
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

  it('getPoll asks messages.list for one pollId and passes null answers and a null end on', async () => {
    const poll = { poll: PARSED, sender: CREATOR, endedAt: null, votes: [{ eventId: '$v', sender: OTHER, ts: 20, answers: null }] }
    fetchMock.mockResolvedValueOnce(json({ poll }))

    await expect((await twin()).getPoll('user-token', ROOM, POLL)).resolves.toStrictEqual(poll)
    expect(call().url).toBe('http://leaf.test:8080/api/v1/messages/list')
    expect(JSON.parse(call().body as string)).toEqual({ userToken: 'user-token', roomId: ROOM, pollId: POLL })
  })

  it('getPoll resolves null only for an explicit null', async () => {
    fetchMock.mockResolvedValueOnce(json({ poll: null }))

    await expect((await twin()).getPoll('user-token', ROOM, POLL)).resolves.toBeNull()
  })

  it('getPoll treats an answer without a poll key as an error', async () => {
    fetchMock.mockResolvedValueOnce(json({ messages: [], end: 'END' }))

    await expect((await twin()).getPoll('user-token', ROOM, POLL)).rejects.toThrow('without a poll')
  })

  it('getPollEndIds asks messages.list for the ends of one pollId', async () => {
    fetchMock.mockResolvedValueOnce(json({ ends: ['$end'] }))

    await expect((await twin()).getPollEndIds('user-token', ROOM, POLL)).resolves.toEqual(['$end'])
    expect(call().url).toBe('http://leaf.test:8080/api/v1/messages/list')
    expect(JSON.parse(call().body as string)).toEqual({ userToken: 'user-token', roomId: ROOM, pollId: POLL, ends: true })
  })

  it('getPollEndIds treats the answer of a service that does not know the field as an error', async () => {
    fetchMock.mockResolvedValueOnce(json({ poll: null }))

    await expect((await twin()).getPollEndIds('user-token', ROOM, POLL)).rejects.toThrow('without the ends')
  })

  it('sendPollEvent asks messages.send with the type', async () => {
    fetchMock.mockResolvedValueOnce(json({ eventId: '$sent' }))

    await expect((await twin()).sendPollEvent('user-token', ROOM, RESPONSE, { a: 1 })).resolves.toBe('$sent')
    expect(call().url).toBe('http://leaf.test:8080/api/v1/messages/send')
    expect(JSON.parse(call().body as string)).toEqual({ userToken: 'user-token', roomId: ROOM, type: RESPONSE, content: { a: 1 } })
  })

  it('sendPollEvent refuses another type before the leaf is called', async () => {
    await expect((await twin()).sendPollEvent('user-token', ROOM, 'm.room.message', {})).rejects.toThrow('poll event type')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([403, 429])('keeps a %i of the leaf as the status of the error', async (status) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const mc = await twin()
    fetchMock.mockResolvedValueOnce(json({ success: false }, status))
    await expect(mc.getPoll('user-token', ROOM, POLL)).rejects.toMatchObject({ status })
    fetchMock.mockResolvedValueOnce(json({ success: false }, status))
    await expect(mc.sendPollEvent('user-token', ROOM, RESPONSE, {})).rejects.toMatchObject({ status })
  })

  it('retries a lost read once and never a send', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const mc = await twin()

    await expect(mc.getPoll('user-token', ROOM, POLL)).rejects.toThrow('fetch failed')
    expect(fetchMock).toHaveBeenCalledTimes(2)

    fetchMock.mockClear()
    await expect(mc.sendPollEvent('user-token', ROOM, RESPONSE, {})).rejects.toThrow('fetch failed')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
