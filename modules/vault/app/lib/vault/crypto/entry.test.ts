// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { ENTRY } from './constants'
import { decryptEntryPart, encryptEntryPart, padEntry, unpadEntry } from './entry'
import { ENTRY_A, ENTRY_B, UNIT_A, UNIT_B, filled, hex, seededRng } from './test/support/helpers'

const unitKey = filled(32, 0x33)
const base = { unitKey, unitId: UNIT_A, entryId: ENTRY_A, part: 'secret' as const, version: 2 }
const headerLength = 1 + ENTRY.length // u8 algLen || alg

describe('entry parts', () => {
  it('round trips both parts', async () => {
    for (const part of ['overview', 'secret'] as const) {
      const plaintext = new TextEncoder().encode(`{"title":"Paßwort ${part}"}`)
      const blob = await encryptEntryPart({ ...base, part, plaintext })
      expect(await decryptEntryPart({ ...base, part, blob })).toEqual(plaintext)
    }
  })

  it('plaintexts of 0, 255 and 256 bytes pad to 256, 256 and 512', async () => {
    const sealedLength = async (n: number): Promise<number> => (await encryptEntryPart({ ...base, plaintext: new Uint8Array(n).fill(7) })).length - headerLength - 12 - 16
    expect(await sealedLength(0)).toBe(256)
    expect(await sealedLength(255)).toBe(256)
    expect(await sealedLength(256)).toBe(512)
    expect(padEntry(new Uint8Array(0)).length).toBe(256)
    expect(padEntry(new Uint8Array(255)).length).toBe(256)
    expect(padEntry(new Uint8Array(256)).length).toBe(512)
    expect(padEntry(new Uint8Array(0))[0]).toBe(0x80)
  })

  it('round trips plaintexts that end in zeros or in 0x80, and every length around a block', async () => {
    for (const n of [0, 1, 127, 128, 254, 255, 256, 257, 511, 512, 1000]) {
      for (const fill of [0, 0x80, 0xff]) {
        const plaintext = new Uint8Array(n).fill(fill)
        expect(unpadEntry(padEntry(plaintext))).toEqual(plaintext)
        const blob = await encryptEntryPart({ ...base, plaintext })
        expect(await decryptEntryPart({ ...base, blob })).toEqual(plaintext)
      }
    }
  })

  it('swapping part, entry id, unit id, version or key fails', async () => {
    const blob = await encryptEntryPart({ ...base, plaintext: new Uint8Array([1, 2, 3]) })
    await expect(decryptEntryPart({ ...base, part: 'overview', blob })).rejects.toThrow(Error)
    await expect(decryptEntryPart({ ...base, entryId: ENTRY_B, blob })).rejects.toThrow(Error)
    await expect(decryptEntryPart({ ...base, unitId: UNIT_B, blob })).rejects.toThrow(Error)
    await expect(decryptEntryPart({ ...base, version: 3, blob })).rejects.toThrow(Error)
    await expect(decryptEntryPart({ ...base, unitKey: filled(32, 0x34), blob })).rejects.toThrow(Error)
  })

  it('a flipped byte fails, a truncated blob fails', async () => {
    const blob = await encryptEntryPart({ ...base, plaintext: new Uint8Array([1, 2, 3]) })
    for (const at of [headerLength + 2, headerLength + 20, blob.length - 1]) {
      const bad = blob.slice()
      bad[at] = bad[at]! ^ 1
      await expect(decryptEntryPart({ ...base, blob: bad }), `byte ${at}`).rejects.toThrow(Error)
    }
    await expect(decryptEntryPart({ ...base, blob: blob.slice(0, blob.length - 1) })).rejects.toThrow(Error)
  })

  it('refuses a part name outside overview and secret', async () => {
    await expect(encryptEntryPart({ ...base, part: 'notes' as 'secret', plaintext: new Uint8Array(1) })).rejects.toThrow(Error)
  })

  it('is deterministic for a seeded Rng', async () => {
    const a = await encryptEntryPart({ ...base, plaintext: new Uint8Array([9]) }, seededRng('entry'))
    const b = await encryptEntryPart({ ...base, plaintext: new Uint8Array([9]) }, seededRng('entry'))
    expect(hex(a)).toBe(hex(b))
  })
})
