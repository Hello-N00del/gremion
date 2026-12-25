// Leaf side of polls in the conversation: poll starts in sync and history, the timeline filters, and the
// ids of polls that got a vote or an end.
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMatrixClient } from '../src/matrix/matrix-client.ts'
import { OPERATIONS } from '../src/operations.ts'
import { dispatchOp } from '../src/http/dispatch.ts'
import { buildEnvDeps } from '../src/http/deps.ts'
import { isPollEndDate, pollEndedAt } from '../src/matrix/poll-events.ts'

const ROOM = '!room42:matrix.test'
const START = 'org.matrix.msc3381.poll.start'
const RESPONSE = 'org.matrix.msc3381.poll.response'
const END = 'org.matrix.msc3381.poll.end'
const TEXT = 'org.matrix.msc1767.text'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const answer = (id: unknown, text: unknown) => ({ id, [TEXT]: text })

/** A poll start event; `poll` replaces fields of the poll, `content` adds fields beside it. */
const start = (id: string, poll: Record<string, unknown> = {}, content: Record<string, unknown> = {}) => ({
  event_id: id,
  sender: '@a:matrix.test',
  type: START,
  origin_server_ts: 10,
  content: {
    [START]: {
      kind: 'org.matrix.msc3381.poll.disclosed',
      max_selections: 1,
      question: { [TEXT]: 'Which day?' },
      answers: [answer('1', 'Monday'), answer('2', 'Tuesday')],
      ...poll,
    },
    [TEXT]: 'Which day?\n1. Monday\n2. Tuesday',
    ...content,
  },
})
const text = {
  event_id: '$text',
  sender: '@a:matrix.test',
  type: 'm.room.message',
  content: { msgtype: 'm.text', body: 'hello' },
  origin_server_ts: 9,
}
const about = (pollId: string) => ({ 'm.relates_to': { rel_type: 'm.reference', event_id: pollId } })
const vote = (pollId: string, sender: string) => ({
  event_id: `$vote-${sender}`,
  sender,
  type: RESPONSE,
  origin_server_ts: 11,
  content: { ...about(pollId), [RESPONSE]: { answers: ['choice-a'] } },
})
const end = (pollId: string) => ({
  event_id: `$end-${pollId}`,
  sender: '@closer:matrix.test',
  type: END,
  origin_server_ts: 12,
  content: { ...about(pollId), [END]: {} },
})

const PARSED = {
  question: 'Which day?',
  answers: [{ id: '1', text: 'Monday' }, { id: '2', text: 'Tuesday' }],
  maxSelections: 1,
  hidden: false,
}

let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>

beforeEach(() => {
  fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json({}))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const client = () => createMatrixClient({ baseUrl: 'http://matrix.test:8008' })

async function synced(events: unknown[], since?: string) {
  fetchMock.mockImplementation(async (url: string) =>
    url.includes('/notifications')
      ? json({ notifications: [] })
      : json({ next_batch: 's1', rooms: { join: { [ROOM]: { timeline: { events } } } } }),
  )
  const res = await client().sync('user-token', since)
  return res.rooms[0]!
}

async function history(chunk: unknown[]) {
  fetchMock.mockResolvedValueOnce(json({ chunk, end: 'END' }))
  return (await client().getMessages('user-token', ROOM)).messages
}

/** The filter query parameter of the n-th request. */
const filterOf = (n = 0): unknown => JSON.parse(new URL(fetchMock.mock.calls[n]![0]).searchParams.get('filter') ?? 'null')

describe('leaf client: a poll in sync and history', () => {
  const entry = {
    eventId: '$poll',
    sender: '@a:matrix.test',
    senderDisplayName: '@a:matrix.test',
    type: START,
    body: 'Which day?',
    ts: 10,
    poll: PARSED,
  }

  it('sync lists a poll between the messages, with the question as its text', async () => {
    const room = await synced([text, start('$poll')])

    expect(room.events.map((m) => m.eventId)).toEqual(['$text', '$poll'])
    expect(room.events[1]).toStrictEqual({ ...entry, url: undefined })
    expect(room.events[0]).not.toHaveProperty('poll')
  })

  it('history lists a poll between the messages', async () => {
    const messages = await history([start('$poll'), text])

    expect(messages.map((m) => m.eventId)).toEqual(['$poll', '$text'])
    expect(messages[0]).toStrictEqual({ ...entry, url: undefined })
  })

  it.each([
    ['the disclosed kind', 'org.matrix.msc3381.poll.disclosed', false],
    ['the undisclosed kind', 'org.matrix.msc3381.poll.undisclosed', true],
    ['an unknown kind', 'org.example.kind', true],
    ['no kind', undefined, true],
  ])('a poll of %s is hidden accordingly', async (_name, kind, hidden) => {
    const messages = await history([start('$poll', { kind })])

    expect(messages[0]?.poll?.hidden).toBe(hidden)
  })

  it.each([
    [undefined, 1],
    [0, 1],
    [-2, 1],
    ['2', 1],
    [2, 2],
    [2.7, 2],
  ])('max_selections %j means %i', async (given, expected) => {
    const messages = await history([start('$poll', { max_selections: given })])

    expect(messages[0]?.poll?.maxSelections).toBe(expected)
  })

  it('keeps the first 20 of 21 answers', async () => {
    const answers = Array.from({ length: 21 }, (_, i) => answer(`a${i + 1}`, `Answer ${i + 1}`))
    const messages = await history([start('$poll', { answers })])

    expect(messages[0]?.poll?.answers).toHaveLength(20)
    expect(messages[0]?.poll?.answers.at(-1)).toEqual({ id: 'a20', text: 'Answer 20' })
  })

  it('a redacted poll is a deleted message, in sync and in history', async () => {
    const gone = { ...start('$poll'), content: {}, unsigned: { redacted_because: { type: 'm.room.redaction' } } }
    const live = (await synced([gone])).events[0]
    const past = (await history([gone]))[0]

    for (const message of [live, past]) {
      expect(message).toMatchObject({ eventId: '$poll', type: START, deleted: true, body: '' })
      expect(message).not.toHaveProperty('poll')
    }
  })

  it('leaves out an edit of a poll', async () => {
    const edit = start('$edit', {}, { 'm.relates_to': { rel_type: 'm.replace', event_id: '$poll' } })

    expect((await synced([start('$poll'), edit])).events.map((m) => m.eventId)).toEqual(['$poll'])
    expect((await history([edit])).map((m) => m.eventId)).toEqual([])
  })

  it.each([
    ['no poll block', { ...start('$bad'), content: { [TEXT]: 'Which day?' } }],
    ['no question', start('$bad', { question: undefined })],
    ['an empty question', start('$bad', { question: { [TEXT]: '' } })],
    ['no answers', start('$bad', { answers: [] })],
    ['answers that are not a list', start('$bad', { answers: 'Monday' })],
    ['an answer that is not an object', start('$bad', { answers: [null] })],
    ['an answer id that is not a string', start('$bad', { answers: [answer(1, 'Monday')] })],
    ['an empty answer id', start('$bad', { answers: [answer('1', 'Monday'), answer('', 'Tuesday')] })],
    ['a repeated answer id', start('$bad', { answers: [answer('1', 'Monday'), answer('1', 'Tuesday')] })],
    ['an answer without text', start('$bad', { answers: [answer('1', undefined)] })],
    [
      'the names of a later room version',
      {
        ...start('$bad'),
        type: 'm.poll.start',
        content: { 'm.poll': { question: { 'm.text': [{ body: 'Which day?' }] }, answers: [] } },
      },
    ],
  ])('leaves out a poll with %s', async (_name, event) => {
    expect((await synced([text, event])).events.map((m) => m.eventId)).toEqual(['$text'])
    expect((await history([event, text])).map((m) => m.eventId)).toEqual(['$text'])
  })
})

describe('leaf: a poll that shows who voted', () => {
  const CHOICE = 'org.gremion.poll.show_voters'
  const chosen = () => start('$poll', {}, { [CHOICE]: true })

  it('sync and history carry the choice with the poll', async () => {
    expect((await synced([chosen()])).events[0]?.poll).toStrictEqual({ ...PARSED, showVoters: true })
    expect((await history([chosen()]))[0]?.poll).toStrictEqual({ ...PARSED, showVoters: true })
  })

  it.each([
    ['false', start('$poll', {}, { [CHOICE]: false })],
    ['the text "true"', start('$poll', {}, { [CHOICE]: 'true' })],
    ['the number 1', start('$poll', {}, { [CHOICE]: 1 })],
    ['no key', start('$poll')],
    ['the key inside the poll object only', start('$poll', { [CHOICE]: true })],
  ])('leaves the field out for %s', async (_name, event) => {
    expect((await synced([event])).events[0]?.poll).toStrictEqual(PARSED)
    expect((await history([event]))[0]?.poll).toStrictEqual(PARSED)
  })

  it('messages.list with a pollId answers the poll with the choice', async () => {
    process.env.MATRIX_URL = 'http://matrix.test:8008'
    fetchMock.mockImplementation(async (url: string) => json(url.includes('/event/') ? chosen() : { chunk: [] }))
    const op = OPERATIONS.find((o) => o.op === 'messages.list')!

    const r = await dispatchOp(op, { userToken: 'tok', roomId: ROOM, pollId: '$poll' }, buildEnvDeps())

    expect(r.body).toMatchObject({ poll: { poll: { ...PARSED, showVoters: true } } })
  })
})

describe('leaf client.sync: polls with news', () => {
  it('names each poll with a vote or an end once, without any voter or answer', async () => {
    const room = await synced([vote('$p1', '@voter:matrix.test'), vote('$p1', '@other:matrix.test'), end('$p2')], 's0')

    expect(room.pollUpdates).toEqual(['$p1', '$p2'])
    expect(room.events).toEqual([])
    const sent = JSON.stringify(room)
    expect(sent).not.toContain('voter')
    expect(sent).not.toContain('other:matrix')
    expect(sent).not.toContain('closer')
    expect(sent).not.toContain('choice-a')
  })

  it('is empty when no vote or end names a poll', async () => {
    const noRelation = { ...vote('$p1', '@voter:matrix.test'), content: {} }
    const otherRelation = {
      ...vote('$p1', '@voter:matrix.test'),
      content: { 'm.relates_to': { rel_type: 'm.annotation', event_id: '$p1' } },
    }
    const reaction = { ...vote('$p1', '@voter:matrix.test'), type: 'm.reaction' }

    expect((await synced([text, start('$p1'), noRelation, otherRelation, reaction])).pollUpdates).toEqual([])
  })
})

describe('leaf client: timeline filters', () => {
  it('the first sync asks for 30 messages, polls and deletions', async () => {
    await synced([])

    expect(filterOf()).toEqual({
      room: { timeline: { limit: 30, types: ['m.room.message', START, 'm.room.redaction'] } },
    })
  })

  it('a running sync asks for 50 events of any type', async () => {
    await synced([], 's0')

    expect(filterOf()).toEqual({ room: { timeline: { limit: 50 } } })
    expect(new URL(fetchMock.mock.calls[0]![0]).searchParams.get('since')).toBe('s0')
  })

  it('history asks for messages and polls only', async () => {
    await history([])

    expect(filterOf()).toEqual({ types: ['m.room.message', START] })
    const url = new URL(fetchMock.mock.calls[0]![0])
    expect([url.searchParams.get('dir'), url.searchParams.get('limit')]).toEqual(['b', '50'])
  })
})

describe('the poll file of the leaf', () => {
  const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

  it('is the same as the one of the app', () => {
    expect(source('../src/matrix/poll-events.ts')).toBe(source('../app/lib/server/messages/polls/poll-events.ts'))
  })
})

describe('leaf: the ends of a poll', () => {
  const gone = { ...start('$poll'), content: {}, unsigned: { redacted_because: {} } }
  const mine = { ...end('$poll'), sender: '@a:matrix.test' }
  const listOp = OPERATIONS.find((o) => o.op === 'messages.list')!
  const ask = () => dispatchOp(listOp, { userToken: 'tok', roomId: ROOM, pollId: '$poll', ends: true }, buildEnvDeps())

  beforeEach(() => {
    process.env.MATRIX_URL = 'http://matrix.test:8008'
  })

  it('messages.list with a pollId and ends answers their ids, also for a redacted start', async () => {
    fetchMock.mockImplementation(async (url: string) => json(url.includes('/event/') ? gone : { chunk: [mine] }))

    expect((await ask()).body).toEqual({ ends: ['$end-$poll'] })
    expect(new URL(fetchMock.mock.calls[1]![0]).pathname).toBe(
      `/_matrix/client/v1/rooms/${encodeURIComponent(ROOM)}/relations/%24poll/m.reference/${END}`,
    )
  })

  it.each([403, 429])('keeps the status %i of the chat server', async (status) => {
    fetchMock.mockImplementation(async () => json({ error: 'no' }, status))

    expect((await ask()).status).toBe(status)
  })
})

describe('leaf: a poll with an end date', () => {
  const ENDS_AT = 'org.gremion.poll.ends_at'
  const SENT = Date.UTC(2027, 0, 10)
  const DUE = SENT + 86_400_000
  const dated = (endsAt: number) => ({ ...start('$poll', {}, { [ENDS_AT]: endsAt }), origin_server_ts: SENT })

  it('sync and history carry the date, judged by the time of the start', async () => {
    expect((await synced([dated(DUE)])).events[0]?.poll).toStrictEqual({ ...PARSED, endsAt: DUE })
    expect((await history([dated(DUE)]))[0]?.poll).toStrictEqual({ ...PARSED, endsAt: DUE })
    expect((await history([dated(SENT - 86_400_000)]))[0]?.poll).toStrictEqual(PARSED)
  })

  it.each([
    ['open before the date', DUE - 1, null],
    ['over once the date is reached', DUE, DUE],
  ])('messages.list with a pollId answers it %s', async (_name, now, endedAt) => {
    process.env.MATRIX_URL = 'http://matrix.test:8008'
    vi.spyOn(Date, 'now').mockReturnValue(now)
    fetchMock.mockImplementation(async (url: string) => json(url.includes('/event/') ? dated(DUE) : { chunk: [] }))
    const op = OPERATIONS.find((o) => o.op === 'messages.list')!

    const r = await dispatchOp(op, { userToken: 'tok', roomId: ROOM, pollId: '$poll' }, buildEnvDeps())
    vi.mocked(Date.now).mockRestore()

    expect(r.body).toMatchObject({ poll: { endedAt } })
  })
})

describe('leaf: what an end date is, and when it ends a poll', () => {
  const MADE = Date.UTC(2027, 0, 10)

  it.each([
    ['a day later', MADE + 86_400_000, true],
    ['when the poll was made', MADE, false],
    ['more than a year later', MADE + 367 * 86_400_000, false],
    ['text', String(MADE + 1), false],
  ])('judges %s', (_name, value, is) => {
    expect(isPollEndDate(value, MADE)).toBe(is)
  })

  it('takes the date or an earlier end event once the date is reached', () => {
    expect(pollEndedAt(MADE, null, MADE - 1)).toBeNull()
    expect(pollEndedAt(MADE, null, MADE)).toBe(MADE)
    expect(pollEndedAt(MADE, MADE - 5, MADE)).toBe(MADE - 5)
  })
})
