// @vitest-environment node
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import { describe, expect, it } from 'vitest'

import { hex, readVector, unhex } from './test/support/helpers'

type Group<T> = { type: string; parameterSet: string; tests: T[] }
type File<T> = { schema: string; numberOfTests: number; testGroups: Group<T>[] }
type Result = 'valid' | 'invalid' | 'acceptable'
type DecapsCase = { tcId: string; flags: string[]; seed: string; ek: string; c: string; K: string; result: Result }
type EncapsCase = { tcId: string; flags: string[]; m: string; ek: string; c: string; K: string; result: Result }
type KeygenCase = { tcId: string; seed: string; ek: string; dk: string; result: Result }

const decaps = readVector<File<DecapsCase>>('wycheproof/mlkem_768_test.json')
const encaps = readVector<File<EncapsCase>>('wycheproof/mlkem_768_encaps_test.json')
const keygen = readVector<File<KeygenCase>>('wycheproof/mlkem_768_keygen_seed_test.json')

const all = <T>(f: File<T>): T[] => {
  for (const g of f.testGroups) expect(g.parameterSet).toBe('ML-KEM-768')
  return f.testGroups.flatMap((g) => g.tests)
}

/** Cases the harness cannot judge, with the reason. Each file must end with this list empty or named here. */
const KNOWN_SKIPS: Record<string, string> = {}

describe('ML-KEM-768 vectors (Wycheproof testvectors_v1, noble 0.7.1)', () => {
  it('the files have the schemas this test reads', () => {
    expect(decaps.schema).toBe('mlkem_test_schema.json')
    expect(encaps.schema).toBe('mlkem_encaps_test_schema.json')
    expect(keygen.schema).toBe('mlkem_keygen_seed_test_schema.json')
    expect(decaps.testGroups.length).toBe(3)
    expect(encaps.testGroups.length).toBe(2)
    expect(keygen.testGroups.length).toBe(1)
  })

  it('keygen from a seed gives the stored encapsulation and decapsulation keys', () => {
    const tests = all(keygen)
    let asserted = 0
    for (const t of tests) {
      const { publicKey, secretKey } = ml_kem768.keygen(unhex(t.seed))
      expect(hex(publicKey), `tc ${t.tcId} ek`).toBe(t.ek)
      expect(hex(secretKey), `tc ${t.tcId} dk`).toBe(t.dk)
      asserted++
    }
    expect(asserted).toBe(keygen.numberOfTests)
    expect(asserted).toBe(100)
  })

  it('decapsulation: valid cases give the stored shared secret, invalid cases are refused or do not match the seed key', () => {
    const decapsulated = (t: DecapsCase): string | null => {
      try {
        const { publicKey, secretKey } = ml_kem768.keygen(unhex(t.seed))
        if (hex(publicKey) !== t.ek) return null // the stored encapsulation key is not the one of the seed
        return hex(ml_kem768.decapsulate(unhex(t.c), secretKey))
      } catch {
        return null
      }
    }
    const problems: string[] = []
    const count = { valid: 0, invalid: 0, skipped: 0 }
    for (const t of all(decaps)) {
      if (KNOWN_SKIPS[`decaps:${t.tcId}`]) {
        count.skipped++
        continue
      }
      const key = decapsulated(t)
      const good = t.result === 'valid' ? key === t.K : key === null
      if (!good) problems.push(`tc ${t.tcId} (${t.flags.join(',')}, ${t.result})`)
      if (t.result === 'valid') count.valid++
      else count.invalid++
    }
    expect(problems).toEqual([])
    expect(count.valid + count.invalid + count.skipped).toBe(decaps.numberOfTests)
    expect(count.valid).toBe(161)
    expect(count.invalid).toBe(40)
  })

  it('encapsulation with the fixed message gives the stored ciphertext and secret; invalid keys are refused', () => {
    const encapsulated = (t: EncapsCase): { c: string; K: string } | null => {
      try {
        const { cipherText, sharedSecret } = ml_kem768.encapsulate(unhex(t.ek), unhex(t.m))
        return { c: hex(cipherText), K: hex(sharedSecret) }
      } catch {
        return null
      }
    }
    const problems: string[] = []
    const count = { valid: 0, invalid: 0, skipped: 0 }
    for (const t of all(encaps)) {
      if (KNOWN_SKIPS[`encaps:${t.tcId}`]) {
        count.skipped++
        continue
      }
      const got = encapsulated(t)
      const good = t.result === 'valid' ? got !== null && got.c === t.c && got.K === t.K : got === null
      if (!good) problems.push(`tc ${t.tcId} (${t.flags.join(',')}, ${t.result})`)
      if (t.result === 'valid') count.valid++
      else count.invalid++
    }
    expect(problems).toEqual([])
    expect(count.valid + count.invalid + count.skipped).toBe(encaps.numberOfTests)
    expect(count.valid).toBe(133)
    expect(count.invalid).toBe(132)
  })

  it('records no skipped case', () => {
    expect(Object.keys(KNOWN_SKIPS)).toEqual([])
  })
})
