// The user name of a new account: random, says nothing about the person, and valid wherever the name is used.
import * as crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

vi.mock('node:crypto', async (original) => {
  const real = await original<typeof crypto>()
  return { ...real, randomInt: vi.fn(real.randomInt) }
})

import { createWithNeutralUsername, neutralUsername, USERNAME_TRIES } from './neutral-username'

// Two groups of four: lower-case consonants and digits, a consonant first. No vowel (spells no word), no l, no 0 or 1.
const SHAPE = /^[bcdfghjkmnpqrstvwxz][bcdfghjkmnpqrstvwxz2-9]{3}-[bcdfghjkmnpqrstvwxz2-9]{4}$/

describe('neutralUsername', () => {
  it('is two groups of four letters and digits that start with a letter', () => {
    for (let i = 0; i < 500; i++) expect(neutralUsername()).toMatch(SHAPE)
  })

  it('takes every character from the random source', () => {
    const lowest = neutralUsername(() => 0)
    const highest = neutralUsername((n) => n - 1)
    expect(lowest).toBe('bbbb-bbbb')
    expect(highest).toBe('z999-9999')
  })

  it('draws all eight characters from the cryptographic random source', () => {
    const draw = vi.mocked(crypto.randomInt)
    draw.mockClear()
    neutralUsername()
    expect(draw).toHaveBeenCalledTimes(8)
  })

  it('does not repeat itself', () => {
    const names = new Set(Array.from({ length: 2000 }, () => neutralUsername()))
    expect(names.size).toBe(2000)
  })
})

describe('createWithNeutralUsername', () => {
  const taken = new Error('name taken')
  const clash = (err: unknown) => err === taken

  it('returns what the first create returns', async () => {
    const create = vi.fn(async (username: string) => `made ${username}`)
    await expect(createWithNeutralUsername(create, clash)).resolves.toMatch(/^made .{4}-.{4}$/)
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('tries again with another name while the name was the reason', async () => {
    const tried: string[] = []
    const made = await createWithNeutralUsername(async (username) => {
      tried.push(username)
      if (tried.length < 3) throw taken
      return username
    }, clash)
    expect(tried).toHaveLength(3)
    expect(new Set(tried).size).toBe(3)
    expect(made).toBe(tried[2])
  })

  it('gives up with the last error after the bounded number of tries', async () => {
    const create = vi.fn(async () => {
      throw taken
    })
    await expect(createWithNeutralUsername(create, clash)).rejects.toBe(taken)
    expect(create).toHaveBeenCalledTimes(USERNAME_TRIES)
  })

  it('any other failure ends the first try', async () => {
    const other = new Error('refused')
    const create = vi.fn(async () => {
      throw other
    })
    await expect(createWithNeutralUsername(create, clash)).rejects.toBe(other)
    expect(create).toHaveBeenCalledTimes(1)
  })
})

// A random name is only usable, and only safe, with these settings in every realm that is made: people sign in with
// their address, one address has one account (the name no longer depends on it), and the name stays as it is.
describe('the realm templates behind a neutral user name', () => {
  const dir = dirname(fileURLToPath(import.meta.url))
  it.each(['realm-export.base.json', 'realm-export.ops.json'])('%s', (file) => {
    const realm = JSON.parse(readFileSync(join(dir, '../../../../../../docker/keycloak', file), 'utf8')) as Record<string, unknown>
    expect(realm.loginWithEmailAllowed).toBe(true)
    expect(realm.duplicateEmailsAllowed).toBe(false)
    expect(realm.editUsernameAllowed).toBe(false)
    expect(realm.registrationEmailAsUsername ?? false).toBe(false)
  })
})
