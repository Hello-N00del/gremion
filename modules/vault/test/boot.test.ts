// modules/vault/test/boot.test.ts
//
// Boot contract for the vault leaf (src/app.ts buildApp, src/index.ts entrypoint).
//
// The leaf opens t_<tenant>__vault on the module server named by GREMION_VAULT_PG_URL.
// A missing or unusable url MUST fail closed: the process refuses to boot (exit 1,
// one line naming the variable) rather than start healthy and fail every call later.
//
// PG-free: buildApp resolves the target and throws BEFORE any connection is opened, so
// this lives in the unit suite (vitest.config.ts includes test/**/*.test.ts and
// excludes only *.integration.test.ts). The same refusals are also exercised against a
// real database in app.integration.test.ts and against the esbuild bundle in
// bundle-smoke.mjs; neither of those runs in the unit gate.
import { describe, it, expect } from 'vitest'
import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { buildApp } from '../src/app.ts'

const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url))
const ENTRY = path.join(PKG_ROOT, 'src', 'index.ts')
const BOOT_TIMEOUT_MS = 20_000
const SECRET = 'unit-test-secret'

// Minimal child env (PATH only, plus PORT=0) so the host's own GREMION_VAULT_PG_URL can
// never leak in and mask the failure. PORT=0 makes an UNFIXED entrypoint bind an
// ephemeral port and stay alive (killed by the timeout -> null status) instead of a
// flaky EADDRINUSE crash.
function runBoot(extraEnv: Record<string, string>): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, ['--import', 'tsx', ENTRY], {
    cwd: PKG_ROOT,
    env: { PATH: process.env.PATH ?? '', PORT: '0', ...extraEnv },
    encoding: 'utf-8',
    timeout: BOOT_TIMEOUT_MS,
  })
}

describe('vault boot: fail-closed on a missing or unusable GREMION_VAULT_PG_URL', () => {
  it('buildApp refuses without GREMION_VAULT_PG_URL, naming the variable', () => {
    expect(() => buildApp({ INTERNAL_VAULT_SECRET: SECRET })).toThrow(/GREMION_VAULT_PG_URL is not set/)
  })

  it('buildApp refuses a module server url that does not resolve', () => {
    expect(() => buildApp({ GREMION_VAULT_PG_URL: 'not a url', INTERNAL_VAULT_SECRET: SECRET })).toThrow(
      /GREMION_VAULT_PG_URL is unusable/,
    )
  })

  it('the entrypoint exits 1 without listening when GREMION_VAULT_PG_URL is unset', () => {
    const res = runBoot({ INTERNAL_VAULT_SECRET: SECRET })
    expect(res.signal).toBeNull() // exited on its own, not killed for staying alive
    expect(res.status).toBe(1)
    expect(res.stderr).toContain('GREMION_VAULT_PG_URL')
    expect(res.stdout).not.toContain('listening')
  }, BOOT_TIMEOUT_MS + 10_000)

  it('the entrypoint exits 1 without listening when GREMION_VAULT_PG_URL does not resolve', () => {
    const res = runBoot({ GREMION_VAULT_PG_URL: 'not a url', INTERNAL_VAULT_SECRET: SECRET })
    expect(res.signal).toBeNull()
    expect(res.status).toBe(1)
    expect(res.stderr).toContain('GREMION_VAULT_PG_URL')
    expect(res.stdout).not.toContain('listening')
  }, BOOT_TIMEOUT_MS + 10_000)
})
