// The kernel-chain loader against a real Postgres (user management, U3): it builds the kernel model,
// applies every file the register lists for the chain, and is safe to call again.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyKernelChain, kernelChainFiles } from './apply-kernel-chain'
import { createThrowawayDb, type ThrowawayDb } from './throwaway-db'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../..')

let db: ThrowawayDb
beforeAll(async () => {
  db = await createThrowawayDb('u3_chain', process.env.DATABASE_URL ?? '')
}, 60_000)
afterAll(async () => {
  await db?.drop()
}, 60_000)

describe('applyKernelChain', () => {
  it('builds the kernel model: every table the chain creates exists, and the ledger names every file', async () => {
    const { applied } = await applyKernelChain(db.owner)
    const expected = kernelChainFiles().map((f) => f.name)
    expect(applied).toEqual(expected)
    expect(expected.length).toBeGreaterThanOrEqual(5)
    const tables = (await db.owner<{ t: string }[]>`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'idt'`).map((r) => r.t)
    for (const t of ['body', 'org_unit', 'org_unit_kind', 'seat', 'person', 'membership', 'tenure', 'role', 'capability', 'authz_grant', 'database_binding']) {
      expect(tables, `idt.${t}`).toContain(t)
    }
    const ledger = (await db.owner<{ name: string }[]>`SELECT name FROM idt.kernel_chain_loader ORDER BY name`).map((r) => r.name)
    expect(ledger).toEqual([...expected].sort())
  }, 60_000)

  it('is safe to call again: a second call applies nothing and changes nothing', async () => {
    const count = async () => (await db.owner`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'idt'`)[0]!.n as number
    const before = await count()
    expect((await applyKernelChain(db.owner)).applied).toEqual([])
    expect(await count()).toBe(before)
  })

  it('applies a file a later unit adds without an edit here (a copied tree with one more migration), and reports a changed applied file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kchain-live-'))
    try {
      mkdirSync(join(root, 'scripts', 'migrations'), { recursive: true })
      cpSync(join(REPO, 'scripts', 'migrations', 'ranges.json'), join(root, 'scripts', 'migrations', 'ranges.json'))
      const register = JSON.parse(readFileSync(join(root, 'scripts', 'migrations', 'ranges.json'), 'utf8')) as { chains: { id: string; dirs: string[] }[] }
      const dirs = register.chains.find((c) => c.id === 'kernel-api')!.dirs
      for (const d of dirs) if (existsSync(join(REPO, d))) cpSync(join(REPO, d), join(root, d), { recursive: true })
      const target = dirs.find((d) => existsSync(join(root, d)))!
      const next = Math.max(...kernelChainFiles(root).map((f) => f.number)) + 1
      const name = `${String(next).padStart(4, '0')}_loader_probe.sql`
      writeFileSync(join(root, target, name), "-- gremion:phase expand\nSET lock_timeout = '5s';\nCREATE TABLE idt.loader_probe (id int);\n")
      expect((await applyKernelChain(db.owner, root)).applied).toEqual([name])
      expect((await db.owner`SELECT to_regclass('idt.loader_probe') IS NOT NULL AS ok`)[0]!.ok).toBe(true)
      writeFileSync(join(root, target, name), '-- changed\n')
      await expect(applyKernelChain(db.owner, root)).rejects.toThrow(/changed since/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)
})
