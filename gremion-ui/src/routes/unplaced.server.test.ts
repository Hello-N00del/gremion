// Whom the dashboard names to a person who is not in any committee: nobody before the cutover (nothing is read), the holders
// of the council admin grant after it, by the names the directory holds; `unread` when they cannot be read, logged by class only.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  source: 'kernel' as 'app' | 'kernel' | 'unreadable',
  subjects: [] as string[],
  readFails: false,
  reads: 0,
  inRead: false,
  calledInRead: false,
  users: new Map<string, { firstName?: string; lastName?: string; enabled: boolean } | 'down'>(),
}))
vi.mock('$lib/server/rollout', () => ({
  getRollout: async () => {
    if (h.source === 'unreadable') throw new Error('no flag')
    return h.source
  },
}))
vi.mock('$lib/server/roster/ids', () => ({
  rosterRead: async () => {
    h.reads++
    h.inRead = true
    await Promise.resolve()
    h.inRead = false
    if (h.readFails) throw new Error('db down')
    return h.subjects
  },
}))
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClientForCurrentTenant: () => ({
    getUser: async (id: string) => {
      if (h.inRead) h.calledInRead = true
      const u = h.users.get(id)
      if (u === 'down') throw new Error('directory down')
      if (!u) throw new Error('User not found')
      return { id, username: id, email: `${id}@example.org`, emailVerified: true, ...u }
    },
  }),
}))

import { councilAdminNames } from './unplaced.server'

beforeEach(() => {
  h.source = 'kernel'
  h.subjects = []
  h.readFails = false
  h.reads = 0
  h.calledInRead = false
  h.users = new Map()
})

/** What the call logged; the lines are not printed. */
function logged() {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  return { lines: () => spy.mock.calls.map((c) => c.join(' ')), restore: () => spy.mockRestore() }
}

describe('councilAdminNames', () => {
  it('reads nothing before the cutover', async () => {
    h.source = 'app'
    expect(await councilAdminNames()).toBeNull()
    expect(h.reads).toBe(0)
  })

  it('answers names only, sorted, without switched-off or unknown accounts', async () => {
    h.subjects = ['b', 'a', 'off', 'gone']
    h.users.set('b', { firstName: 'Grace', lastName: 'Hopper', enabled: true })
    h.users.set('a', { firstName: 'Ada', lastName: 'Lovelace', enabled: true })
    h.users.set('off', { firstName: 'Alan', lastName: 'Turing', enabled: false })
    expect(await councilAdminNames()).toEqual(['Ada Lovelace', 'Grace Hopper'])
    expect(h.calledInRead).toBe(false)
  })

  it('leaves out a part of a name that is an address, and an account with no other name', async () => {
    h.subjects = ['a', 'b', 'c']
    h.users.set('a', { firstName: 'ada@example.org', lastName: 'Lovelace', enabled: true })
    h.users.set('b', { firstName: 'grace@example.org', enabled: true })
    h.users.set('c', { enabled: true })
    expect(await councilAdminNames()).toEqual(['Lovelace'])
  })

  it('is an empty list when there is no council admin', async () => {
    expect(await councilAdminNames()).toEqual([])
  })

  it('keeps the names it got when one lookup fails, and logs the failure by its class', async () => {
    const log = logged()
    h.subjects = ['a', 'x', 'gone']
    h.users.set('a', { firstName: 'Ada', lastName: 'Lovelace', enabled: true })
    h.users.set('x', 'down')
    expect(await councilAdminNames()).toEqual(['Ada Lovelace'])
    // one line: an account that is unknown is no failed lookup, and nothing of the message or the account is in it
    expect(log.lines()).toEqual(['[dashboard] a council admin name could not be read from the directory (code contacts_lookup_failed, Error)'])
    log.restore()
  })

  it.each([
    ['the roster', () => (h.readFails = true), '[dashboard] the council admins could not be read (code contacts_unreadable, Error)'],
    [
      'the directory',
      () => {
        h.subjects = ['x']
        h.users.set('x', 'down')
      },
      '[dashboard] a council admin name could not be read from the directory (code contacts_lookup_failed, Error)',
    ],
  ])('answers unread when %s cannot be read', async (_what, break_, line) => {
    const log = logged()
    break_()
    expect(await councilAdminNames()).toBe('unread')
    expect(log.lines()).toEqual([line])
    log.restore()
  })

  it('answers null when the flag cannot be read: whether the line belongs on the card is not known', async () => {
    const log = logged()
    h.source = 'unreadable'
    expect(await councilAdminNames()).toBeNull()
    expect(log.lines()).toEqual(['[dashboard] the council admins could not be read (code contacts_unreadable, Error)'])
    log.restore()
  })
})
