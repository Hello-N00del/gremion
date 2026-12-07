// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { bigIntToBytes } from './bytes'
import { ecdhBp256 } from './ecdh-bp256'
import { hex, readVector, unhex } from './test/support/helpers'
import { spkiPoint } from './test/support/spki'

type Case = { tcId: number; comment: string; flags: string[]; public: string; private: string; shared: string; result: 'valid' | 'invalid' | 'acceptable' }
type File = { numberOfTests: number; testGroups: { tests: Case[] }[] }

const file = readVector<File>('wycheproof/ecdh_brainpoolP256r1_test.json')
const cases = file.testGroups.flatMap((g) => g.tests)

/** The shared secret, or null when the helper or ecdhBp256 refused the input. */
function run(t: Case): string | null {
  try {
    const point = spkiPoint(unhex(t.public))
    const secret = bigIntToBytes(BigInt('0x' + (t.private || '0')), 32)
    return hex(ecdhBp256(secret, point))
  } catch {
    return null
  }
}

describe('Wycheproof ECDH brainpoolP256r1 (testvectors_v1)', () => {
  const results = new Map(cases.map((t) => [t.tcId, run(t)]))

  it('every invalid point class is refused', () => {
    // vacuity guard: the classes that matter occur, and the file is whole
    const count = (flag: string): number => cases.filter((t) => t.flags.includes(flag)).length
    expect(count('InvalidCurveAttack')).toBeGreaterThanOrEqual(1)
    expect(count('InvalidPublic')).toBeGreaterThanOrEqual(1)
    expect(count('WrongCurve')).toBeGreaterThanOrEqual(1)
    expect(cases.length).toBe(804)
    expect(file.numberOfTests).toBe(804)

    const wrong: string[] = []
    for (const t of cases) {
      const got = results.get(t.tcId) ?? null
      if (t.result === 'invalid' && got !== null) wrong.push(`${t.tcId} (${t.flags.join(',')}): accepted an invalid input`)
      if (t.result === 'acceptable' && got !== null && got !== t.shared) wrong.push(`${t.tcId} (${t.flags.join(',')}): returned a wrong secret`)
    }
    expect(wrong).toEqual([])
  })

  it('every valid case gives the file secret', () => {
    const valid = cases.filter((t) => t.result === 'valid')
    expect(valid.length).toBe(517)
    const wrong = valid.filter((t) => results.get(t.tcId) !== t.shared).map((t) => `${t.tcId} (${t.flags.join(',')})`)
    expect(wrong).toEqual([])
  })

  it('the invalid-point classes were all refused by the point check, not only by the DER helper', () => {
    // The DER helper accepts a named brainpoolP256r1 key with any 65-byte point; for these classes that is
    // what reaches ecdhBp256, which must throw.
    const reachable = cases.filter((t) => ['InvalidCurveAttack', 'InvalidPublic', 'ModifiedPublicPoint', 'WrongCurve'].some((f) => t.flags.includes(f)))
    let reached = 0
    for (const t of reachable) {
      let point: Uint8Array
      try {
        point = spkiPoint(unhex(t.public))
      } catch {
        continue
      }
      reached++
      // refused by our own check (code bad_point), not by whatever the arithmetic happens to do later
      expect(() => ecdhBp256(bigIntToBytes(BigInt('0x' + (t.private || '0')), 32), point), `tc ${t.tcId}`).toThrow(expect.objectContaining({ code: 'bad_point' }))
    }
    expect(reached).toBeGreaterThanOrEqual(10)
  })
})
