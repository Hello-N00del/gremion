// GET /api/messages/rooms reports whether each room is really end-to-end encrypted, read from the
// room's own m.room.encryption state. The page labels the room from this field and never from a
// constant. Only a positive answer (state present with an algorithm) counts as encrypted; a missing
// state event is "not encrypted"; any other answer is "unknown" and the page then makes no claim.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Role } from '$lib/auth/types'

const { mockGetMatrixToken, mockGetJoinedRooms, mockUnread, mockMarker, mockFetch } = vi.hoisted(() => ({
  mockGetMatrixToken: vi.fn(),
  mockGetJoinedRooms: vi.fn(),
  mockUnread: vi.fn(),
  mockMarker: vi.fn(),
  mockFetch: vi.fn(),
}))

vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    matrix: () => ({
      getMatrixToken: mockGetMatrixToken,
      getJoinedRooms: mockGetJoinedRooms,
      unreadMessageCountsByRoom: mockUnread,
    }),
    synapse: () => ({ listAllRoomIds: vi.fn(), forceJoinRoom: vi.fn() }),
  }),
}))
vi.mock('$lib/server/tenant/context', () => ({
  getTenant: () => ({ id: 'default', slug: 'default' }),
}))
vi.mock('$lib/server/messages/admin/room-admin', () => ({
  getRoomArchiveMarker: mockMarker,
  createRoom: vi.fn(),
}))
vi.mock('$lib/server/db', () => ({
  getDb: () => () => Promise.resolve([]),
}))
vi.stubGlobal('fetch', mockFetch)

let GET: (event: unknown) => Promise<Response>

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Per-room answers for the m.room.encryption state; m.room.name always answers a name. */
function answers(byRoom: Record<string, () => Response | Promise<Response>>) {
  mockFetch.mockImplementation(async (url: string) => {
    if (url.includes('/state/m.room.name')) return json(200, { name: 'Raum' })
    if (url.includes('/state/m.room.encryption')) {
      const room = decodeURIComponent(url.split('/rooms/')[1].split('/state/')[0])
      return byRoom[room]()
    }
    return json(404, {})
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
  mockGetMatrixToken.mockResolvedValue('matrix-token')
  mockUnread.mockResolvedValue(new Map())
  mockMarker.mockResolvedValue(null)
  GET = (await import('./+server')).GET as (event: unknown) => Promise<Response>
})

const USER = { id: 'u', roles: [Role.Member], groups: [], email: 'u@example.org', name: 'u' }

function event() {
  return {
    locals: { user: USER, auth: async () => ({ user: USER, accessToken: 'kc-jwt' }) },
    params: {},
    request: new Request('http://localhost/api/messages/rooms'),
    url: new URL('http://localhost/api/messages/rooms'),
  } as never
}

async function rooms() {
  const res = await GET(event())
  expect(res.status, await res.clone().text()).toBe(200)
  return (await res.json()).data as Array<{ roomId: string; encrypted?: boolean }>
}

describe('GET /api/messages/rooms: encrypted flag', () => {
  it('marks a room with an encryption state event encrypted:true and one without encrypted:false', async () => {
    mockGetJoinedRooms.mockResolvedValue(['!enc:matrix.test', '!plain:matrix.test'])
    answers({
      '!enc:matrix.test': () => json(200, { algorithm: 'm.megolm.v1.aes-sha2' }),
      '!plain:matrix.test': () => json(404, { errcode: 'M_NOT_FOUND', error: 'Event not found.' }),
    })
    const data = await rooms()
    expect(data.find((r) => r.roomId === '!enc:matrix.test')?.encrypted).toBe(true)
    expect(data.find((r) => r.roomId === '!plain:matrix.test')?.encrypted).toBe(false)
  })

  it('does not claim encryption on an answer that carries no algorithm, a server error or a network failure', async () => {
    mockGetJoinedRooms.mockResolvedValue(['!empty:matrix.test', '!err:matrix.test', '!down:matrix.test'])
    answers({
      '!empty:matrix.test': () => json(200, { name: 'Raum' }),
      '!err:matrix.test': () => json(500, { errcode: 'M_UNKNOWN' }),
      '!down:matrix.test': () => { throw new Error('ECONNRESET') },
    })
    const data = await rooms()
    for (const r of data) expect(r.encrypted, r.roomId).not.toBe(true)
    // unknown is reported as unknown, not as "not encrypted": the page then shows no claim either way
    expect(data.find((r) => r.roomId === '!err:matrix.test')?.encrypted).toBeUndefined()
    expect(data.find((r) => r.roomId === '!down:matrix.test')?.encrypted).toBeUndefined()
  })

  it('reads the state with the caller\'s own Matrix token', async () => {
    mockGetJoinedRooms.mockResolvedValue(['!enc:matrix.test'])
    answers({ '!enc:matrix.test': () => json(404, { errcode: 'M_NOT_FOUND' }) })
    await rooms()
    const call = mockFetch.mock.calls.find((c) => String(c[0]).includes('/state/m.room.encryption'))
    expect(call).toBeDefined()
    expect((call![1] as { headers: Record<string, string> }).headers.Authorization).toBe('Bearer matrix-token')
  })
})
