// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Keys live only in memory (plan A3, Global Constraints): no browser storage in the library, no Math.random.
const dir = new URL('./', import.meta.url)
const sources = readdirSync(dir)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => ({ f, text: readFileSync(new URL(f, dir), 'utf8') }))

const FORBIDDEN = ['localStorage', 'sessionStorage', 'indexedDB', 'Math.random']

describe('crypto/ keeps keys in memory and draws no weak randomness', () => {
  it('scans the non-test files (and finds the library, so the scan is not vacuous)', () => {
    const names = sources.map((s) => s.f)
    for (const expected of ['index.ts', 'bytes.ts', 'wrap-pk.ts', 'recovery.ts', 'keystore.ts']) expect(names).toContain(expected)
    expect(names.some((n) => n.endsWith('.test.ts'))).toBe(false)
  })

  for (const word of FORBIDDEN) {
    it(`no ${word} in any non-test file`, () => {
      const hits = sources.filter((s) => s.text.includes(word)).map((s) => s.f)
      expect(hits).toEqual([])
    })
  }

  it('the default random source is crypto.getRandomValues', () => {
    const bytes = sources.find((s) => s.f === 'bytes.ts')!.text
    expect(bytes).toContain('getRandomValues')
  })
})
