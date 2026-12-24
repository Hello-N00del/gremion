// The writing routes of chat polls: create, vote and end. The routes, the content builders, the counting and
// the name resolver run for real; the chat clients, the identity data, the tenant and the archive marker are
// replaced. No database, no chat server.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parsePollStart } from '$lib/server/messages/polls/poll-events'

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
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: vi.fn() }))

const { POST: CREATE } = await import('./[roomId]/polls/+server')
const { __resetSenderNamesForTests } = await import('$lib/server/messages/sender-names')

const ROOM = '!room1:matrix.test'
const OTHER_ROOM = '!room2:matrix.test'
const EVENT = '$poll1:matrix.test'
const TOKEN = 'token-of-the-caller'
const ME = '@me_40example.org:matrix.test'
const MEMBER = { id: 'm-1', roles: [], groups: [], email: 'm@example.org', name: 'm' }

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
  h.listUsers.mockReset().mockResolvedValue([])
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
    }]])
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
    expect(parsePollStart(sentContent())).toStrictEqual({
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
      expect(parsePollStart(sentContent())).not.toHaveProperty('showVoters')
    },
  )

  const answers = (count: number) => Array.from({ length: count }, (_, i) => `answer ${i + 1}`)

  it.each([
    ['a question of one character', { question: 'q' }],
    ['a question of 300 characters between spaces', { question: `  ${'q'.repeat(300)}  ` }],
    ['two answers', { answers: answers(2) }],
    ['twenty answers', { answers: answers(20) }],
    ['an answer of one character', { answers: ['a', 'b'] }],
    ['an answer of 200 characters between spaces', { answers: [` ${'a'.repeat(200)} `, 'b'] }],
    ['answers that differ only in case', { answers: ['Yes', 'yes'] }],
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
