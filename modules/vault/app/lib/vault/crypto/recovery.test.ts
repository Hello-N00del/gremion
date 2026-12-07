// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { unitCode, unitKeyCommitment } from './commitment'
import { deriveKeyPair } from './keys'
import { entropyToWords, newEntropy, parseRecoveryPayload, recoveryPayload, recoveryPkTag, recoverySeed, verifyRecoveryPkTag, wordsToEntropy } from './recovery'
import { UNIT_A, filled, hex, seededRng } from './test/support/helpers'

describe('24 words and the recovery key pair', () => {
  it('24 words reproduce the recovery public key', async () => {
    const entropy = newEntropy(seededRng('recovery'))
    const words = entropyToWords(entropy)
    expect(words.length).toBe(24)
    const back = wordsToEntropy(words)
    expect(hex(back)).toBe(hex(entropy))
    const original = await deriveKeyPair(await recoverySeed(entropy))
    const again = await deriveKeyPair(await recoverySeed(back))
    expect(hex(again.publicKey)).toBe(hex(original.publicKey))
    expect(hex(again.ecSecret)).toBe(hex(original.ecSecret))
    expect(hex(again.mlSecret)).toBe(hex(original.mlSecret))
  })

  it('entropy of 32 zero bytes gives abandon 23 times then art', () => {
    expect(entropyToWords(new Uint8Array(32))).toEqual([...Array(23).fill('abandon'), 'art'])
  })

  it('known BIP-39 24-word vectors', () => {
    // all 0xff entropy: zoo x 23, then vote (BIP-39 reference vectors)
    expect(entropyToWords(new Uint8Array(32).fill(0xff))).toEqual([...Array(23).fill('zoo'), 'vote'])
    const w = (s: string): string[] => s.split(' ')
    expect(entropyToWords(new Uint8Array(32).fill(0x7f))).toEqual(w('legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title'))
    expect(entropyToWords(new Uint8Array(32).fill(0x80))).toEqual(w('letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless'))
  })

  it('a changed word, an unknown word, a wrong count or a bad checksum throws', () => {
    const words = entropyToWords(newEntropy(seededRng('recovery-2')))
    const swapped = words.slice()
    swapped[3] = swapped[3] === 'zoo' ? 'abandon' : 'zoo'
    expect(() => wordsToEntropy(swapped)).toThrow(Error) // checksum (or, for the last word, the checksum bits)
    expect(() => wordsToEntropy([...words.slice(0, 23), 'notaword'])).toThrow(Error)
    expect(() => wordsToEntropy(words.slice(0, 23))).toThrow(Error)
    expect(() => wordsToEntropy([...words, 'abandon'])).toThrow(Error)
    const lastChanged = words.slice()
    lastChanged[23] = words[23] === 'abandon' ? 'ability' : 'abandon'
    expect(() => wordsToEntropy(lastChanged)).toThrow(Error)
    expect(() => wordsToEntropy(words.map((w) => w.toUpperCase()))).toThrow(Error)
  })

  it('refuses entropy that is not 32 bytes', async () => {
    expect(() => entropyToWords(new Uint8Array(16))).toThrow(Error)
    return expect(recoverySeed(new Uint8Array(16))).rejects.toThrow(Error)
  })

  it('newEntropy draws 32 bytes from the Rng', () => {
    const sizes: number[] = []
    const rng = seededRng('n')
    const e = newEntropy((n) => (sizes.push(n), rng(n)))
    expect(sizes).toEqual([32])
    expect(e.length).toBe(32)
    expect(newEntropy().length).toBe(32)
  })
})

describe('recovery payload', () => {
  const code = Array.from({ length: 12 }, (_, i) => (i % 2 ? 'ability' : 'abandon'))
  const entropy = filled(32, 0xab)

  it('round trips', () => {
    const s = recoveryPayload({ entropy, version: 7, code })
    expect(s).toBe(`gremion-vault-recovery:1:${'ab'.repeat(32)}:7:${code.join('-')}`)
    const parsed = parseRecoveryPayload(s)
    expect(hex(parsed.entropy)).toBe(hex(entropy))
    expect(parsed.version).toBe(7)
    expect(parsed.code).toEqual(code)
  })

  it('refuses any other shape', () => {
    const good = recoveryPayload({ entropy, version: 7, code })
    const bad = [
      '',
      good.replace('recovery:1:', 'recovery:2:'),
      good.replace('gremion-vault-recovery', 'gremion-vault-recover'),
      good + ':x',
      good + '\n',
      ' ' + good,
      good.replace('ab'.repeat(32), 'ab'.repeat(31)),
      good.replace('ab'.repeat(32), 'AB'.repeat(32)),
      good.replace(':7:', ':0:'),
      good.replace(':7:', ':07:'),
      good.replace(':7:', ':-1:'),
      good.replace(':7:', ':4294967296:'),
      good.replace(':7:', '::'),
      good.replace(code.join('-'), code.slice(1).join('-')),
      good.replace(code.join('-'), code.join(' ')),
      good.replace('abandon-', 'notaword-'),
    ]
    for (const s of bad) expect(() => parseRecoveryPayload(s), JSON.stringify(s)).toThrow(Error)
    expect(() => recoveryPayload({ entropy: new Uint8Array(31), version: 1, code })).toThrow(Error)
    expect(() => recoveryPayload({ entropy, version: 0, code })).toThrow(Error)
    expect(() => recoveryPayload({ entropy, version: 1, code: code.slice(1) })).toThrow(Error)
    expect(() => recoveryPayload({ entropy, version: 1, code: [...code.slice(1), 'notaword'] })).toThrow(Error)
  })

  it('carries a real unit code of the council key', async () => {
    const council = filled(32, 0x61)
    const real = unitCode(await unitKeyCommitment(council, UNIT_A, 2))
    const parsed = parseRecoveryPayload(recoveryPayload({ entropy, version: 2, code: real }))
    expect(parsed.code).toEqual(real)
  })
})

describe('recovery public-key tag', () => {
  it('verifies, and fails for another public key or another council key', async () => {
    const council = filled(32, 0x61)
    const pk = (await deriveKeyPair(filled(32, 1))).publicKey
    const other = (await deriveKeyPair(filled(32, 2))).publicKey
    const tag = await recoveryPkTag(council, pk)
    expect(tag.length).toBe(32)
    expect(await verifyRecoveryPkTag(council, pk, tag)).toBe(true)
    expect(await verifyRecoveryPkTag(council, other, tag)).toBe(false)
    expect(await verifyRecoveryPkTag(filled(32, 0x62), pk, tag)).toBe(false)
    expect(await verifyRecoveryPkTag(council, pk, tag.slice(1))).toBe(false)
    await expect(recoveryPkTag(council, pk.slice(1))).rejects.toThrow(Error)
  })
})
