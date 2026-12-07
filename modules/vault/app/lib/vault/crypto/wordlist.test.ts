// @vitest-environment node
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { WORDLIST } from './wordlist'

// Source: bitcoin/bips, bip-0039/english.txt, fetched 2026-12-07 (master). SHA-256 of the list as one word per
// line with a final newline (hashed in memory, so the checkout's line endings cannot change it).
const LIST_SHA256 = '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda'

describe('BIP-39 English word list', () => {
  it('has 2048 words, first abandon, last zoo', () => {
    expect(WORDLIST.length).toBe(2048)
    expect(WORDLIST[0]).toBe('abandon')
    expect(WORDLIST[2047]).toBe('zoo')
  })

  it('matches the recorded SHA-256 (count, spelling and order)', () => {
    expect(createHash('sha256').update(WORDLIST.join('\n') + '\n').digest('hex')).toBe(LIST_SHA256)
  })

  it('is sorted, unique, lower-case ASCII, and unambiguous on the first four letters', () => {
    expect([...WORDLIST].sort()).toEqual([...WORDLIST])
    expect(new Set(WORDLIST).size).toBe(2048)
    for (const w of WORDLIST) expect(w).toMatch(/^[a-z]{3,8}$/)
    expect(new Set(WORDLIST.map((w) => w.slice(0, 4))).size).toBe(2048)
  })

  it('is frozen', () => {
    expect(Object.isFrozen(WORDLIST)).toBe(true)
  })
})
