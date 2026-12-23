// The order the kernel-chain loader applies files in (user management, U3): the union of the chain's
// directories in the register, ordered by migration NUMBER, never by directory. U1 adds 0006 to the
// bodies directory and 0007-0009 to authz: a directory-then-file walk would run 0006 before 0004.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { kernelChainFiles } from './apply-kernel-chain'

const roots: string[] = []
function tree(layout: Record<string, string[]>, register?: unknown): string {
  const root = mkdtempSync(join(tmpdir(), 'kchain-'))
  roots.push(root)
  mkdirSync(join(root, 'scripts', 'migrations'), { recursive: true })
  writeFileSync(
    join(root, 'scripts', 'migrations', 'ranges.json'),
    JSON.stringify(
      register ?? {
        chains: [
          { id: 'kernel-data', dirs: ['elsewhere'] },
          { id: 'kernel-api', dirs: Object.keys(layout) },
        ],
      },
    ),
  )
  for (const [dir, files] of Object.entries(layout)) {
    mkdirSync(join(root, dir), { recursive: true })
    for (const f of files) writeFileSync(join(root, dir, f), `-- ${f}\n`)
    writeFileSync(join(root, dir, 'manifest.json'), '{}')
  }
  return root
}
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
})

describe('kernelChainFiles', () => {
  it('orders by migration number across directories, not directory by directory', () => {
    const root = tree({
      'k/bodies': ['0002_a.sql', '0003_b.sql', '0006_roster.sql'],
      'k/authz': ['0004_c.sql', '0005_d.sql', '0007_e.sql', '0008_f.sql', '0009_g.sql'],
      'k/core': ['0001_setup.sql'],
    })
    expect(kernelChainFiles(root).map((f) => f.name)).toEqual([
      '0001_setup.sql',
      '0002_a.sql',
      '0003_b.sql',
      '0004_c.sql',
      '0005_d.sql',
      '0006_roster.sql',
      '0007_e.sql',
      '0008_f.sql',
      '0009_g.sql',
    ])
  })

  it('skips a directory of the register that does not exist yet, ignores non-sql files, and reports paths', () => {
    const root = tree({ 'k/core': ['0001_setup.sql'], 'k/roles': [] })
    rmSync(join(root, 'k/roles'), { recursive: true })
    const files = kernelChainFiles(root)
    expect(files.map((f) => f.name)).toEqual(['0001_setup.sql'])
    expect(files[0]!.path).toBe(join(root, 'k/core', '0001_setup.sql'))
  })

  it('refuses two files with one number, and a register without the chain', () => {
    expect(() => kernelChainFiles(tree({ 'k/a': ['0004_x.sql'], 'k/b': ['0004_y.sql'] }))).toThrow(/0004/)
    expect(() => kernelChainFiles(tree({ 'k/a': ['0001_x.sql'] }, { chains: [{ id: 'kernel-data', dirs: [] }] }))).toThrow(/kernel-api/)
  })

  it('reads the real register: the chain on this checkout, in number order, from 0001', () => {
    const files = kernelChainFiles()
    expect(files.length).toBeGreaterThanOrEqual(5)
    expect(files[0]!.name).toMatch(/^0001_/)
    const numbers = files.map((f) => Number(f.name.slice(0, 4)))
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b))
    expect(new Set(numbers).size).toBe(numbers.length)
  })
})
