// Leaf side of reading a poll with all its votes and sending poll events: the client and the two calls of
// the dispatch that carry them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMatrixClient } from '../src/matrix/matrix-client.ts'
import { OPERATIONS } from '../src/operations.ts'
import { dispatchOp } from '../src/http/dispatch.ts'
import { buildEnvDeps } from '../src/http/deps.ts'

const HOST = 'http://synapse.internal:8008'
const ROOM = '!room42:matrix.test'
// A slash in the id: an id that is not URL-encoded would change the request path.
const POLL = '$ab/cd+ef:matrix.test'
const ROOM_URL = `${HOST}/_matrix/client/v3/rooms/${encodeURIComponent(ROOM)}`
const EVENT_URL = `${ROOM_URL}/event/${encodeURIComponent(POLL)}`
const LEVELS_URL = `${ROOM_URL}/state/m.room.power_levels/`
const RELATIONS_URL = `${HOST}/_matrix/client/v1/rooms/${encodeURIComponent(ROOM)}/relations/${encodeURIComponent(POLL)}/m.reference?limit=500`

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
  process.env.MATRIX_URL = HOST
  fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json({}))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

const client = () => createMatrixClient({ baseUrl: HOST })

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

const read = () => client().getPoll('user-token', ROOM, POLL)
const readWith = (relations: unknown[], levels: unknown = {}) => {
  serve({ pages: [relations], levels })
  return read()
}

describe('leaf client: getPoll', () => {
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

  it('accepts exactly 10 pages and throws when an 11th would follow', async () => {
    const pages = (n: number) => Array.from({ length: n }, (_, i) => [vote(`$v${i}`, chosen('1'))])
    serve({ pages: pages(10) })
    expect((await read())?.votes).toHaveLength(10)

    fetchMock.mockClear()
    serve({ pages: pages(11) })
    await expect(read()).rejects.toThrow(/10 pages/)
    expect(urls().filter((url) => url.includes('/relations/'))).toHaveLength(10)
  })

  it.each([500, 429])('rejects when the second page of the relations answers %i', async (status) => {
    fetchMock.mockResolvedValueOnce(json(start))
    fetchMock.mockResolvedValueOnce(json({ chunk: [vote('$v1', chosen('1'))], next_batch: 'p1' }))
    fetchMock.mockResolvedValueOnce(json({ error: 'no' }, status))

    await expect(read()).rejects.toMatchObject({ status })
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

  it('answers null on 404 and throws on 403', async () => {
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_NOT_FOUND' }, 404))
    await expect(read()).resolves.toBeNull()
    fetchMock.mockResolvedValueOnce(json({ errcode: 'M_FORBIDDEN' }, 403))
    await expect(read()).rejects.toMatchObject({ status: 403 })
  })
})

describe('leaf client: the end of a poll', () => {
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

  it('takes the earliest of the valid ends', async () => {
    const data = await readWith([end(CREATOR, 50), end('@mod:matrix.test', 30), end(OTHER, 20)], {
      users: { '@mod:matrix.test': 100 },
    })

    expect(data?.endedAt).toBe(30)
  })
})

describe('leaf client: sendPollEvent', () => {
  it.each([START, RESPONSE, END])('PUTs a %s event with a transaction id', async (type) => {
    fetchMock.mockResolvedValueOnce(json({ event_id: '$sent' }))
    const content = { [type]: { answers: ['1'] } }

    await expect(client().sendPollEvent('user-token', ROOM, type, content)).resolves.toBe('$sent')

    const sent = call()
    const prefix = `${ROOM_URL}/send/${type}/`
    expect([sent.method, sent.auth]).toEqual(['PUT', 'Bearer user-token'])
    expect(sent.url.startsWith(prefix)).toBe(true)
    expect(sent.url.slice(prefix.length)).toMatch(/^[^/]+$/)
    expect(JSON.parse(sent.body as string)).toEqual(content)
  })

  it.each(['m.room.message', 'm.room.redaction', ''])('refuses the type %j before a request goes out', async (type) => {
    await expect(client().sendPollEvent('user-token', ROOM, type, {})).rejects.toThrow('poll event type')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('leaf dispatch: a poll through messages.list and messages.send', () => {
  const run = (id: string, body: Record<string, unknown>) => {
    const op = OPERATIONS.find((o) => o.op === id)
    if (!op) throw new Error(`no such op ${id}`)
    return dispatchOp(op, body, buildEnvDeps())
  }
  const listPoll = () => run('messages.list', { userToken: 'tok', roomId: ROOM, pollId: POLL })
  const sendPoll = (type: unknown = RESPONSE) =>
    run('messages.send', { userToken: 'tok', roomId: ROOM, type, content: { a: 1 } })

  it('messages.list with a pollId answers { poll }, null answers and a null end included', async () => {
    const unreadable = [{}, { [RESPONSE]: { answers: '1' } }, { [RESPONSE]: { answers: ['1', 2] } }]
    serve({ pages: [unreadable.map((content, i) => vote(`$v${i}`, content))] })
    const r = await listPoll()

    expect(r.status).toBe(200)
    expect(JSON.parse(JSON.stringify(r.body))).toStrictEqual({
      poll: {
        poll: PARSED,
        sender: CREATOR,
        endedAt: null,
        votes: unreadable.map((_content, i) => ({ eventId: `$v${i}`, sender: OTHER, ts: 20, answers: null })),
      },
    })
    expect(urls()).toEqual([EVENT_URL, RELATIONS_URL])
  })

  it('messages.list with an unknown pollId answers { poll: null }', async () => {
    fetchMock.mockImplementation(async () => json({ errcode: 'M_NOT_FOUND' }, 404))

    await expect(listPoll()).resolves.toEqual({ status: 200, body: { poll: null } })
  })

  it('messages.send with a type sends that poll event and answers { eventId }', async () => {
    fetchMock.mockImplementation(async () => json({ event_id: '$sent' }))

    await expect(sendPoll()).resolves.toEqual({ status: 200, body: { eventId: '$sent' } })
    expect(call().url.startsWith(`${ROOM_URL}/send/${RESPONSE}/`)).toBe(true)
    expect(call().auth).toBe('Bearer tok')
    expect(JSON.parse(call().body as string)).toEqual({ a: 1 })
  })

  it.each(['m.room.message', 'm.room.redaction', 7, null])('messages.send with the type %j answers 400', async (type) => {
    const r = await sendPoll(type)

    expect(r.status).toBe(400)
    expect(r.body).toMatchObject({ success: false })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([403, 429])('both poll calls pass a %i of the chat server on', async (status) => {
    fetchMock.mockImplementation(async () => json({ error: 'no' }, status))

    expect((await listPoll()).status).toBe(status)
    expect((await sendPoll()).status).toBe(status)
  })

  it('both poll calls answer 502 for any other failure of the chat server', async () => {
    fetchMock.mockImplementation(async () => json({ error: 'boom' }, 500))

    expect((await listPoll()).status).toBe(502)
    expect((await sendPoll()).status).toBe(502)
  })

  it.each([
    ['messages.send', { content: { msgtype: 'm.text', body: 'hi' } }],
    ['messages.list', {}],
    ['messages.list', { eventId: POLL }],
    ['messages.redact', { eventId: POLL }],
  ])('%s without a poll keeps a 429 a 502', async (op, extra) => {
    fetchMock.mockImplementation(async () => json({ error: 'slow down' }, 429))

    expect((await run(op, { userToken: 'tok', roomId: ROOM, ...extra })).status).toBe(502)
  })
})
