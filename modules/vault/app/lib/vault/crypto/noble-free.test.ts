// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { readSource } from './test/support/helpers'

// The leaf's tests (plan V12) import only these files, because modules/vault does not resolve the noble packages
// (they live in gremion-ui only). The property must hold through relative imports, not only for direct ones.
const NOBLE_FREE = ['constants.ts', 'bytes.ts', 'subkeys.ts', 'entry.ts', 'commitment.ts', 'unlock.ts', 'keystore.ts']

const IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)/g

function specifiersOf(source: string): string[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  return [...stripped.matchAll(IMPORT_RE)].map((m) => (m[1] ?? m[2] ?? m[3])!)
}

function closure(entry: string): { files: string[]; externals: string[] } {
  const seen = new Set<string>()
  const externals = new Set<string>()
  const queue = [entry]
  while (queue.length) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const spec of specifiersOf(readSource(file))) {
      if (spec.startsWith('.')) {
        const target = spec.replace(/^\.\//, '')
        queue.push(target.endsWith('.ts') ? target : `${target}.ts`)
      } else externals.add(spec)
    }
  }
  return { files: [...seen].sort(), externals: [...externals].sort() }
}

describe('files the leaf may import carry no @noble dependency, directly or through relative imports', () => {
  for (const file of NOBLE_FREE) {
    it(file, () => {
      const { externals } = closure(file)
      expect(externals.filter((s) => s.startsWith('@noble/'))).toEqual([])
    })
  }

  it('the closure walker sees what it should (so an empty result is not vacuous)', () => {
    expect(closure('commitment.ts').files).toEqual(expect.arrayContaining(['bytes.ts', 'constants.ts', 'fingerprint.ts', 'subkeys.ts', 'wordlist.ts']))
    const all = closure('wrap-pk.ts')
    expect(all.externals).toContain('@noble/post-quantum/ml-kem.js')
    expect(closure('ecdh-bp256.ts').externals).toContain('@noble/curves/misc.js')
    expect(closure('index.ts').externals.some((s) => s.startsWith('@noble/'))).toBe(true)
    expect(specifiersOf("import { a } from './x'\nexport * from './y'\nexport { b } from './z'\nimport type { T } from './t'")).toEqual(['./x', './y', './z', './t'])
    expect(specifiersOf("// import x from '@noble/curves'\n/* import y from '@noble/hashes' */\nconst a = 1")).toEqual([])
  })

  it('only the files that need noble import it', () => {
    const importers: string[] = []
    for (const file of ['constants.ts', 'bytes.ts', 'catkdf.ts', 'ecdh-bp256.ts', 'entry.ts', 'fingerprint.ts', 'keys.ts', 'keystore.ts', 'recovery.ts', 'subkeys.ts', 'unlock.ts', 'wordlist.ts', 'wrap-pk.ts', 'wrap-sym.ts', 'commitment.ts']) {
      if (specifiersOf(readSource(file)).some((s) => s.startsWith('@noble/'))) importers.push(file)
    }
    expect(importers).toEqual(['ecdh-bp256.ts', 'keys.ts', 'wrap-pk.ts'])
  })
})
