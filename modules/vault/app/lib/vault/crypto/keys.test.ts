// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { sha256 } from './bytes'
import { BP256_ORDER, bp256PublicPoint, scalarFromUniform48 } from './ecdh-bp256'
import { bitsToWords, fingerprintWords, keyIdOf } from './fingerprint'
import { deriveKeyPair } from './keys'
import { SEED_00_1F, filled, hex } from './test/support/helpers'

// Frozen vector: the SHA-256 of the 1249-byte public key for the seed 00 01 .. 1f. A change here is a format break.
const FROZEN_PK_SHA256 = 'efe096946c4c636693f3f2d6b70a3a2af450476e7d2141ad2142bf6c32b91500'

describe('key pair from a seed', () => {
  it('same seed gives the same key pair', async () => {
    const a = await deriveKeyPair(SEED_00_1F)
    const b = await deriveKeyPair(SEED_00_1F)
    expect(hex(a.publicKey)).toBe(hex(b.publicKey))
    expect(hex(a.ecSecret)).toBe(hex(b.ecSecret))
    expect(hex(a.mlSecret)).toBe(hex(b.mlSecret))
    expect(a.publicKey.length).toBe(1249)
    expect(a.ecSecret.length).toBe(32)
    expect(a.mlSecret.length).toBe(2400)
    expect(hex(await sha256(a.publicKey))).toBe(FROZEN_PK_SHA256)
  })

  it('another seed gives another key pair', async () => {
    const a = await deriveKeyPair(SEED_00_1F)
    const b = await deriveKeyPair(filled(32, 9))
    expect(hex(a.publicKey)).not.toBe(hex(b.publicKey))
    expect(hex(a.ecSecret)).not.toBe(hex(b.ecSecret))
  })

  it('the public key is the EC point of the EC secret followed by the ML-KEM encapsulation key', async () => {
    const a = await deriveKeyPair(SEED_00_1F)
    expect(hex(a.publicKey.slice(0, 65))).toBe(hex(bp256PublicPoint(a.ecSecret)))
    expect(a.publicKey[0]).toBe(0x04)
    expect(a.publicKey.length - 65).toBe(1184)
  })

  it('refuses a seed that is not 32 bytes', async () => {
    await expect(deriveKeyPair(new Uint8Array(31))).rejects.toThrow(Error)
    await expect(deriveKeyPair(new Uint8Array(33))).rejects.toThrow(Error)
  })

  it('the scalar map never gives zero or n, also for the extreme inputs', () => {
    const n = BP256_ORDER
    const toBig = (b: Uint8Array): bigint => BigInt('0x' + hex(b))
    expect(toBig(scalarFromUniform48(new Uint8Array(48)))).toBe(1n)
    const top = toBig(scalarFromUniform48(new Uint8Array(48).fill(0xff)))
    expect(top >= 1n && top < n).toBe(true)
    // an input that is an exact multiple of n - 1 maps to 1, never to 0
    const multiple = (n - 1n) * 5n
    const bytes = Uint8Array.from(Buffer.from(multiple.toString(16).padStart(96, '0'), 'hex'))
    expect(toBig(scalarFromUniform48(bytes))).toBe(1n)
  })
})

describe('key id and fingerprint', () => {
  it('the key id is 32 bytes and follows the public key', async () => {
    const a = await deriveKeyPair(SEED_00_1F)
    const b = await deriveKeyPair(filled(32, 9))
    expect((await keyIdOf(a.publicKey)).length).toBe(32)
    expect(hex(await keyIdOf(a.publicKey))).toBe(hex(await keyIdOf(a.publicKey)))
    expect(hex(await keyIdOf(a.publicKey))).not.toBe(hex(await keyIdOf(b.publicKey)))
    await expect(keyIdOf(a.publicKey.slice(1))).rejects.toThrow(Error)
  })

  it('the fingerprint is 12 words of the first 132 bits of its own hash, not the key id hash', async () => {
    const a = await deriveKeyPair(SEED_00_1F)
    const words = await fingerprintWords(a.publicKey)
    expect(words.length).toBe(12)
    expect(words).not.toEqual(bitsToWords(await keyIdOf(a.publicKey), 132))
    expect(await fingerprintWords(a.publicKey)).toEqual(words)
  })

  it('bitsToWords takes 11 bits per word and refuses other sizes', () => {
    expect(bitsToWords(new Uint8Array(17), 132)).toEqual(Array(12).fill('abandon'))
    expect(bitsToWords(Uint8Array.of(0xff, 0xe0), 11)).toEqual(['zoo'])
    expect(() => bitsToWords(new Uint8Array(32), 100)).toThrow(Error)
    expect(() => bitsToWords(new Uint8Array(10), 132)).toThrow(Error)
  })
})
