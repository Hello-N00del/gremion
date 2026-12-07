// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { openKeyStore, sealKeyStore } from './keystore'
import { USER_A, filled, hex, seededRng } from './test/support/helpers'

const seed = filled(32, 0x0e)
const plaintext = new TextEncoder().encode('{"pins":{"alice@example.org":"00"},"revision":3}')

describe('key store blob', () => {
  it('round trips and opens only for its user, revision and seed', async () => {
    const blob = await sealKeyStore({ seed, userId: USER_A, revision: 3, plaintext })
    expect(await openKeyStore({ seed, userId: USER_A, revision: 3, blob })).toEqual(plaintext)
    await expect(openKeyStore({ seed, userId: 'bob@example.org', revision: 3, blob })).rejects.toThrow(Error)
    await expect(openKeyStore({ seed, userId: USER_A, revision: 2, blob })).rejects.toThrow(Error)
    await expect(openKeyStore({ seed: filled(32, 0x0f), userId: USER_A, revision: 3, blob })).rejects.toThrow(Error)
  })

  it('has the header of its algorithm id and no padding', async () => {
    const blob = await sealKeyStore({ seed, userId: USER_A, revision: 3, plaintext })
    expect(blob[0]).toBe(21)
    expect(new TextDecoder().decode(blob.slice(1, 22))).toBe('aes256gcm-keystore/v1')
    expect(blob.length).toBe(22 + 12 + plaintext.length + 16)
  })

  it('a flipped byte fails; a seed that is not 32 bytes is refused; seeded Rng is deterministic', async () => {
    const blob = await sealKeyStore({ seed, userId: USER_A, revision: 3, plaintext })
    const bad = blob.slice()
    bad[30] = bad[30]! ^ 1
    await expect(openKeyStore({ seed, userId: USER_A, revision: 3, blob: bad })).rejects.toThrow(Error)
    await expect(sealKeyStore({ seed: new Uint8Array(16), userId: USER_A, revision: 1, plaintext })).rejects.toThrow(Error)
    const a = await sealKeyStore({ seed, userId: USER_A, revision: 3, plaintext }, seededRng('k'))
    const b = await sealKeyStore({ seed, userId: USER_A, revision: 3, plaintext }, seededRng('k'))
    expect(hex(a)).toBe(hex(b))
  })
})
