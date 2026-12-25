// The writing routes of chat polls: create, vote and end. The routes, the content builders, the counting and
// the name resolver run for real; the chat clients, the identity data, the tenant and the archive marker are
// replaced. No database, no chat server.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parsePollStart, readPoll, type PollData, type PollInfo } from '$lib/server/messages/polls/poll-events'

const h = vi.hoisted(() => ({
  resolveMatrixCreds: vi.fn(),
  getJoinedRooms: vi.fn(),
  getPoll: vi.fn(),
  sendPollEvent: vi.fn(),
  getRoomArchiveMarker: vi.fn(),
  listUsers: vi.fn(),
  isAccountActive: vi.fn(),
  serviceAccount: vi.fn(),
}))

vi.mock('$lib/server/tenant/context', () => ({
  currentTenantId: () => 'default',
  getTenant: () => ({ id: 'default', slug: 'default' }),
}))
vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    resolveMatrixCreds: h.resolveMatrixCreds,
    matrix: () => ({ getJoinedRooms: h.getJoinedRooms, getPoll: h.getPoll, sendPollEvent: h.sendPollEvent }),
  }),
}))
vi.mock('$lib/server/messages/admin/room-admin', () => ({ getRoomArchiveMarker: h.getRoomArchiveMarker }))
vi.mock('$lib/server/messages/matrix-client', () => ({ getMatrixClient: h.serviceAccount }))
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClientForCurrentTenant: () => ({ listUsers: h.listUsers }),
}))
vi.mock('$lib/server/messages/synapse-admin', () => ({
  getSynapseAdmin: () => ({ isAccountActive: h.isAccountActive }),
}))
vi.mock('$lib/server/db', () => ({ getDb: vi.fn() }))
vi.mock('$lib/server/erasure/erased-people', () => ({ erasedSubjects: async () => new Set() }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: vi.fn() }))

const { POST: CREATE } = await import('./[roomId]/polls/+server')
const { PUT: VOTE } = await import('./[roomId]/polls/[eventId]/vote/+server')
const { POST: END } = await import('./[roomId]/polls/[eventId]/end/+server')
const { __resetSenderNamesForTests } = await import('$lib/server/messages/sender-names')

const ROOM = '!room1:matrix.test'
const OTHER_ROOM = '!room2:matrix.test'
const EVENT = '$poll1:matrix.test'
const TOKEN = 'token-of-the-caller'
const ME = '@me_40example.org:matrix.test'
const ANNA = '@anna_40example.org:matrix.test'
const BEN = '@ben_40example.org:matrix.test'
const MEMBER = { id: 'm-1', roles: [], groups: [], email: 'm@example.org', name: 'm' }

const PEOPLE: Record<string, { firstName: string; lastName: string }> = {
  'anna_40example.org': { firstName: 'Anna', lastName: 'Arnold' },
  'ben_40example.org': { firstName: 'Ben', lastName: 'Brandt' },
}

const POLL: PollInfo = {
  question: 'Which day?',
  answers: [{ id: '1', text: 'Monday' }, { id: '2', text: 'Tuesday' }, { id: '3', text: 'Friday' }],
  maxSelections: 1,
  hidden: false,
}

let sequence = 0
/** A vote; a later one of the same person has a later time. */
function vote(sender: string, answers: string[]): PollData['votes'][number] {
  sequence++
  return { eventId: `$vote-${sequence}`, sender, ts: sequence, answers }
}

function pollData(
  poll: Partial<PollInfo> = {},
  { votes = [] as PollData['votes'], endedAt = null as number | null, sender = ME } = {},
): PollData {
  return { poll: { ...POLL, ...poll }, sender, endedAt, votes }
}

// The two shapes a failed chat-server call has in the web app.
const inProcess = (status: number) => new Error(`Matrix PUT /_matrix/client/v3/rooms/x/send/t/1 → ${status}: no`)
const fromService = (status: number) =>
  Object.assign(new Error(`[messages-service-client] Leaf returned ${status}: no`), { status })

interface Answer {
  status: number
  text: string
  body: { success?: boolean; error?: unknown; data?: unknown }
}

interface Call {
  user?: unknown
  roomId?: string
  /** Sent as it is when it is a string, else as JSON. */
  body?: unknown
}

async function call(handler: unknown, method: string, { user = MEMBER, roomId = ROOM, body }: Call = {}): Promise<Answer> {
  const url = new URL('http://localhost/api/messages/rooms/r/polls')
  const sent = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  const res = await (handler as (event: never) => Promise<Response>)({
    locals: { user, auth: async () => ({ user, accessToken: 'kc-jwt' }) },
    params: { roomId, eventId: EVENT },
    request: new Request(url, { method, ...(sent === undefined ? {} : { body: sent }) }),
    url,
  } as never)
  const text = await res.text()
  return { status: res.status, text, body: JSON.parse(text) }
}

beforeEach(() => {
  __resetSenderNamesForTests()
  vi.restoreAllMocks()
  h.resolveMatrixCreds.mockReset().mockResolvedValue({ userId: ME, accessToken: TOKEN })
  h.getJoinedRooms.mockReset().mockResolvedValue([ROOM, OTHER_ROOM])
  h.getPoll.mockReset().mockResolvedValue(null)
  h.sendPollEvent.mockReset().mockResolvedValue(EVENT)
  h.getRoomArchiveMarker.mockReset().mockResolvedValue(null)
  h.isAccountActive.mockReset().mockResolvedValue(true)
  h.listUsers.mockReset().mockImplementation(async ({ username }: { username: string }) =>
    PEOPLE[username] ? [{ id: username, username, ...PEOPLE[username] }] : [],
  )
  h.serviceAccount.mockReset()
})

describe('POST a new poll', () => {
  const NEW = { question: 'Which day?', answers: ['Monday', 'Tuesday'] }
  const create = (more: Record<string, unknown> = {}, opts: Call = {}) =>
    call(CREATE, 'POST', { body: { ...NEW, ...more }, ...opts })
  const sentContent = () => h.sendPollEvent.mock.calls[0]?.[3] as Record<string, unknown>

  it('sends the start event with the caller\'s token and answers its id', async () => {
    const res = await create()

    expect([res.status, res.body]).toStrictEqual([200, { success: true, data: { eventId: EVENT } }])
    expect(h.sendPollEvent.mock.calls).toStrictEqual([[TOKEN, ROOM, 'org.matrix.msc3381.poll.start', {
      'org.matrix.msc3381.poll.start': {
        kind: 'org.matrix.msc3381.poll.disclosed',
        max_selections: 1,
        question: { 'org.matrix.msc1767.text': 'Which day?' },
        answers: [
          { id: '1', 'org.matrix.msc1767.text': 'Monday' },
          { id: '2', 'org.matrix.msc1767.text': 'Tuesday' },
        ],
      },
      'org.matrix.msc1767.text': 'Which day?\n1. Monday\n2. Tuesday',
    }, undefined, undefined]])
    expect(h.serviceAccount).not.toHaveBeenCalled()
  })

  it('sends a hidden poll with several answers, trimmed', async () => {
    await create({ question: '  Which days?  ', answers: [' Monday ', 'Tuesday', 'Friday '], several: true, hidden: true })

    expect(sentContent()).toStrictEqual({
      'org.matrix.msc3381.poll.start': {
        kind: 'org.matrix.msc3381.poll.undisclosed',
        max_selections: 3,
        question: { 'org.matrix.msc1767.text': 'Which days?' },
        answers: [
          { id: '1', 'org.matrix.msc1767.text': 'Monday' },
          { id: '2', 'org.matrix.msc1767.text': 'Tuesday' },
          { id: '3', 'org.matrix.msc1767.text': 'Friday' },
        ],
      },
      'org.matrix.msc1767.text': 'Which days?\n1. Monday\n2. Tuesday\n3. Friday',
    })
  })

  it('carries the choice to show who voted, and the parser reads it', async () => {
    await create({ showVoters: true })

    expect(sentContent()['org.gremion.poll.show_voters']).toBe(true)
    expect(parsePollStart(sentContent(), Date.now())).toStrictEqual({
      question: 'Which day?',
      answers: [{ id: '1', text: 'Monday' }, { id: '2', text: 'Tuesday' }],
      maxSelections: 1,
      hidden: false,
      showVoters: true,
    })
  })

  it.each([['left out', {}], ['false', { showVoters: false }]])(
    'has no key for the choice when it is %s',
    async (_name, more) => {
      await create(more)

      expect(Object.keys(sentContent())).toEqual(['org.matrix.msc3381.poll.start', 'org.matrix.msc1767.text'])
      expect(parsePollStart(sentContent(), Date.now())).not.toHaveProperty('showVoters')
    },
  )

  it('sends a question and answers as one composed line each, every run of line breaks as one space', async () => {
    await create({
      question: 'Which \r\n day?\n\nA\u0308rne asks\n',
      answers: ['Mon\u2028day', ' Tues\rday ', 'Fri\u0085\u2029day'],
    })

    expect(parsePollStart(sentContent(), Date.now())).toMatchObject({
      question: 'Which day? \u00c4rne asks',
      answers: [{ id: '1', text: 'Mon day' }, { id: '2', text: 'Tues day' }, { id: '3', text: 'Fri day' }],
    })
  })

  const answers = (count: number) => Array.from({ length: count }, (_, i) => `answer ${i + 1}`)

  it.each([
    ['a question of one character', { question: 'q' }],
    ['a question of 300 characters between spaces', { question: `  ${'q'.repeat(300)}  ` }],
    ['two answers', { answers: answers(2) }],
    ['twenty answers', { answers: answers(20) }],
    ['an answer of one character', { answers: ['a', 'b'] }],
    ['an answer of 200 characters between spaces', { answers: [` ${'a'.repeat(200)} `, 'b'] }],
    ['answers that differ only in case', { answers: ['Yes', 'yes'] }],
    ['a question of 300 characters once composed', { question: 'A\u0308'.repeat(300) }],
    ['an answer that is one emoji', { answers: ['\u{1F44D}', '\u{1F44E}'] }],
  ])('accepts %s', async (_name, more) => {
    const res = await create(more)

    expect(res.status).toBe(200)
    expect(h.sendPollEvent).toHaveBeenCalledTimes(1)
  })

  it('numbers twenty answers from 1 to 20 and lets all of them be chosen', async () => {
    await create({ answers: answers(20), several: true })

    const start = sentContent()['org.matrix.msc3381.poll.start'] as { max_selections: number; answers: { id: string }[] }
    expect(start.max_selections).toBe(20)
    expect(start.answers.map((a) => a.id)).toEqual(answers(20).map((_, i) => String(i + 1)))
  })

  it.each([
    ['no question', { question: undefined }],
    ['a question of spaces only', { question: '   ' }],
    ['a question of 301 characters', { question: 'q'.repeat(301) }],
    ['no answers', { answers: undefined }],
    ['one answer', { answers: ['Monday'] }],
    ['twenty-one answers', { answers: answers(21) }],
    ['an empty answer', { answers: ['Monday', '  '] }],
    ['an answer of 201 characters', { answers: ['a'.repeat(201), 'b'] }],
    ['the same answer twice', { answers: ['Monday', 'Monday'] }],
    ['the same answer twice after trimming', { answers: ['Monday', ' Monday '] }],
    ['an answer that is no text', { answers: ['Monday', 2] }],
    ['a question of characters nobody can see', { question: '\u200b\u2060\u00ad' }],
    ['a question of line breaks and control characters', { question: '\n\u0000\u0007\n' }],
    ['an answer that is a blank filler', { answers: ['Monday', '\u3164'] }],
    ['the same answer twice after folding', { answers: ['Mon day', 'Mon\nday'] }],
    ['the same answer twice after composing', { answers: ['\u00c4', 'A\u0308'] }],
    ['several as text', { several: 'true' }],
    ['hidden as a number', { hidden: 1 }],
    ['showVoters as text', { showVoters: 'true' }],
  ])('answers 400 invalid_request to %s and sends nothing', async (_name, more) => {
    const res = await create(more)

    expect([res.status, res.body]).toStrictEqual([400, { success: false, error: 'invalid_request' }])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it.each([['no body', undefined], ['no JSON', '{'], ['a list', '[]'], ['null', 'null']])(
    'answers 400 invalid_request to %s',
    async (_name, body) => {
      const res = await call(CREATE, 'POST', { body })

      expect([res.status, res.body.error]).toEqual([400, 'invalid_request'])
      expect(h.sendPollEvent).not.toHaveBeenCalled()
    },
  )

  it('answers 401 without a sign-in and sends nothing', async () => {
    const res = await create({}, { user: null })

    expect([res.status, res.body.error]).toEqual([401, 'Unauthenticated'])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it('answers 503 chat_unavailable without a chat id and token', async () => {
    h.resolveMatrixCreds.mockResolvedValue({ userId: '', accessToken: '' })

    const res = await create()

    expect([res.status, res.body.error]).toEqual([503, 'chat_unavailable'])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it.each([
    ['a refusal of the chat server (archived room, not a member)', inProcess(403), 403, 'forbidden'],
    ['a refusal through the messages service', fromService(403), 403, 'forbidden'],
    ['too many messages', inProcess(429), 429, 'rate_limited'],
    ['too many messages through the messages service', fromService(429), 429, 'rate_limited'],
    ['an outage', inProcess(500), 503, 'chat_unavailable'],
    ['an outage of the messages service', fromService(502), 503, 'chat_unavailable'],
  ])('answers the code for %s and logs no question and no answer', async (_name, failure, status, code) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.sendPollEvent.mockRejectedValue(failure)

    const res = await create()

    expect([res.status, res.body]).toStrictEqual([status, { success: false, error: code }])
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Which day|Monday|Tuesday/)
  })
})

describe('PUT a vote', () => {
  const cast = (answers: unknown, opts: Call = {}) => call(VOTE, 'PUT', { body: { answers }, ...opts })
  const RELATES = { rel_type: 'm.reference', event_id: EVENT }

  beforeEach(() => {
    h.getPoll.mockResolvedValue(pollData())
  })

  it('sends the response event with the caller\'s token and answers the poll as it now stands', async () => {
    h.getPoll
      .mockResolvedValueOnce(pollData({}, { votes: [vote(ANNA, ['2'])] }))
      .mockResolvedValueOnce(pollData({}, { votes: [vote(ANNA, ['2']), vote(ME, ['1'])] }))

    const res = await cast(['1'])

    expect(h.sendPollEvent.mock.calls).toStrictEqual([[TOKEN, ROOM, 'org.matrix.msc3381.poll.response', {
      'm.relates_to': RELATES,
      'org.matrix.msc3381.poll.response': { answers: ['1'] },
    }]])
    expect([res.status, res.body]).toStrictEqual([200, {
      success: true,
      data: {
        answers: [{ id: '1', votes: 1 }, { id: '2', votes: 1 }, { id: '3', votes: 0 }],
        voters: 2,
        mine: ['1'],
        ended: false,
        hidden: false,
        canEnd: true,
      },
    }])
    expect(h.getPoll.mock.calls).toStrictEqual([[TOKEN, ROOM, EVENT], [TOKEN, ROOM, EVENT]])
    expect(h.serviceAccount).not.toHaveBeenCalled()
  })

  it('changes a vote', async () => {
    const old = vote(ME, ['1'])
    h.getPoll
      .mockResolvedValueOnce(pollData({}, { votes: [old] }))
      .mockResolvedValueOnce(pollData({}, { votes: [old, vote(ME, ['2'])] }))

    const res = await cast(['2'])

    expect(h.sendPollEvent.mock.calls[0]?.[3]).toMatchObject({ 'org.matrix.msc3381.poll.response': { answers: ['2'] } })
    expect(res.body.data).toMatchObject({ voters: 1, mine: ['2'] })
  })

  it('withdraws a vote with an empty list', async () => {
    const old = vote(ME, ['1'])
    h.getPoll
      .mockResolvedValueOnce(pollData({}, { votes: [old] }))
      .mockResolvedValueOnce(pollData({}, { votes: [old, vote(ME, [])] }))

    const res = await cast([])

    expect(h.sendPollEvent.mock.calls[0]?.[3]).toStrictEqual({
      'm.relates_to': RELATES,
      'org.matrix.msc3381.poll.response': { answers: [] },
    })
    expect(res.body.data).toMatchObject({ voters: 0, mine: [] })
  })

  it('takes as many answers as the poll allows', async () => {
    h.getPoll.mockResolvedValue(pollData({ maxSelections: 2 }))

    const res = await cast(['1', '3'])

    expect(res.status).toBe(200)
    expect(h.sendPollEvent).toHaveBeenCalledTimes(1)
  })

  it('takes a vote on a hidden poll and answers without counts', async () => {
    h.getPoll.mockResolvedValue(pollData({ hidden: true }, { votes: [vote(ME, ['1'])] }))

    const res = await cast(['1'])

    expect(res.body.data).toMatchObject({ hidden: true, voters: 1, mine: ['1'] })
    expect((res.body.data as { answers: { votes: unknown }[] }).answers.map((a) => a.votes)).toEqual([null, null, null])
  })

  it.each([
    ['more answers than one', 1, ['1', '2']],
    ['more answers than allowed', 2, ['1', '2', '3']],
    ['an unknown id', 1, ['9']],
    ['an empty id', 1, ['']],
    ['a repeated id', 3, ['1', '1']],
  ])('answers 400 invalid_request to %s and sends nothing', async (_name, maxSelections, answers) => {
    h.getPoll.mockResolvedValue(pollData({ maxSelections }))

    const res = await cast(answers)

    expect([res.status, res.body.error]).toEqual([400, 'invalid_request'])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it.each([
    ['no body', undefined],
    ['no JSON', '{'],
    ['no answers', {}],
    ['one id instead of a list', { answers: '1' }],
    ['a number in the list', { answers: [1] }],
  ])('answers 400 invalid_request to %s and sends nothing', async (_name, body) => {
    const res = await call(VOTE, 'PUT', { body })

    expect([res.status, res.body.error]).toEqual([400, 'invalid_request'])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it('answers 409 poll_ended for an ended poll and sends nothing', async () => {
    h.getPoll.mockResolvedValue(pollData({}, { endedAt: 99 }))

    const res = await cast(['1'])

    expect([res.status, res.body]).toStrictEqual([409, { success: false, error: 'poll_ended' }])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it.each([
    ['an unknown poll', ROOM],
    ['the poll of another room', OTHER_ROOM],
  ])('answers 404 not_found for %s and sends nothing', async (_name, roomId) => {
    h.getPoll.mockImplementation(async (_token: string, room: string) =>
      room === ROOM && roomId !== ROOM ? pollData() : null,
    )

    const res = await cast(['1'], { roomId })

    expect([res.status, res.body.error]).toEqual([404, 'not_found'])
    expect(h.getPoll).toHaveBeenCalledWith(TOKEN, roomId, EVENT)
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it('answers 403 forbidden to a caller who has not joined the room and reads no poll', async () => {
    h.getJoinedRooms.mockResolvedValue([OTHER_ROOM])

    const res = await cast(['1'])

    expect([res.status, res.body.error]).toEqual([403, 'forbidden'])
    expect(h.getPoll).not.toHaveBeenCalled()
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it('answers names for a poll that shows who voted', async () => {
    h.getPoll.mockResolvedValue(pollData({ showVoters: true }, { votes: [vote(ANNA, ['1']), vote(BEN, ['2'])] }))

    const res = await cast(['1'])

    expect((res.body.data as { answers: unknown }).answers).toStrictEqual([
      { id: '1', votes: 1, names: ['Anna Arnold'], unnamed: 0 },
      { id: '2', votes: 1, names: ['Ben Brandt'], unnamed: 0 },
      { id: '3', votes: 0, names: [], unnamed: 0 },
    ])
    expect(res.text).not.toContain('matrix.test')
  })

  it('answers no name and no key names for a poll without the choice', async () => {
    h.getPoll.mockResolvedValue(pollData({}, { votes: [vote(ANNA, ['1']), vote(BEN, ['2'])] }))

    const res = await cast(['1'])

    for (const value of ['Anna', 'Brandt', '"names"', '"unnamed"', 'matrix.test']) {
      expect(res.text).not.toContain(value)
    }
    expect(h.listUsers).not.toHaveBeenCalled()
  })

  it.each([
    ['fails', () => Promise.reject(fromService(502))],
    ['is refused', () => Promise.reject(inProcess(403))],
    ['finds no poll any more', () => Promise.resolve(null)],
  ])('answers 200 without a result when the read after sending %s', async (_name, second) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.getPoll.mockResolvedValueOnce(pollData()).mockImplementationOnce(second)

    const res = await cast(['1'])

    expect([res.status, res.body]).toStrictEqual([200, { success: true, data: null }])
    expect(h.sendPollEvent).toHaveBeenCalledTimes(1)
  })

  it('answers 403 forbidden when the chat server refuses the vote in an archived room', async () => {
    h.getRoomArchiveMarker.mockResolvedValue({ org_unit_id: 'u1' })
    h.sendPollEvent.mockRejectedValue(inProcess(403))

    const res = await cast(['1'])

    expect([res.status, res.body]).toStrictEqual([403, { success: false, error: 'forbidden' }])
  })

  it.each([
    ['reading the poll', inProcess(403), 403, 'forbidden'],
    ['reading the poll', fromService(429), 429, 'rate_limited'],
    ['reading the poll', inProcess(500), 503, 'chat_unavailable'],
    ['sending the vote', fromService(403), 403, 'forbidden'],
    ['sending the vote', inProcess(429), 429, 'rate_limited'],
    ['sending the vote', fromService(429), 429, 'rate_limited'],
    ['sending the vote', fromService(502), 503, 'chat_unavailable'],
  ])('answers the code when %s fails with %s', async (step, failure, status, code) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    if (step === 'reading the poll') h.getPoll.mockRejectedValue(failure)
    else h.sendPollEvent.mockRejectedValue(failure)

    const res = await cast(['1'])

    expect([res.status, res.body]).toStrictEqual([status, { success: false, error: code }])
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/answers|Which day|Monday/)
  })

  it('answers 401 without a sign-in and 503 without a chat token, and sends nothing', async () => {
    const signedOut = await cast(['1'], { user: null })
    h.resolveMatrixCreds.mockResolvedValue({ userId: '', accessToken: '' })
    const noToken = await cast(['1'])

    expect([signedOut.status, noToken.status, noToken.body.error]).toEqual([401, 503, 'chat_unavailable'])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })
})

describe('POST a new poll with a send id', () => {
  const SEND_ID = '11111111-2222-4333-8444-555555555555'
  const NEW = { question: 'Which day?', answers: ['Monday', 'Tuesday'], sendId: SEND_ID }
  const create = (more: Record<string, unknown> = {}) => call(CREATE, 'POST', { body: { ...NEW, ...more } })
  const key = (nth: number) => h.sendPollEvent.mock.calls[nth]![4] as string | undefined

  it('gives the chat client a key that stays the same for the same poll, and no send id in the content', async () => {
    await create()
    await create()

    expect(key(0)).toMatch(/^[0-9a-f]{64}$/)
    expect(key(1)).toBe(key(0))
    expect(JSON.stringify(h.sendPollEvent.mock.calls[0]![3])).not.toContain(SEND_ID)
  })

  it.each([
    ['another question', { question: 'Which month?' }],
    ['another answer', { answers: ['Monday', 'Friday'] }],
    ['another choice', { several: true }],
    ['another send id', { sendId: '99999999-2222-4333-8444-555555555555' }],
  ])('gives another key for %s', async (_what, more) => {
    await create()
    await create(more)

    expect(key(1)).not.toBe(key(0))
  })

  it('tells the chat client about a first try, and keeps that out of the key and the content', async () => {
    await create({ firstTry: true })
    await create()

    expect(h.sendPollEvent.mock.calls.map((args) => args[5])).toEqual([true, undefined])
    expect(key(1)).toBe(key(0))
    expect(h.sendPollEvent.mock.calls[0]![3]).toStrictEqual(h.sendPollEvent.mock.calls[1]![3])
  })

  it('gives no key without a send id', async () => {
    await create({ sendId: undefined })

    expect(h.sendPollEvent).toHaveBeenCalledTimes(1)
    expect(key(0)).toBeUndefined()
  })

  it('refuses a send id that is none', async () => {
    const res = await create({ sendId: 'again' })

    expect([res.status, res.body]).toStrictEqual([400, { success: false, error: 'invalid_request' }])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  // The read of the earlier messages names the chat id in its query, and its error holds that path.
  it('logs the status alone when the chat server fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.sendPollEvent.mockRejectedValue(new Error(`Matrix GET /_matrix/client/v3/rooms/x/messages?filter=${ME} → 500: no`))

    const res = await create()

    expect([res.status, res.body]).toStrictEqual([503, { success: false, error: 'chat_unavailable' }])
    expect(log).toHaveBeenCalled()
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/me_40example|filter|_matrix/)
  })
})

describe('POST the end of a poll', () => {
  const end = (opts: Call = {}) => call(END, 'POST', opts)
  const sentText = () => (h.sendPollEvent.mock.calls[0]?.[3] as Record<string, unknown> | undefined)?.['org.matrix.msc1767.text']

  // Two votes for Monday (one of them a changed vote), one withdrawn vote, nobody for Friday.
  const votes = () => [
    vote(ANNA, ['2']),
    vote(ANNA, ['1']),
    vote(BEN, ['2']),
    vote(BEN, []),
    vote(ME, ['1']),
    vote('@carla_40example.org:matrix.test', ['2']),
  ]
  const TEXT = 'Which day?\nMonday: 2\nTuesday: 1\nFriday: 0'

  /** The read before the end event shows the open poll, the one after it the ended poll. */
  function endsAfterSending(poll: Partial<PollInfo> = {}) {
    const cast = votes()
    h.getPoll
      .mockResolvedValueOnce(pollData(poll, { votes: cast }))
      .mockResolvedValueOnce(pollData(poll, { votes: cast, endedAt: 1_000_000 }))
  }

  it('sends the end event with the caller\'s token and answers the ended poll', async () => {
    endsAfterSending()

    const res = await end()

    expect(h.sendPollEvent.mock.calls).toStrictEqual([[TOKEN, ROOM, 'org.matrix.msc3381.poll.end', {
      'm.relates_to': { rel_type: 'm.reference', event_id: EVENT },
      'org.matrix.msc3381.poll.end': {},
      'org.matrix.msc1767.text': TEXT,
    }]])
    expect([res.status, res.body]).toStrictEqual([200, {
      success: true,
      data: {
        answers: [{ id: '1', votes: 2 }, { id: '2', votes: 1 }, { id: '3', votes: 0 }],
        voters: 3,
        mine: ['1'],
        ended: true,
        hidden: false,
        canEnd: false,
      },
    }])
    expect(h.serviceAccount).not.toHaveBeenCalled()
  })

  it.each([
    ['an open poll', {}],
    ['a hidden poll', { hidden: true }],
    ['a poll with names', { showVoters: true as const }],
    ['a hidden poll with names', { hidden: true, showVoters: true as const }],
  ])('writes the counts of %s into the end event, without a name, and answers them', async (_name, poll) => {
    endsAfterSending(poll)

    const res = await end()

    expect(sentText()).toBe(TEXT)
    expect(JSON.stringify(h.sendPollEvent.mock.calls)).not.toMatch(/null|undefined|Anna|Arnold|Ben|Brandt|anna_40|carla/)
    const data = res.body.data as { answers: { votes: number; names?: string[] }[]; ended: boolean; hidden: boolean }
    expect([data.ended, data.hidden, data.answers.map((a) => a.votes)]).toEqual([true, false, [2, 1, 0]])
    expect(data.answers[0]?.names).toEqual('showVoters' in poll ? ['Anna Arnold'] : undefined)
  })

  it.each([
    ['refused', inProcess(403), 403, 'forbidden'],
    ['too many messages', fromService(429), 429, 'rate_limited'],
    ['an outage', inProcess(500), 503, 'chat_unavailable'],
  ])('answers only the code when sending the end of a hidden poll is %s', async (_name, failure, status, code) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    endsAfterSending({ hidden: true, showVoters: true })
    h.sendPollEvent.mockRejectedValue(failure)

    const res = await end()

    expect([res.status, res.text]).toEqual([status, JSON.stringify({ success: false, error: code })])
    expect(h.getPoll).toHaveBeenCalledTimes(1)
    expect(h.listUsers).not.toHaveBeenCalled()
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Which day|Monday|: 2/)
  })

  it.each([
    ['another member', MEMBER],
    ['an admin who did not create it', { ...MEMBER, roles: ['it-admin', 'council-admin'] }],
  ])('answers 403 forbidden to %s and sends nothing', async (_name, user) => {
    h.getPoll.mockResolvedValue(pollData({ hidden: true }, { votes: votes(), sender: ANNA }))

    const res = await end({ user })

    expect([res.status, res.text]).toEqual([403, JSON.stringify({ success: false, error: 'forbidden' })])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it('answers 403 forbidden to another member also when the poll is already ended', async () => {
    h.getPoll.mockResolvedValue(pollData({}, { votes: votes(), endedAt: 1_000_000, sender: ANNA }))

    const res = await end()

    expect([res.status, res.body.error]).toEqual([403, 'forbidden'])
  })

  it('answers the result and sends nothing when the creator ends an ended poll again', async () => {
    h.getPoll.mockResolvedValue(pollData({ hidden: true }, { votes: votes(), endedAt: 1_000_000 }))

    const res = await end()

    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ ended: true, hidden: false, voters: 3, canEnd: false })
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it('answers 403 forbidden to a creator who has left the room, also for an ended poll', async () => {
    h.getJoinedRooms.mockResolvedValue([OTHER_ROOM])
    h.getPoll.mockResolvedValue(pollData({}, { votes: votes(), endedAt: 1_000_000 }))

    const res = await end()

    expect([res.status, res.text]).toEqual([403, JSON.stringify({ success: false, error: 'forbidden' })])
    expect(h.getPoll).not.toHaveBeenCalled()
  })

  it('answers 404 not_found for an unknown poll and sends nothing', async () => {
    h.getPoll.mockResolvedValue(null)

    const res = await end()

    expect([res.status, res.body.error]).toEqual([404, 'not_found'])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it('answers 403 forbidden when the chat server refuses the end in an archived room', async () => {
    endsAfterSending()
    h.getRoomArchiveMarker.mockResolvedValue({ org_unit_id: 'u1' })
    h.sendPollEvent.mockRejectedValue(fromService(403))

    const res = await end()

    expect([res.status, res.body]).toStrictEqual([403, { success: false, error: 'forbidden' }])
  })

  it.each([
    ['refused', inProcess(403), 403, 'forbidden'],
    ['too many requests', inProcess(429), 429, 'rate_limited'],
    ['down', fromService(502), 503, 'chat_unavailable'],
  ])('answers the code when reading the poll is %s', async (_name, failure, status, code) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.getPoll.mockRejectedValue(failure)

    const res = await end()

    expect([res.status, res.body]).toStrictEqual([status, { success: false, error: code }])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it('answers 200 without a result when the read after sending fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.getPoll.mockResolvedValueOnce(pollData({}, { votes: votes() })).mockRejectedValueOnce(fromService(502))

    const res = await end()

    expect([res.status, res.body]).toStrictEqual([200, { success: true, data: null }])
    expect(h.sendPollEvent).toHaveBeenCalledTimes(1)
  })

  it('answers 401 without a sign-in and sends nothing', async () => {
    const res = await end({ user: null })

    expect([res.status, res.body.error]).toEqual([401, 'Unauthenticated'])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })
})

describe('the end date of a poll', () => {
  const ENDS_AT = 'org.gremion.poll.ends_at'
  const NOW = Date.UTC(2027, 0, 10, 12, 0)
  const DAY = 86_400_000
  const create = (endsAt: unknown) =>
    call(CREATE, 'POST', { body: { question: 'Which day?', answers: ['Monday', 'Tuesday'], endsAt } })

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
  })

  it.each([
    ['a minute ahead', NOW + 60_000],
    ['366 days ahead', NOW + 366 * DAY],
  ])('sends a date %s with the start event, and the parser reads it', async (_name, endsAt) => {
    const res = await create(endsAt)

    expect(res.status).toBe(200)
    const content = h.sendPollEvent.mock.calls[0]![3] as Record<string, unknown>
    expect(content[ENDS_AT]).toBe(endsAt)
    expect(parsePollStart(content, NOW + 500)?.endsAt).toBe(endsAt)
  })

  it('sends no key without a date', async () => {
    await create(undefined)

    expect(h.sendPollEvent.mock.calls[0]![3]).not.toHaveProperty([ENDS_AT])
  })

  it.each([
    ['now', NOW],
    ['in the past', NOW - 1],
    ['more than a year ahead', NOW + 366 * DAY + 1],
    ['negative', -5],
    ['huge', 1e300],
    ['no whole number', NOW + 1000.5],
    ['text', String(NOW + DAY)],
    ['a date text', '2027-01-12T12:00:00Z'],
    ['null', null],
  ])('answers 400 invalid_end to a date that is %s and sends nothing', async (_name, endsAt) => {
    const res = await create(endsAt)

    expect([res.status, res.body]).toStrictEqual([400, { success: false, error: 'invalid_end' }])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  describe('once it has passed, read from the start event', () => {
    const start = {
      sender: ME,
      type: 'org.matrix.msc3381.poll.start',
      origin_server_ts: NOW - 2 * DAY,
      content: {
        'org.matrix.msc3381.poll.start': {
          kind: 'org.matrix.msc3381.poll.disclosed',
          question: { 'org.matrix.msc1767.text': 'Which day?' },
          answers: [{ id: '1', 'org.matrix.msc1767.text': 'Monday' }],
        },
        [ENDS_AT]: NOW - DAY,
      },
    }
    beforeEach(() => {
      h.getPoll.mockImplementation(() => readPoll(start, async () => ({ chunk: [] }), async () => ({})))
    })

    it('refuses a vote as ended and sends nothing', async () => {
      const res = await call(VOTE, 'PUT', { body: { answers: ['1'] } })

      expect([res.status, res.body.error]).toEqual([409, 'poll_ended'])
      expect(h.sendPollEvent).not.toHaveBeenCalled()
    })

    it('has nothing left to end for its creator', async () => {
      const res = await call(END, 'POST')

      expect(res.body.data).toMatchObject({ ended: true, canEnd: false })
      expect(h.sendPollEvent).not.toHaveBeenCalled()
    })
  })
})
