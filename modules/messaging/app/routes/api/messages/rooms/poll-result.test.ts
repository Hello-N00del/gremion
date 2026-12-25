// GET /api/messages/rooms/[roomId]/polls/[eventId]: the result of a poll for a member of its room. The route,
// the counting and the name resolver run for real; the chat clients, the identity data, the tenant and the
// archive marker are replaced. No database, no chat server.
import { error } from '@sveltejs/kit'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PollData, PollInfo } from '$lib/server/messages/polls/poll-events'

const h = vi.hoisted(() => ({
  resolveMatrixCreds: vi.fn(),
  getJoinedRooms: vi.fn(),
  getPoll: vi.fn(),
  getRoomArchiveMarker: vi.fn(),
  listUsers: vi.fn(),
  isAccountActive: vi.fn(),
}))

vi.mock('$lib/server/tenant/context', () => ({
  currentTenantId: () => 'default',
  getTenant: () => ({ id: 'default', slug: 'default' }),
}))
vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    resolveMatrixCreds: h.resolveMatrixCreds,
    matrix: () => ({ getJoinedRooms: h.getJoinedRooms, getPoll: h.getPoll }),
  }),
}))
vi.mock('$lib/server/messages/admin/room-admin', () => ({ getRoomArchiveMarker: h.getRoomArchiveMarker }))
vi.mock('$lib/server/messages/matrix-client', () => ({ getMatrixClient: vi.fn() }))
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClientForCurrentTenant: () => ({ listUsers: h.listUsers }),
}))
vi.mock('$lib/server/messages/synapse-admin', () => ({
  getSynapseAdmin: () => ({ isAccountActive: h.isAccountActive }),
}))
vi.mock('$lib/server/db', () => ({ getDb: vi.fn() }))
vi.mock('$lib/server/erasure/erased-people', () => ({ erasedSubjects: async () => new Set() }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: vi.fn() }))

const { GET } = await import('./[roomId]/polls/[eventId]/+server')
const { __resetSenderNamesForTests } = await import('$lib/server/messages/sender-names')

const ROOM = '!room1:matrix.test'
const EVENT = '$poll1:matrix.test'
const TOKEN = 'token-of-the-caller'
const ME = '@me_40example.org:matrix.test'
const ANNA = '@anna_40example.org:matrix.test'
const BEN = '@ben_40example.org:matrix.test'
const MEMBER = { id: 'm-1', roles: [], groups: [], email: 'm@example.org', name: 'm' }

const PEOPLE: Record<string, { firstName: string; lastName: string; email: string }> = {
  'anna_40example.org': { firstName: 'Anna', lastName: 'Arnold', email: 'anna@example.org' },
  'ben_40example.org': { firstName: 'Ben', lastName: 'Brandt', email: 'ben@example.org' },
}

const POLL: PollInfo = {
  question: 'Which day?',
  answers: [{ id: '1', text: 'Monday' }, { id: '2', text: 'Tuesday' }],
  maxSelections: 1,
  hidden: false,
}

function pollData(poll: Partial<PollInfo> = {}, endedAt: number | null = null): PollData {
  return {
    poll: { ...POLL, ...poll },
    sender: ME,
    endedAt,
    votes: [
      { eventId: '$vote-anna', sender: ANNA, ts: 10, answers: ['1'] },
      { eventId: '$vote-ben', sender: BEN, ts: 11, answers: ['2'] },
      { eventId: '$vote-me', sender: ME, ts: 12, answers: ['1'] },
    ],
  }
}

// The two shapes a refused chat-server call has in the web app.
const inProcess = (status: number) => new Error(`Matrix GET /_matrix/client/v3/rooms/x → ${status}: no`)
const fromService = (status: number) =>
  Object.assign(new Error(`[messages-service-client] Leaf returned ${status}: no`), { status })

interface Answer {
  status: number
  text: string
  body: { success?: boolean; error?: unknown; data?: unknown }
  cache: string | null
}

async function get({ user = MEMBER as unknown, roomId = ROOM } = {}): Promise<Answer> {
  const url = new URL('http://localhost/api/messages/rooms/r/polls/e')
  try {
    const res = await GET({
      locals: { user, auth: async () => ({ user, accessToken: 'kc-jwt' }) },
      params: { roomId, eventId: EVENT },
      request: new Request(url),
      url,
    } as never)
    const text = await res.text()
    return { status: res.status, text, body: JSON.parse(text), cache: res.headers.get('Cache-Control') }
  } catch (e) {
    const err = e as { status?: unknown; body?: { message?: unknown } }
    if (typeof err.status !== 'number') throw e
    return { status: err.status, text: '', body: { error: err.body?.message }, cache: null }
  }
}

beforeEach(() => {
  __resetSenderNamesForTests()
  vi.restoreAllMocks()
  h.resolveMatrixCreds.mockReset().mockResolvedValue({ userId: ME, accessToken: TOKEN })
  h.getJoinedRooms.mockReset().mockResolvedValue([ROOM])
  h.getPoll.mockReset().mockResolvedValue(pollData())
  h.getRoomArchiveMarker.mockReset().mockResolvedValue(null)
  h.isAccountActive.mockReset().mockResolvedValue(true)
  h.listUsers.mockReset().mockImplementation(async ({ username }: { username: string }) =>
    PEOPLE[username] ? [{ id: username, username, ...PEOPLE[username] }] : [],
  )
})

describe('GET a poll result', () => {
  it('answers the counts of an open poll, read with the caller\'s token and not to be stored', async () => {
    const res = await get()

    expect(res.status).toBe(200)
    expect(res.cache).toBe('no-store')
    expect(res.body).toStrictEqual({
      success: true,
      data: {
        answers: [{ id: '1', votes: 2 }, { id: '2', votes: 1 }],
        voters: 3,
        mine: ['1'],
        ended: false,
        hidden: false,
        canEnd: true,
      },
    })
    expect(h.getJoinedRooms).toHaveBeenCalledWith(TOKEN)
    expect(h.getPoll).toHaveBeenCalledWith(TOKEN, ROOM, EVENT)
  })

  it.each([
    ['open', pollData({ hidden: true }), null, { hidden: true, ended: false }, [null, null]],
    ['ended', pollData({ hidden: true }, 99), null, { hidden: false, ended: true }, [2, 1]],
    ['in an archived room', pollData({ hidden: true }), { org_unit_id: 'u1' }, { hidden: false, ended: false }, [2, 1]],
  ])('answers a hidden poll that is %s', async (_name, data, marker, state, counts) => {
    h.getPoll.mockResolvedValue(data)
    h.getRoomArchiveMarker.mockResolvedValue(marker)

    const res = await get()

    expect(res.body.data).toMatchObject({ ...state, voters: 3, mine: ['1'] })
    expect((res.body.data as { answers: { votes: unknown }[] }).answers.map((a) => a.votes)).toEqual(counts)
  })

  it('holds no voter id, no name and no key names for a poll without the choice', async () => {
    const res = await get()

    for (const value of [ANNA, BEN, ME, 'Anna', 'Arnold', 'Brandt', '$vote', 'matrix.test', 'example.org', '"names"', '"unnamed"']) {
      expect(res.text).not.toContain(value)
    }
    expect(h.listUsers).not.toHaveBeenCalled()
  })

  it('holds the names, and no voter id or address, for a poll with the choice', async () => {
    h.getPoll.mockResolvedValue(pollData({ showVoters: true }))

    const res = await get()

    expect((res.body.data as { answers: unknown }).answers).toStrictEqual([
      { id: '1', votes: 2, names: ['Anna Arnold'], unnamed: 1 },
      { id: '2', votes: 1, names: ['Ben Brandt'], unnamed: 0 },
    ])
    for (const value of [ANNA, BEN, ME, '$vote', 'matrix.test', 'example.org', '_40']) {
      expect(res.text).not.toContain(value)
    }
  })

  it('answers 401 without a sign-in and reads nothing', async () => {
    const res = await get({ user: null })

    expect([res.status, res.body.error]).toEqual([401, 'Unauthenticated'])
    expect(h.getPoll).not.toHaveBeenCalled()
  })

  it('answers 403 forbidden to a caller who has not joined the room', async () => {
    h.getJoinedRooms.mockResolvedValue(['!other:matrix.test'])

    const res = await get()

    expect([res.status, res.body.error]).toEqual([403, 'forbidden'])
    expect(h.getPoll).not.toHaveBeenCalled()
  })

  it('answers 404 not_found where there is no poll', async () => {
    h.getPoll.mockResolvedValue(null)

    const res = await get()

    expect([res.status, res.body.error]).toEqual([404, 'not_found'])
  })

  it.each([
    ['the in-process client', inProcess(403)],
    ['the messages service', fromService(403)],
  ])('answers 403 forbidden to a refused read of %s', async (_name, failure) => {
    h.getPoll.mockRejectedValue(failure)

    const res = await get()

    expect([res.status, res.body.error]).toEqual([403, 'forbidden'])
  })

  it.each([
    ['the in-process client', inProcess(429)],
    ['the messages service', fromService(429)],
  ])('answers 429 rate_limited when %s is told to wait', async (_name, failure) => {
    h.getPoll.mockRejectedValue(failure)

    const res = await get()

    expect([res.status, res.body]).toEqual([429, { success: false, error: 'rate_limited' }])
  })

  it.each([
    ['no chat id and token', () => h.resolveMatrixCreds.mockResolvedValue({ userId: '', accessToken: '' })],
    ['a refused chat sign-in', () => h.resolveMatrixCreds.mockImplementation(async () => { throw error(403, 'Chat ist nicht verfügbar.') })],
  ])('answers 503 chat_unavailable with %s', async (_name, arrange) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    arrange()

    const res = await get()

    expect([res.status, res.body]).toEqual([503, { success: false, error: 'chat_unavailable' }])
    expect(h.getJoinedRooms).not.toHaveBeenCalled()
  })

  it.each([
    ['the joined rooms', () => h.getJoinedRooms.mockRejectedValue(inProcess(500))],
    ['the poll', () => h.getPoll.mockRejectedValue(fromService(502))],
    ['its relations', () => h.getPoll.mockRejectedValue(new Error('Poll relations exceed 10 pages'))],
  ])('answers 503 chat_unavailable when reading %s fails, with a log line without voters', async (_name, arrange) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    arrange()

    const res = await get()

    expect([res.status, res.body.error]).toEqual([503, 'chat_unavailable'])
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/anna|ben_40/)
  })
})
