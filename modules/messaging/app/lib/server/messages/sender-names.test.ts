import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  tenantId: 'tenant-a' as string | null,
  listUsers: vi.fn(),
  clientBuilds: 0,
  clientError: null as Error | null,
  isAccountActive: vi.fn(),
  adminBuilds: 0,
  adminError: null as Error | null,
  /** The sign-in ids the erasure reports know. */
  erased: new Set<string>(),
  erasedError: null as Error | null,
  botId: '',
  chatError: null as Error | null,
}))

vi.mock('./matrix-client', () => ({
  getMatrixClient: () => {
    if (m.chatError) throw m.chatError
    return { getAdminBotUserId: () => m.botId }
  },
}))

vi.mock('$lib/server/db', () => ({ getDb: () => 'the tenant database' }))
vi.mock('$lib/server/erasure/erased-people', () => ({
  erasedSubjects: async (_db: unknown, _tenantId: string, ids: readonly string[]) => {
    if (m.erasedError) throw m.erasedError
    return new Set(ids.filter((id) => m.erased.has(id)))
  },
}))

vi.mock('./synapse-admin', () => ({
  getSynapseAdmin: () => {
    m.adminBuilds++
    if (m.adminError) throw m.adminError
    return { isAccountActive: m.isAccountActive }
  },
}))

vi.mock('$lib/server/tenant/context', () => ({
  currentTenantId: () => {
    if (m.tenantId === null) throw new Error('No tenant context')
    return m.tenantId
  },
}))
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClientForCurrentTenant: () => {
    m.clientBuilds++
    if (m.clientError) throw m.clientError
    return { listUsers: m.listUsers }
  },
}))

import {
  __resetSenderNamesForTests,
  createSenderNameResolver,
  evictSenderNameResolver,
  getSenderNameResolver,
  tryGetSenderNameResolver,
  voterNames,
  nameSyncResponse,
  withSenderNames,
} from './sender-names'
import { m as messages } from '$lib/i18n/paraglide/messages.js'

const ERIKA = '@erika_40example.org:matrix.example.org'
const MAX = '@max.mustermann_40example.org:matrix.example.org'

function msg(sender: string, id = sender) {
  return { eventId: id, sender, senderDisplayName: sender, type: 'm.text', body: 'hi', ts: 1 }
}

beforeEach(() => {
  m.tenantId = 'tenant-a'
  m.clientBuilds = 0
  m.clientError = null
  m.adminBuilds = 0
  m.adminError = null
  m.erased = new Set()
  m.erasedError = null
  m.botId = ''
  m.chatError = null
  m.isAccountActive.mockReset().mockResolvedValue(true)
  m.listUsers.mockReset().mockImplementation(async ({ username }: { username: string }) => {
    if (username === 'erika_40example.org') {
      return [{ id: 'u1', username, email: 'erika@example.org', firstName: 'Erika', lastName: 'Muster' }]
    }
    return []
  })
  __resetSenderNamesForTests()
})

describe('createSenderNameResolver', () => {
  it('resolves a member by the Keycloak username in the Matrix localpart', async () => {
    const r = createSenderNameResolver(async (username) => {
      expect(username).toBe('erika_40example.org')
      return { firstName: 'Erika', lastName: 'Muster' }
    })
    expect((await r.resolveMany([ERIKA])).get(ERIKA)).toBe('Erika Muster')
  })

  it('resolves once per sender, not once per message or per call', async () => {
    const lookup = vi.fn(async () => ({ firstName: 'Erika', lastName: 'Muster' }))
    const r = createSenderNameResolver(lookup)
    await r.resolveMany([ERIKA, ERIKA, ERIKA])
    await r.resolveMany([ERIKA])
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('shares one in-flight lookup between concurrent callers', async () => {
    let release: (v: { firstName: string; lastName: string }) => void = () => {}
    const lookup = vi.fn(() => new Promise<{ firstName: string; lastName: string }>((res) => { release = res }))
    const r = createSenderNameResolver(lookup)
    const a = r.resolveMany([ERIKA])
    const b = r.resolveMany([ERIKA])
    release({ firstName: 'Erika', lastName: 'Muster' })
    await Promise.all([a, b])
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('removes the name of an unknown member, and reads no name from the id when the lookup of an active account fails', async () => {
    const r = createSenderNameResolver(
      async (u) => {
        if (u.startsWith('max')) throw new Error('keycloak down')
        return null
      },
      { accountActive: async () => true },
    )
    const names = await r.resolveMany([ERIKA, MAX])
    expect(names.get(ERIKA)).toBeNull()
    expect(names.get(MAX)).toBeUndefined()
    expect(names.has(MAX)).toBe(true)
  })

  it('never uses an address, not even one stored as the name', async () => {
    const r = createSenderNameResolver(async () => ({ firstName: 'erika@example.org', lastName: '' }), { accountActive: async () => true })
    expect((await r.resolveMany([ERIKA])).get(ERIKA)).toBe('Erika')
  })

  it('retries a failed lookup sooner than a hit expires', async () => {
    let now = 0
    const lookup = vi.fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue({ firstName: 'Erika', lastName: 'Muster' })
    const r = createSenderNameResolver(lookup, { now: () => now, negativeTtlMs: 1_000, ttlMs: 60_000, accountActive: async () => true })
    expect((await r.resolveMany([ERIKA])).get(ERIKA)).toBeUndefined()
    now = 2_000
    expect((await r.resolveMany([ERIKA])).get(ERIKA)).toBe('Erika Muster')
    expect(lookup).toHaveBeenCalledTimes(2)
  })
})

describe('getSenderNameResolver', () => {
  it('is one resolver per tenant', () => {
    const a1 = getSenderNameResolver()
    expect(getSenderNameResolver()).toBe(a1)
    m.tenantId = 'tenant-b'
    expect(getSenderNameResolver()).not.toBe(a1)
  })

  it('looks the member up in the tenant realm by exact username', async () => {
    const names = await getSenderNameResolver().resolveMany([ERIKA])
    expect(names.get(ERIKA)).toBe('Erika Muster')
    expect(m.listUsers).toHaveBeenCalledWith({ username: 'erika_40example.org', exact: true, max: 1 })
  })
})

describe('evictSenderNameResolver', () => {
  it('drops the tenant resolver, so the next request builds a fresh admin client', () => {
    const first = getSenderNameResolver()
    expect(m.clientBuilds).toBe(1)
    evictSenderNameResolver('tenant-a')
    const second = getSenderNameResolver()
    expect(second).not.toBe(first)
    expect(m.clientBuilds).toBe(2)
  })

  it('leaves the other tenants alone', () => {
    const a = getSenderNameResolver()
    m.tenantId = 'tenant-b'
    const b = getSenderNameResolver()
    evictSenderNameResolver('tenant-a')
    expect(getSenderNameResolver()).toBe(b)
    m.tenantId = 'tenant-a'
    expect(getSenderNameResolver()).not.toBe(a)
  })

  it('forgets the cached names of the evicted resolver', async () => {
    const r = getSenderNameResolver()
    await r.resolveMany([ERIKA])
    evictSenderNameResolver('tenant-a')
    await getSenderNameResolver().resolveMany([ERIKA])
    expect(m.listUsers).toHaveBeenCalledTimes(2)
  })

  it('is a no-op for an unknown tenant', () => {
    expect(() => evictSenderNameResolver('nobody')).not.toThrow()
  })
})

describe('failures are logged, not silent', () => {
  it('warns once per failed lookup without naming the member', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    m.listUsers.mockRejectedValue(Object.assign(new Error('403 for erika_40example.org'), { name: 'KeycloakError' }))
    const names = await getSenderNameResolver().resolveMany([ERIKA])
    expect(names.get(ERIKA)).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
    const logged = JSON.stringify(warn.mock.calls[0])
    expect(logged).toContain('tenant-a')
    expect(logged).toContain('KeycloakError')
    expect(logged).not.toContain('erika')
    warn.mockRestore()
  })

  it('does not log an unknown member (that is not a failure)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await getSenderNameResolver().resolveMany([MAX])
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('returns null silently without a tenant context', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    m.tenantId = null
    expect(tryGetSenderNameResolver()).toBeNull()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('warns when the resolver cannot be built for a tenant that exists', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    m.clientError = new Error('secret unreadable')
    expect(tryGetSenderNameResolver()).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(warn.mock.calls[0])).toContain('tenant-a')
    warn.mockRestore()
  })
})

describe('time budget', () => {
  it('answers that the sender is unknown when the identity service hangs, and still fills the cache', async () => {
    let release: (v: { firstName: string; lastName: string }) => void = () => {}
    const lookup = vi.fn(() => new Promise<{ firstName: string; lastName: string }>((res) => { release = res }))
    const r = createSenderNameResolver(lookup, { budgetMs: 20, accountActive: async () => true })
    const names = await r.resolveMany([ERIKA])
    expect(names.get(ERIKA)).toBeUndefined()
    release({ firstName: 'Erika', lastName: 'Muster' })
    await new Promise((res) => setTimeout(res, 5))
    expect((await r.resolveMany([ERIKA])).get(ERIKA)).toBe('Erika Muster')
    expect(lookup).toHaveBeenCalledTimes(1)
  })
})

describe('withSenderNames', () => {
  it('sets the display name of every message and keeps the rest', async () => {
    const out = await withSenderNames([msg(ERIKA, '$1'), msg(ERIKA, '$2'), msg(MAX, '$3')])
    expect(out.map((x) => x.senderDisplayName)).toEqual(['Erika Muster', 'Erika Muster', messages['api.deletedMember']()])
    expect(out.map((x) => x.sender)).toEqual([ERIKA, ERIKA, '@deleted:invalid'])
    expect(out[0]!.body).toBe('hi')
    // once per sender
    expect(m.listUsers).toHaveBeenCalledTimes(2)
  })

  it('never throws, and shows a sender as unknown when there is no tenant', async () => {
    m.tenantId = null
    const out = await withSenderNames([msg(MAX)])
    expect(out[0]!.senderDisplayName).toBe(messages['status.unknown']())
    expect(out[0]!.sender).toBe('@unknown:invalid')
  })

  it('leaves a message without a sender alone', async () => {
    const odd = { eventId: '$e', body: 'x' }
    expect(await withSenderNames([odd])).toEqual([odd])
  })
})

describe('the service account of the app', () => {
  const BOT = '@gremion-admin-bot:matrix.example.org'

  it('reads as Gremion, keeps its id and is looked up nowhere', async () => {
    m.botId = BOT

    const out = await withSenderNames([msg(BOT), msg(ERIKA)])

    expect(out.map((x) => [x.sender, x.senderDisplayName])).toEqual([
      [BOT, 'Gremion'],
      [ERIKA, 'Erika Muster'],
    ])
    expect(m.listUsers.mock.calls).toEqual([[{ username: 'erika_40example.org', exact: true, max: 1 }]])
    expect(m.isAccountActive.mock.calls).toEqual([[ERIKA]])
  })

  it('takes no name away when the chat client cannot be built', async () => {
    m.botId = BOT
    m.chatError = new Error('no secret')

    const names = await getSenderNameResolver().resolveMany([ERIKA])

    expect(names.get(ERIKA)).toBe('Erika Muster')
  })

  it('is nobody while no id is configured for it', async () => {
    const [out] = await withSenderNames([msg(BOT)])

    expect(out!.senderDisplayName).toBe(messages['api.deletedMember']())
  })
})

describe('nameSyncResponse', () => {
  it('names the events of every room with one pass', async () => {
    const resp = {
      nextBatch: 'b',
      rooms: [
        { roomId: '!a', unreadCount: 0, events: [msg(ERIKA, '$1')] },
        { roomId: '!b', unreadCount: 2, events: [msg(ERIKA, '$2'), msg(MAX, '$3')] },
      ],
    }
    const out = await nameSyncResponse(resp)
    expect(out.rooms[0]!.events[0]!.senderDisplayName).toBe('Erika Muster')
    expect(out.rooms[1]!.events.map((e) => e.senderDisplayName)).toEqual(['Erika Muster', messages['api.deletedMember']()])
    expect(out.nextBatch).toBe('b')
    expect(out.rooms[1]!.unreadCount).toBe(2)
    expect(m.listUsers).toHaveBeenCalledTimes(2)
  })
})

/** Voter n of a list, and the name the identity data holds for them. */
const voter = (n: number) => `@voter${n}:matrix.example.org`
const lookupByNumber = async (username: string) => ({ firstName: 'Voter', lastName: username.slice('voter'.length) })
/** A read that never answers. */
const hangs = () => new Promise<never>(() => {})

describe('resolveVoters', () => {
  it('names a person the identity data knows and whose chat account is active', async () => {
    const accountActive = vi.fn(async (_userId: string) => true)
    const r = createSenderNameResolver(async () => ({ firstName: 'Erika', lastName: 'Muster' }), { accountActive })

    expect(await r.resolveVoters([ERIKA, ERIKA])).toStrictEqual(new Map([[ERIKA, 'Erika Muster']]))
    expect(accountActive.mock.calls).toEqual([[ERIKA]])
  })

  it.each<[string, 'account' | 'name', () => Promise<unknown>]>([
    ['a deactivated or unknown chat account', 'account', async () => false],
    ['a failed account read', 'account', async () => Promise.reject(new Error('down'))],
    ['an account read slower than the limit', 'account', () => hangs()],
    ['an unknown identity account', 'name', async () => null],
    ['a failed name lookup', 'name', async () => Promise.reject(new Error('down'))],
    ['a name lookup slower than the limit', 'name', () => hangs()],
    ['an address stored as the name', 'name', async () => ({ firstName: 'x@example.org', lastName: '' })],
  ])('does not name %s, while the others keep their names', async (_case, side, answer) => {
    // Eight ids, the odd one first: more than are read at once, so the others must get past it.
    const ids = Array.from({ length: 8 }, (_, i) => voter(i))
    const r = createSenderNameResolver(
      (username) => (side === 'name' && username === 'voter0' ? answer() : lookupByNumber(username)) as never,
      {
        budgetMs: 50,
        accountActive: (id) => (side === 'account' && id === ids[0] ? (answer() as Promise<boolean>) : Promise.resolve(true)),
      },
    )

    const names = await r.resolveVoters(ids)

    expect([...names.keys()].sort()).toEqual(ids.slice(1))
    expect(names.get(ids[7]!)).toBe('Voter 7')
  })

  it('names nobody without the account function', async () => {
    expect(await createSenderNameResolver(lookupByNumber).resolveVoters([voter(1)])).toStrictEqual(new Map())
  })

  it('does not ask about an id without a username, such as a member of another customer', async () => {
    const lookup = vi.fn(async () => ({ firstName: 'Erika', lastName: 'Muster' }))
    const accountActive = vi.fn(async () => true)
    const r = createSenderNameResolver(lookup, { slug: 'acme', accountActive })

    const names = await r.resolveVoters(['@other.erika:matrix.example.org'])

    expect(names.size).toBe(0)
    expect(lookup).not.toHaveBeenCalled()
    expect(accountActive).not.toHaveBeenCalled()
  })

  it('reads an account again only after 5 minutes, and then no longer names a deactivated one', async () => {
    let now = 0
    const accountActive = vi.fn(async () => true)
    const r = createSenderNameResolver(lookupByNumber, { now: () => now, accountActive })
    await r.resolveVoters([voter(1)])

    accountActive.mockResolvedValue(false)
    now = 5 * 60_000 - 1
    expect((await r.resolveVoters([voter(1)])).size).toBe(1)
    expect(accountActive).toHaveBeenCalledTimes(1)

    now = 5 * 60_000
    expect((await r.resolveVoters([voter(1)])).size).toBe(0)
    expect(accountActive).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['rejects', (): Promise<boolean> => Promise.reject(new Error('down'))],
    ['throws at once', (): Promise<boolean> => { throw new Error('down') }],
  ])('asks again 30 seconds after a read that %s, and reports it once', async (_case, failing) => {
    let now = 0
    const accountActive = vi.fn(failing)
    const onAccountError = vi.fn()
    const r = createSenderNameResolver(lookupByNumber, { now: () => now, accountActive, onAccountError })

    await r.resolveVoters([voter(1)])
    now = 29_999
    await r.resolveVoters([voter(1)])
    expect(accountActive).toHaveBeenCalledTimes(1)
    expect(onAccountError).toHaveBeenCalledTimes(1)

    accountActive.mockImplementation(async () => true)
    now = 30_000
    expect((await r.resolveVoters([voter(1)])).get(voter(1))).toBe('Voter 1')
  })

  it('shares one account read between concurrent callers', async () => {
    let release: (active: boolean) => void = () => {}
    const accountActive = vi.fn(() => new Promise<boolean>((res) => { release = res }))
    const r = createSenderNameResolver(lookupByNumber, { accountActive })

    const both = Promise.all([r.resolveVoters([voter(1)]), r.resolveVoters([voter(1)])])
    await vi.waitFor(() => expect(accountActive).toHaveBeenCalled())
    release(true)

    expect((await both).map((names) => names.size)).toEqual([1, 1])
    expect(accountActive).toHaveBeenCalledTimes(1)
  })

  it('reads names and accounts side by side, at most 5 of each at a time', async () => {
    const open = { name: 0, account: 0 }
    const most = { name: 0, account: 0, both: 0 }
    const slow = async <T>(kind: 'name' | 'account', value: T): Promise<T> => {
      most[kind] = Math.max(most[kind], ++open[kind])
      most.both = Math.max(most.both, open.name + open.account)
      await new Promise((res) => setTimeout(res, 2))
      open[kind]--
      return value
    }
    const r = createSenderNameResolver((username) => slow('name', { firstName: username, lastName: '' }), {
      accountActive: () => slow('account', true),
    })

    const names = await r.resolveVoters(Array.from({ length: 12 }, (_, i) => voter(i)))

    expect(names.size).toBe(12)
    expect(most).toEqual({ name: 5, account: 5, both: 10 })
  })

  it('shares the names and the accounts with resolveMany', async () => {
    const lookup = vi.fn(lookupByNumber)
    const accountActive = vi.fn(async () => true)
    const r = createSenderNameResolver(lookup, { accountActive })

    expect((await r.resolveMany([voter(1)])).get(voter(1))).toBe('Voter 1')
    await r.resolveVoters([voter(1)])
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(accountActive).toHaveBeenCalledTimes(1)
  })
})

describe('voterNames', () => {
  it('names the voters of the tenant, reading each account through the chat admin client', async () => {
    expect(await voterNames([ERIKA])).toStrictEqual(new Map([[ERIKA, 'Erika Muster']]))
    expect(m.isAccountActive).toHaveBeenCalledWith(ERIKA)
  })

  it('reads the chat account of a sender through the chat admin client', async () => {
    await getSenderNameResolver().resolveMany([ERIKA])

    expect(m.isAccountActive).toHaveBeenCalledWith(ERIKA)
  })

  it('names no voter when the chat admin client cannot be built, and sender names stay', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    m.adminError = new Error('secret unreadable')

    expect(await voterNames([ERIKA])).toStrictEqual(new Map())
    expect((await getSenderNameResolver().resolveMany([ERIKA])).get(ERIKA)).toBe('Erika Muster')
    warn.mockRestore()
  })

  it('logs a failed account read with the tenant and the kind of error, never the id', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    m.isAccountActive.mockRejectedValue(
      Object.assign(new Error(`GET /users/${ERIKA} failed`), { name: 'SynapseError', status: 500 }),
    )

    await voterNames([ERIKA])

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]).toEqual([
      expect.stringContaining('chat account'),
      { tenant: 'tenant-a', error: 'SynapseError (HTTP 500)' },
    ])
    expect(JSON.stringify(warn.mock.calls[0])).not.toContain('erika')
    warn.mockRestore()
  })

  it('forgets the accounts of an evicted tenant', async () => {
    await voterNames([ERIKA])
    evictSenderNameResolver('tenant-a')
    await voterNames([ERIKA])

    expect(m.isAccountActive).toHaveBeenCalledTimes(2)
  })

  it('gives an empty map without a tenant', async () => {
    m.tenantId = null

    expect(await voterNames([ERIKA])).toStrictEqual(new Map())
  })

  it('gives an empty map when the resolver fails as a whole', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = { resolveVoters: () => Promise.reject(new Error('broken')) }

    expect(await voterNames([ERIKA], broken as never)).toStrictEqual(new Map())
    warn.mockRestore()
  })
})

describe('a removed name', () => {
  const GONE_ID = '@deleted:invalid'
  const UNKNOWN_ID = '@unknown:invalid'
  const removed = () => messages['api.deletedMember']()
  const unknown = () => messages['status.unknown']()

  /** What one answer of the chat holds after naming: the sender id and the label, and the content. */
  async function answer(sender = ERIKA) {
    const [out] = await withSenderNames([msg(sender, '$1')])
    return out!
  }

  it('replaces name and sender id of an erased person while the sign-in account still exists', async () => {
    m.erased.add('u1')

    const out = await answer()

    expect(out).toStrictEqual({ eventId: '$1', sender: GONE_ID, senderDisplayName: removed(), type: 'm.text', body: 'hi', ts: 1 })
    expect(JSON.stringify(out).toLowerCase()).not.toContain('erika')
  })

  it('takes effect at once, although the name was already cached', async () => {
    expect((await answer()).senderDisplayName).toBe('Erika Muster')

    m.erased.add('u1')

    expect((await answer()).senderDisplayName).toBe(removed())
  })

  it('makes no name from the id once the sign-in account is gone', async () => {
    const out = await answer(MAX)

    expect(out.senderDisplayName).toBe(removed())
    expect(out.sender).toBe(GONE_ID)
  })

  it('removes the name of a switched-off chat account, also when the sign-in service does not answer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    m.listUsers.mockRejectedValue(new Error('down'))
    m.isAccountActive.mockResolvedValue(false)

    expect((await answer()).senderDisplayName).toBe(removed())
  })

  it('makes no name from the id while the chat account cannot be read either', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    m.listUsers.mockRejectedValue(new Error('down'))
    m.isAccountActive.mockRejectedValue(new Error('down'))

    const out = await answer()

    expect(out.senderDisplayName).toBe(unknown())
    expect(out.sender).toBe(UNKNOWN_ID)
    expect(JSON.stringify(out).toLowerCase()).not.toContain('erika')
  })

  it('makes no name from the id of a member without a stored name while the chat account cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    m.listUsers.mockResolvedValue([{ id: 'u1' }])
    m.isAccountActive.mockRejectedValue(new Error('down'))

    const out = await answer()

    expect(out).toMatchObject({ sender: UNKNOWN_ID, senderDisplayName: unknown() })
    expect(JSON.stringify(out).toLowerCase()).not.toContain('erika')

    // The same member, once the account reads as on, is one whose name is made from the id.
    __resetSenderNamesForTests()
    m.isAccountActive.mockResolvedValue(true)
    expect((await answer()).sender).toBe(ERIKA)
  })

  it('gives every unknown sender the same neutral id, which is not the one of an erased person', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    m.listUsers.mockRejectedValue(new Error('down'))

    const out = await withSenderNames([msg(ERIKA, '$1'), msg(MAX, '$2')])

    expect(out.map((x) => x.sender)).toEqual([UNKNOWN_ID, UNKNOWN_ID])
    expect(UNKNOWN_ID).not.toBe(GONE_ID)
    expect(out.map((x) => x.eventId)).toEqual(['$1', '$2'])
    expect(JSON.stringify(out).toLowerCase()).not.toMatch(/erika|mustermann/)
  })

  it('sends no chat id when the naming fails as a whole', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = { resolveMany: () => Promise.reject(new Error('broken')), resolveVoters: async () => new Map(), clear: () => {} }

    const [out] = await withSenderNames([msg(ERIKA, '$1')], broken)

    expect(out).toStrictEqual({ eventId: '$1', sender: UNKNOWN_ID, senderDisplayName: unknown(), type: 'm.text', body: 'hi', ts: 1 })
  })

  it('shows no name at all when the erasure reports cannot be read, and logs no id', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    m.erasedError = Object.assign(new Error('u1 of erika'), { name: 'PostgresError' })

    expect(await answer()).toMatchObject({ sender: UNKNOWN_ID, senderDisplayName: unknown() })
    expect((await voterNames([ERIKA])).size).toBe(0)
    expect(warn.mock.calls[0]).toEqual([expect.stringContaining('erasure reports'), { tenant: 'tenant-a', error: 'PostgresError' }])
    warn.mockRestore()
  })

  it('does not name a person whose lookup ends while the erasure reports are being read', async () => {
    // The late lookup finds an erased person, whom the reports were not asked about.
    let endLookup: () => void = () => {}
    const late = new Promise<{ id: string; firstName: string; lastName: string }>((res) => {
      endLookup = () => res({ id: 'k0', firstName: 'Voter', lastName: '0' })
    })
    const r = createSenderNameResolver(
      (username) => (username === 'voter0' ? late : Promise.resolve({ id: 'k1', firstName: 'Voter', lastName: '1' })),
      {
        budgetMs: 20,
        accountActive: async () => true,
        erasedIds: async (ids) => {
          endLookup()
          await new Promise((res) => setTimeout(res, 5))
          return new Set(ids.filter((id) => id === 'k0'))
        },
      },
    )

    const names = await r.resolveMany([voter(0), voter(1)])

    expect(names.get(voter(0))).toBeUndefined()
    expect(names.get(voter(1))).toBe('Voter 1')
  })

  it('does not name a voter whose lookup ends while the erasure reports are being read', async () => {
    let endLookup: () => void = () => {}
    const late = new Promise<{ id: string; firstName: string; lastName: string }>((res) => {
      endLookup = () => res({ id: 'k0', firstName: 'Voter', lastName: '0' })
    })
    const r = createSenderNameResolver(
      (username) => (username === 'voter0' ? late : Promise.resolve({ id: 'k1', firstName: 'Voter', lastName: '1' })),
      {
        budgetMs: 20,
        accountActive: async () => true,
        erasedIds: async (ids) => {
          endLookup()
          await new Promise((res) => setTimeout(res, 5))
          return new Set(ids.filter((id) => id === 'k0'))
        },
      },
    )

    expect(await r.resolveVoters([voter(0), voter(1)])).toStrictEqual(new Map([[voter(1), 'Voter 1']]))
  })

  it('does not name an erased voter, although name and account were cached', async () => {
    expect((await voterNames([ERIKA])).size).toBe(1)

    m.erased.add('u1')

    expect((await voterNames([ERIKA])).size).toBe(0)
  })
})
