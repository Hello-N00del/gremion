// modules/vault/test/deploy-drift.test.ts
//
// Drift tests for what ships with the vault leaf (PG-free).
//   1. migrations/manifest.json stays in step with the *.sql on disk: every file has an entry, every
//      entry has a file, every sha256 matches. The schema gate enforces the same at boot (fail-closed
//      on a mismatch); this catches the drift at commit time.
//   2. The migrations that were locked before the end-to-end schema stay byte for byte as they are,
//      and the new one only creates (it is an expand file: no DROP).
//   3. The Dockerfile copies the workspace closure of @gremion/tenant-store, plus modules/vault itself, and
//      nothing else from the workspace.
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const MIGRATIONS_DIR = path.join(ROOT, 'migrations')
const MANIFEST_PATH = path.join(MIGRATIONS_DIR, 'manifest.json')

const sha256hex = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex')
const manifest = (): Record<string, string> => JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8')) as Record<string, string>

describe('vault leaf migrations: manifest drift', () => {
  it('manifest.json exists and is valid JSON', () => {
    expect(fs.existsSync(MANIFEST_PATH), `${MANIFEST_PATH} does not exist`).toBe(true)
    expect(() => manifest()).not.toThrow()
  })

  it('every *.sql file in migrations/ has a manifest entry and every entry points at a file', () => {
    const m = manifest()
    const sqlFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
    expect(sqlFiles.length, 'expected migration files').toBeGreaterThan(0)
    for (const file of sqlFiles) expect(m[file], `manifest.json missing entry for ${file}`).toBeDefined()
    for (const file of Object.keys(m)) expect(fs.existsSync(path.join(MIGRATIONS_DIR, file)), `manifest names a missing file: ${file}`).toBe(true)
  })

  it('every migration file sha256 matches its recorded manifest hash', () => {
    for (const [file, expected] of Object.entries(manifest())) {
      const actual = sha256hex(fs.readFileSync(path.join(MIGRATIONS_DIR, file)))
      expect(actual, `hash drift for ${file}: run scripts/build-migration-manifest.mjs`).toBe(expected)
    }
  })

  it('001 and 002 are the locked files (their hashes are pinned by the register, not by this test) and 003 is the end-to-end schema', () => {
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
    expect(files).toEqual(['001_init.sql', '002_access_log_survives_delete.sql', '003_vault_e2e_schema.sql'])
  })

  it('003 is an expand file that creates and never drops, and sets lock_timeout before its first statement', () => {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, '003_vault_e2e_schema.sql'), 'utf-8')
    expect(sql.split('\n')[0]).toBe('-- gremion:phase expand')
    const code = sql
      .split('\n')
      .filter((l) => !l.trim().startsWith('--'))
      .join('\n')
    expect(code).not.toMatch(/\bDROP\b/i)
    expect(code).not.toMatch(/\bDO\s+\$/i)
    expect(code.trimStart()).toMatch(/^SET LOCAL lock_timeout\b/)
    expect(sql).not.toMatch(/\r/)
  })

  it('the withhold list of module.json names every ciphertext column and the legacy vault_item secret while that table exists', () => {
    const mod = JSON.parse(fs.readFileSync(path.join(ROOT, 'module.json'), 'utf-8')) as { runtime: { export: { withhold: string[] } } }
    expect([...mod.runtime.export.withhold].sort()).toEqual(
      [
        // Old expand-only table: the contract migration that drops vault_item MUST remove this entry in the same change.
        'public.vault_item.secret_ciphertext',
        'public.vault_entry.overview',
        'public.vault_entry.secret',
        'public.vault_key_store.blob',
        'public.vault_member_wrap.wrap',
        'public.vault_parent_wrap.wrap',
        'public.vault_recovery_wrap.wrap',
        'public.vault_seed_wrap.wrap',
      ].sort(),
    )
  })
})

describe('vault leaf Dockerfile: workspace closure', () => {
  const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf-8')
  const copies = (text: string): string[] =>
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^COPY\s+(?!--from)/.test(l))
      .map((l) => l.replace(/\s+/g, ' '))

  it('copies exactly the closure of @gremion/tenant-store (manifests first, then sources) and modules/vault itself', () => {
    // the tenant store and its workspace dependencies (the kernel database package, the catalogue, generated clients, storage, retention)
    const closure = ['db', 'generated-clients', 'module-catalogue', 'tenant-store', 'storage', 'retention']
    expect(copies(dockerfile)).toEqual([
      'COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./',
      'COPY patches ./patches/',
      ...closure.map((p) => `COPY packages/${p}/package.json ./packages/${p}/`),
      'COPY modules/vault/package.json ./modules/vault/',
      ...closure.map((p) => `COPY packages/${p} ./packages/${p}/`),
      'COPY modules/vault ./modules/vault/',
    ])
  })

  it('names the vault package and no other module', () => {
    expect(dockerfile).toContain('COPY modules/vault/package.json ./modules/vault/')
    expect(dockerfile).toContain('COPY modules/vault ./modules/vault/')
    expect(dockerfile).not.toMatch(/modules\/(?!vault\b)[a-z-]+/)
    expect(dockerfile).toContain('pnpm --filter vault-service deploy --prod --legacy /deploy')
  })

  it('keeps the unprivileged user and the /healthz healthcheck', () => {
    expect(dockerfile).toMatch(/^USER node$/m)
    expect(dockerfile).toMatch(/HEALTHCHECK[\s\S]*\/healthz/)
  })
})
