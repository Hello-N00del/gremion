// The unread count of a room: a message and a new poll count, a vote and the end of a poll do not.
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

const FIRST = '!first:matrix.test'
const SECOND = '!second:matrix.test'
const START = 'org.matrix.msc3381.poll.start'
const RESPONSE = 'org.matrix.msc3381.poll.response'
const END = 'org.matrix.msc3381.poll.end'

const TEXT = 'org.matrix.msc1767.text'
const POLL = {
  [START]: {
    kind: 'org.matrix.msc3381.poll.disclosed',
    question: { [TEXT]: 'Which day?' },
    answers: [{ id: '1', [TEXT]: 'Monday' }],
  },
}
const entry = (roomId: string, type: string, read = false, content: unknown = type === START ? POLL : {}) => ({
  room_id: roomId,
  read,
  event: { type, content },
})
// What the chat server lists: the first room holds one unread message and one unread poll among entries
// that do not count, the second one unread poll.
const NOTIFICATIONS = [
  entry(FIRST, 'm.room.message'),
  entry(FIRST, START),
  entry(FIRST, START, true),
  entry(FIRST, RESPONSE),
  entry(FIRST, END),
  entry(FIRST, 'm.room.member'),
  entry(SECOND, START),
]
const voteOnly = {
  event_id: '$vote',
  sender: '@a:matrix.test',
  type: RESPONSE,
  origin_server_ts: 11,
  content: { 'm.relates_to': { rel_type: 'm.reference', event_id: '$poll' }, [RESPONSE]: { answers: ['1'] } },
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

const serve = (notifications: unknown[]) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.includes('/notifications')
        ? json({ notifications })
        : json({
            next_batch: 's2',
            rooms: { join: { [FIRST]: { timeline: { events: [voteOnly] } }, [SECOND]: { timeline: { events: [voteOnly] } } } },
          }),
    ),
  )

const client = async () => (await import('./matrix-client')).getMatrixClient()

describe('MatrixClient unread counts with polls', () => {
  beforeEach(() => serve(NOTIFICATIONS))
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('counts an unread message and an unread poll, not a read poll, a vote, a poll end or a membership', async () => {
    const counts = await (await client()).unreadMessageCountsByRoom('user-token')
    expect(Object.fromEntries(counts)).toEqual({ [FIRST]: 2, [SECOND]: 1 })
  })

  it('gives the same counts through sync for a batch that holds only a vote', async () => {
    const res = await (await client()).sync('user-token', 's1')
    expect(res.rooms.map((r) => [r.roomId, r.unreadCount])).toEqual([[FIRST, 2], [SECOND, 1]])
  })

  it.each([
    ['a poll without answers', { [START]: { question: { [TEXT]: 'Which day?' }, answers: [] } }],
    ['a start without a poll', {}],
    ['an edit of a poll', { ...POLL, 'm.relates_to': { rel_type: 'm.replace', event_id: '$poll' } }],
    ['no content at all', undefined],
  ])('does not count a poll start the conversation does not show: %s', async (_name, content) => {
    serve([entry(FIRST, 'm.room.message'), { room_id: FIRST, read: false, event: { type: START, content } }])

    const counts = await (await client()).unreadMessageCountsByRoom('user-token')

    expect(Object.fromEntries(counts)).toEqual({ [FIRST]: 1 })
  })

  it.each([['before', -1], ['after', 1]])('counts a poll with an end date the same %s that date', async (_name, side) => {
    const sentAt = Date.UTC(2027, 0, 10)
    const due = sentAt + 86_400_000
    vi.spyOn(Date, 'now').mockReturnValue(due + side)
    const content = { ...POLL, 'org.gremion.poll.ends_at': due }
    serve([entry(FIRST, 'm.room.message'), { room_id: FIRST, read: false, event: { type: START, origin_server_ts: sentAt, content } }])

    const counts = await (await client()).unreadMessageCountsByRoom('user-token')
    vi.mocked(Date.now).mockRestore()

    expect(Object.fromEntries(counts)).toEqual({ [FIRST]: 2 })
  })

  it('leaves the count of a room as it was when only a vote arrives', async () => {
    serve([entry(FIRST, 'm.room.message'), entry(FIRST, RESPONSE)])
    const res = await (await client()).sync('user-token', 's1')
    expect(res.rooms.map((r) => [r.roomId, r.unreadCount])).toEqual([[FIRST, 1], [SECOND, 0]])
  })
})

describe('unread and sync after a poll was deleted', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // A redacted event keeps its type and loses its content. The redaction of an end names an id that is no
  // entry of the conversation.
  const gone = (id: string, type: string) => ({
    event_id: id,
    sender: '@a:matrix.test',
    type,
    origin_server_ts: 12,
    content: {},
    unsigned: { redacted_because: {} },
  })
  const redaction = (id: string) => ({
    event_id: `$redaction-of-${id}`,
    sender: '@a:matrix.test',
    type: 'm.room.redaction',
    origin_server_ts: 13,
    redacts: id,
    content: {},
  })

  it('shows the poll as one deleted entry, asks for no result and counts neither the end nor a redaction', async () => {
    const events = [gone('$poll', START), gone('$end', END), redaction('$poll'), redaction('$end')]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('/notifications')
          ? json({ notifications: [entry(FIRST, END, false, {}), entry(FIRST, 'm.room.redaction')] })
          : json({ next_batch: 's3', rooms: { join: { [FIRST]: { timeline: { events } } } } }),
      ),
    )

    const [room] = (await (await client()).sync('user-token', 's2')).rooms

    expect(room!.events).toEqual([
      { eventId: '$poll', sender: '@a:matrix.test', senderDisplayName: '@a:matrix.test', type: START, body: '', url: undefined, ts: 12, deleted: true },
    ])
    expect(room!.redactions).toEqual(['$poll', '$end'])
    expect(room!.pollUpdates).toEqual([])
    expect(room!.unreadCount).toBe(0)
  })
})
