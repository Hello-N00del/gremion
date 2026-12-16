// THE kernel-chain loader for every integration test that needs the kernel model (`idt.*`): U5, U6,
// U7 and the later roster units use this one and write no loader of their own (user management, U3).
//
// It applies what `kernel-api migrate` applies, in the order it applies it: the union of the
// directories the register (scripts/migrations/ranges.json) lists for the `kernel-api` chain, ordered
// by migration NUMBER (not directory by directory: a unit that adds 0006 to one directory and 0007 to
// another must not see them run before 0004). The file list is read from the register at run time and
// is never hard-coded: a migration added by a later unit is applied by the next test run without an edit
// here. It is preceded by what the migrate hook does first (idt-hooks.ts beforeRun): the schema and
// btree_gist in schema idt, which the gist EXCLUDE constraints of membership and tenure need and no
// migration file may create.
//
// Test code only. Idempotent: a ledger table of its own (idt.kernel_chain_loader) records what it
// applied, so a second call on the same database applies nothing, and a file that changed since it was
// applied is reported instead of being skipped. The chain files are not re-runnable, which is why.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Sql } from '@gremion/db'

/** The repository root: this file sits at gremion-ui/src/lib/server/roster/testing/. */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../..')

export const KERNEL_API_CHAIN = 'kernel-api'

export interface ChainFile {
  /** `0004_idt_role_capability.sql` */
  name: string
  /** absolute path */
  path: string
  /** the migration number, 4 */
  number: number
}

/** The chain's files in apply order. `root` is the repository root (default: this checkout). */
export function kernelChainFiles(root: string = REPO_ROOT): ChainFile[] {
  const register = JSON.parse(readFileSync(join(root, 'scripts', 'migrations', 'ranges.json'), 'utf8')) as { chains: { id: string; dirs: string[] }[] }
  const chain = register.chains.find((c) => c.id === KERNEL_API_CHAIN)
  if (!chain) throw new Error(`scripts/migrations/ranges.json has no ${KERNEL_API_CHAIN} chain`)
  const files: ChainFile[] = []
  for (const dir of chain.dirs) {
    const abs = join(root, dir)
    if (!existsSync(abs)) continue // the register may name a directory before its first file exists
    for (const name of readdirSync(abs)) {
      if (!name.endsWith('.sql')) continue
      const m = /^(\d+)_/.exec(name)
      if (!m) throw new Error(`${dir}/${name}: not a numbered migration file`)
      files.push({ name, path: join(abs, name), number: Number(m[1]) })
    }
  }
  files.sort((a, b) => a.number - b.number)
  for (let i = 1; i < files.length; i++) {
    if (files[i]!.number === files[i - 1]!.number) throw new Error(`the ${KERNEL_API_CHAIN} chain has two files numbered ${files[i]!.number}: ${files[i - 1]!.name}, ${files[i]!.name}`)
  }
  return files
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/**
 * Applies the kernel-api chain to the database `admin` is connected to (a superuser or the schema's
 * owner), once. Returns the names it applied in THIS call (empty on a repeat call). One transaction:
 * a file that fails leaves the database as it was.
 */
export async function applyKernelChain(admin: Sql, root: string = REPO_ROOT): Promise<{ applied: string[] }> {
  const files = kernelChainFiles(root)
  const applied: string[] = []
  await admin.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('gremion:kernel-chain-loader', 0))`
    await tx.unsafe('CREATE SCHEMA IF NOT EXISTS idt')
    await tx.unsafe('CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA idt')
    await tx.unsafe('CREATE TABLE IF NOT EXISTS idt.kernel_chain_loader (name text PRIMARY KEY, sha256 text NOT NULL)')
    const done = new Map((await tx<{ name: string; sha256: string }[]>`SELECT name, sha256 FROM idt.kernel_chain_loader`).map((r) => [r.name, r.sha256]))
    for (const f of files) {
      const text = readFileSync(f.path, 'utf8')
      const sum = sha256(text)
      const have = done.get(f.name)
      if (have !== undefined) {
        if (have !== sum) throw new Error(`${f.name} changed since this database applied it: drop the test database and apply the chain again`)
        continue
      }
      await tx.unsafe(text)
      await tx`INSERT INTO idt.kernel_chain_loader (name, sha256) VALUES (${f.name}, ${sum})`
      applied.push(f.name)
    }
  })
  return { applied }
}
