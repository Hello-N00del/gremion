import { beforeEach, describe, expect, it, vi } from 'vitest'

// The history route returned the Matrix id as the sender's display name. It now names every sender
// from the tenant's identity data, once per sender, and never shows an address.

const m = vi.hoisted(() => ({
  getMatrixToken: vi.fn(),
  getJoinedRooms: vi.fn(),
  getMessages: vi.fn(),
  listUsers: vi.fn(),
  getUserId: vi.fn(),
  /** The sign-in ids the erasure reports know. */
  erased: new Set<string>(),
}))

vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    matrix: () => ({
      getMatrixToken: m.getMatrixToken,
      getJoinedRooms: m.getJoinedRooms,
      getMessages: m.getMessages,
      getUserId: m.getUserId,
    }),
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

const ROOM = '!room1:matrix.test'
const ERIKA = '@erika_40example.org:matrix.test'
const MAX = '@max.mustermann_40example.org:matrix.test'
const user = { id: 'u', email: 'u@example.org', name: 'u' }
const locals = { user, auth: async () => ({ user, accessToken: 'kc-jwt' }) }

import { m as messages } from '$lib/i18n/paraglide/messages.js'

let history: (e: unknown) => Promise<Response>
let sender: typeof import('$lib/server/messages/sender-names')

function msg(id: string, from: string) {
  return { eventId: id, sender: from, senderDisplayName: from, type: 'm.text', body: id, ts: 1 }
}

async function get() {
  const res = await history({
    locals,
    params: { roomId: ROOM },
    request: new Request('http://localhost/x'),
    url: new URL('http://localhost/api/messages/rooms/r/messages'),
  })
  return (await res.json()) as { data: { messages: Array<{ sender: string; senderDisplayName: string }> } }
}

beforeEach(async () => {
  process.env.AUTH_SECRET = 'test-secret'
  m.erased = new Set()
  m.getMatrixToken.mockReset().mockResolvedValue('mx')
  m.getUserId.mockReset().mockResolvedValue(ERIKA)
  m.getJoinedRooms.mockReset().mockResolvedValue([ROOM])
  m.getMessages.mockReset().mockResolvedValue({
    messages: [msg('$1', ERIKA), msg('$2', MAX), msg('$3', ERIKA)],
    end: 'e',
  })
  m.listUsers.mockReset().mockImplementation(async ({ username }: { username: string }) =>
    username === 'erika_40example.org'
      ? [{ id: 'k1', username, email: 'erika@example.org', firstName: 'Erika', lastName: 'Muster' }]
      : [],
  )
  sender = await import('$lib/server/messages/sender-names')
  sender.__resetSenderNamesForTests()
  history = (await import('./+server')).GET as typeof history
})

describe('GET /api/messages/rooms/[roomId]/messages', () => {
  it('returns the member display name, and the neutral text for a sender without a sign-in account', async () => {
    const { data } = await get()
    expect(data.messages.map((x) => x.senderDisplayName)).toEqual(['Erika Muster', messages['api.deletedMember'](), 'Erika Muster'])
    expect(data.messages.map((x) => x.sender)).toEqual([ERIKA, '@deleted:invalid', ERIKA])
  })

  it('holds no part of the name of an erased person, and all the content', async () => {
    m.getUserId.mockResolvedValue(MAX)
    m.erased.add('k1')

    const answer = await get()

    expect(JSON.stringify(answer).toLowerCase()).not.toMatch(/erika|muster(?!mann)/)
    expect((answer.data.messages as Array<{ body?: string }>).map((x) => x.body)).toEqual(['$1', '$2', '$3'])
  })

  it('looks each sender up once, not once per message', async () => {
    await get()
    expect(m.listUsers).toHaveBeenCalledTimes(2)
    await get()
    expect(m.listUsers).toHaveBeenCalledTimes(2)
  })

  it('shows no address and no Matrix id as a name', async () => {
    const { data } = await get()
    for (const x of data.messages) {
      expect(x.senderDisplayName).not.toMatch(/[@:]/)
    }
  })

  it('still returns the messages when the identity service is down', async () => {
    m.listUsers.mockReset().mockRejectedValue(new Error('down'))
    const { data } = await get()
    const unknown = messages['status.unknown']()
    expect(data.messages.map((x) => x.senderDisplayName)).toEqual([unknown, unknown, unknown])
    expect(data.messages.map((x) => (x as { body?: string }).body)).toEqual(['$1', '$2', '$3'])
  })

  it('keeps the caller\'s own messages marked, and sends no chat id, while the identity service is down', async () => {
    m.listUsers.mockReset().mockRejectedValue(new Error('down'))

    const answer = await get()

    expect(answer.data.messages.map((x) => (x as { own?: boolean }).own === true)).toEqual([true, false, true])
    expect(answer.data.messages.map((x) => x.sender)).toEqual(['@unknown:invalid', '@unknown:invalid', '@unknown:invalid'])
    expect(JSON.stringify(answer).toLowerCase()).not.toMatch(/erika|mustermann/)
  })
})

describe('GET /api/messages/rooms/[roomId]/messages: own and deleted messages', () => {
  it('sets own on the caller\'s messages only, with one id lookup per request', async () => {
    const { data } = await get()

    expect(data.messages.map((x) => (x as { own?: boolean }).own === true)).toEqual([true, false, true])
    expect(m.getUserId.mock.calls).toEqual([['mx']])
  })

  it('passes a deleted message through', async () => {
    m.getMessages.mockResolvedValue({ messages: [{ ...msg('$1', MAX), body: '', deleted: true }], end: 'e' })

    const { data } = await get()

    expect(data.messages[0]).toMatchObject({ eventId: '$1', body: '', deleted: true })
  })

  it.each([
    ['is empty', () => m.getUserId.mockResolvedValue('')],
    ['cannot be read', () => m.getUserId.mockRejectedValue(new Error('down'))],
  ])('marks nothing as own, with a warning without the token, when the chat id %s', async (_name, arrange) => {
    arrange()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { data } = await get()

    expect(data.messages).toHaveLength(3)
    expect(data.messages.some((x) => (x as { own?: boolean }).own === true)).toBe(false)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(warn.mock.calls)).not.toContain('"mx"')
    warn.mockRestore()
  })
})
