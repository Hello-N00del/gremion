// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { PRF_SALT, openSeed, sealSeed, unlockKeyFromPrf } from './unlock'
import { USER_A, filled, hex, seededRng } from './test/support/helpers'

const seed = filled(32, 0x0e)
const credentialId = filled(16, 0x99)

describe('unlock key and sealed seed', () => {
  it('the PRF eval salt is the UTF-8 text of the plan', () => {
    expect(new TextDecoder().decode(PRF_SALT)).toBe('gremion-vault/prf-salt/v1')
  })

  it('the unlock key is deterministic, 32 bytes, and follows the PRF output', async () => {
    const a = await unlockKeyFromPrf(filled(32, 1))
    expect(a.length).toBe(32)
    expect(hex(await unlockKeyFromPrf(filled(32, 1)))).toBe(hex(a))
    expect(hex(await unlockKeyFromPrf(filled(32, 2)))).not.toBe(hex(a))
    await expect(unlockKeyFromPrf(new Uint8Array(4))).rejects.toThrow(Error)
  })

  it('takes exactly the 32 bytes a WebAuthn PRF evaluation returns, nothing shorter or longer', async () => {
    for (const n of [0, 16, 31, 33, 64]) {
      await expect(unlockKeyFromPrf(new Uint8Array(n).fill(1)), `${n} bytes`).rejects.toThrow(Error)
    }
  })

  it('the sealed seed opens only for its user and credential, and is 1 + 17 + 12 + 48 bytes', async () => {
    const unlockKey = await unlockKeyFromPrf(filled(32, 1))
    const blob = await sealSeed({ unlockKey, seed, userId: USER_A, credentialId })
    expect(blob.length).toBe(1 + 17 + 12 + 32 + 16)
    expect(await openSeed({ unlockKey, blob, userId: USER_A, credentialId })).toEqual(seed)
    await expect(openSeed({ unlockKey, blob, userId: 'bob@example.org', credentialId })).rejects.toThrow(Error)
    await expect(openSeed({ unlockKey, blob, userId: USER_A, credentialId: filled(16, 0x98) })).rejects.toThrow(Error)
    await expect(openSeed({ unlockKey: await unlockKeyFromPrf(filled(32, 2)), blob, userId: USER_A, credentialId })).rejects.toThrow(Error)
    const bad = blob.slice()
    bad[bad.length - 1] = bad[bad.length - 1]! ^ 1
    await expect(openSeed({ unlockKey, blob: bad, userId: USER_A, credentialId })).rejects.toThrow(Error)
  })

  it('refuses a seed that is not 32 bytes, and is deterministic for a seeded Rng', async () => {
    const unlockKey = await unlockKeyFromPrf(filled(32, 1))
    await expect(sealSeed({ unlockKey, seed: new Uint8Array(31), userId: USER_A, credentialId })).rejects.toThrow(Error)
    const a = await sealSeed({ unlockKey, seed, userId: USER_A, credentialId }, seededRng('u'))
    const b = await sealSeed({ unlockKey, seed, userId: USER_A, credentialId }, seededRng('u'))
    expect(hex(a)).toBe(hex(b))
  })
})
