import { beforeEach, describe, expect, it, vi } from 'vitest'

// The live sync stream carried the Matrix id as the sender's display name. Every snapshot it
// writes now has the names resolved (once per sender), so the page never has to show an id.

const m = vi.hoisted(() => ({
  getMatrixToken: vi.fn(),
  sync: vi.fn(),
  listUsers: vi.fn(),
  getUserId: vi.fn(),
  /** The sign-in ids the erasure reports know. */
  erased: new Set<string>(),
}))

vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    matrix: () => ({ getMatrixToken: m.getMatrixToken, sync: m.sync, getUserId: m.getUserId }),
  }),
}))
vi.mock('$lib/server/tenant/context', () => ({ currentTenantId: () => 'tenant-a' }))
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClientForCurrentTenant: () => ({ listUsers: m.listUsers }),
}))
vi.mock('$lib/server/messages/synapse-admin', () => ({ getSynapseAdmin: () => ({ isAccountActive: async () => true }) }))
vi.mock('$lib/server/db', () => ({ getDb: () => 'the tenant database' }))
vi.mock('$lib/server/erasure/erased-people', () => ({
  erasedSubjects: async (_db: unknown, _tenantId: string, ids: readonly string[]) => new Set(ids.filter((id) => m.erased.has(id))),
}))

import { m as messages } from '$lib/i18n/paraglide/messages.js'

const ERIKA = '@erika_40example.org:matrix.test'
const MAX = '@max.mustermann_40example.org:matrix.test'
const user = { id: 'u', email: 'u@example.org', name: 'u' }
const locals = { user, auth: async () => ({ user, accessToken: 'kc-jwt' }) }

function ev(id: string, from: string) {
  return { eventId: id, sender: from, senderDisplayName: from, type: 'm.text', body: id, ts: 1 }
}

beforeEach(async () => {
  m.erased = new Set()
  m.getMatrixToken.mockReset().mockResolvedValue('mx')
  m.getUserId.mockReset().mockResolvedValue(ERIKA)
  // one snapshot, then a failure so the stream ends and can be read to the end
  m.sync.mockReset()
    .mockResolvedValueOnce({
      nextBatch: 'b1',
      rooms: [
        { roomId: '!a:matrix.test', unreadCount: 1, events: [ev('$1', ERIKA), ev('$2', MAX)] },
        { roomId: '!b:matrix.test', unreadCount: 0, events: [ev('$3', ERIKA)], cutOffAt: 't7' },
      ],
    })
    .mockRejectedValue(new Error('stop'))
  m.listUsers.mockReset().mockImplementation(async ({ username }: { username: string }) =>
    username === 'erika_40example.org'
      ? [{ id: 'k1', username, email: 'erika@example.org', firstName: 'Erika', lastName: 'Muster' }]
      : [],
  )
  ;(await import('$lib/server/messages/sender-names')).__resetSenderNamesForTests()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/messages/sync', () => {
  it('writes no part of the name of an erased person into a live snapshot', async () => {
    m.getUserId.mockResolvedValue(MAX)
    m.erased.add('k1')
    const { GET } = await import('./+server')

    const res = await GET({
      locals,
      request: new Request('http://localhost/api/messages/sync'),
      url: new URL('http://localhost/api/messages/sync'),
    } as never)
    const line = (await res.text()).split('\n').find((l) => l.startsWith('data: '))!

    expect(line.toLowerCase()).not.toMatch(/erika|muster(?!mann)/)
    expect(line).toContain(messages['api.deletedMember']())
  })

  it('keeps the caller\'s own messages marked, and writes no chat id, while the identity service is down', async () => {
    m.listUsers.mockReset().mockRejectedValue(new Error('down'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { GET } = await import('./+server')

    const res = await GET({
      locals,
      request: new Request('http://localhost/api/messages/sync'),
      url: new URL('http://localhost/api/messages/sync'),
    } as never)
    const line = (await res.text()).split('\n').find((l) => l.startsWith('data: '))!
    const snap = JSON.parse(line.slice('data: '.length)) as {
      rooms: Array<{ events: Array<{ own?: boolean; sender: string }> }>
    }
    const events = snap.rooms.flatMap((r) => r.events)

    expect(events.map((e) => e.own === true)).toEqual([true, false, true])
    expect(events.map((e) => e.sender)).toEqual(['@unknown:invalid', '@unknown:invalid', '@unknown:invalid'])
    expect(line.toLowerCase()).not.toMatch(/erika|mustermann/)
  })

  it('writes snapshots whose senders carry display names', async () => {
    const { GET } = await import('./+server')
    const res = await GET({
      locals,
      request: new Request('http://localhost/api/messages/sync'),
      url: new URL('http://localhost/api/messages/sync'),
    } as never)
    const text = await res.text()
    const line = text.split('\n').find((l) => l.startsWith('data: '))
    expect(line).toBeTruthy()
    const snap = JSON.parse(line!.slice('data: '.length)) as {
      nextBatch: string
      rooms: Array<{ roomId: string; unreadCount: number; events: Array<{ senderDisplayName: string; sender: string }> }>
    }
    expect(snap.nextBatch).toBe('b1')
    expect(snap.rooms[0]!.unreadCount).toBe(1)
    expect(snap.rooms[0]!.events.map((e) => e.senderDisplayName)).toEqual(['Erika Muster', messages['api.deletedMember']()])
    expect(snap.rooms[1]!.events[0]!.senderDisplayName).toBe('Erika Muster')
    expect(snap.rooms[0]!.events[0]!.sender).toBe(ERIKA)
    expect(snap.rooms[0]!.events[1]!.sender).toBe('@deleted:invalid')
    // Where a cut-off timeline starts goes to the page with its room.
    expect(snap.rooms[1]).toHaveProperty('cutOffAt', 't7')
    // one lookup per distinct sender across the whole snapshot
    expect(m.listUsers).toHaveBeenCalledTimes(2)
  })
})

describe('GET /api/messages/sync: own and deleted messages', () => {
  it('sets own on the caller\'s messages in every snapshot, passes deletions through, one id lookup per stream', async () => {
    m.sync.mockReset()
      .mockResolvedValueOnce({
        nextBatch: 'b1',
        rooms: [{ roomId: '!a:matrix.test', unreadCount: 0, events: [ev('$1', ERIKA), ev('$2', MAX)], redactions: ['$0'] }],
      })
      .mockResolvedValueOnce({
        nextBatch: 'b2',
        rooms: [{ roomId: '!a:matrix.test', unreadCount: 0, events: [{ ...ev('$3', ERIKA), body: '', deleted: true }], redactions: [] }],
      })
      .mockRejectedValue(new Error('stop'))
    const { GET } = await import('./+server')
    const res = await GET({
      locals,
      request: new Request('http://localhost/api/messages/sync'),
      url: new URL('http://localhost/api/messages/sync'),
    } as never)
    const snaps = (await res.text())
      .split('\n')
      .filter((l) => l.startsWith('data: {"nextBatch"'))
      .map((l) => JSON.parse(l.slice('data: '.length)) as {
        rooms: Array<{ redactions: string[]; events: Array<{ own?: boolean; deleted?: boolean; body: string }> }>
      })

    expect(snaps).toHaveLength(2)
    expect(snaps[0]!.rooms[0]!.events.map((e) => e.own === true)).toEqual([true, false])
    expect(snaps[0]!.rooms[0]!.redactions).toEqual(['$0'])
    expect(snaps[1]!.rooms[0]!.events[0]).toMatchObject({ own: true, deleted: true, body: '' })
    expect(snaps[1]!.rooms[0]!.redactions).toEqual([])
    expect(m.getUserId.mock.calls).toEqual([['mx']])
  })
})
