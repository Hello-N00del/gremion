import { defineConfig } from 'vitest/config'

// Integration test config for the handover leaf service. Runs against a real
// disposable Postgres. HANDOVER_TEST_PG_URL is REQUIRED (no default) and MUST point
// at a throwaway container on a NON-5432 port: port 5432 on a host is the live
// Postgres. The fail-closed guard in test/support/pg-test-guard.ts enforces
// required-env + localhost-only + non-5432 port + a handover_test_ DB-name prefix,
// so a test run can never touch live data.
//
// An unset URL FAILS the run: this config throws while it is loaded, so a suite
// that did not run can never read as a pass (a run that collected nothing is not
// a green run). Full run:
//   HANDOVER_TEST_PG_URL=postgres://postgres@127.0.0.1:<port>/postgres \
//   pnpm --filter handover-service test:integration
//
// The suites share one scratch server and its fixture databases, so files run one
// at a time (vitest 4+ dropped test.poolOptions; fileParallelism is the switch).
// (Inline, not imported from test/support/pg-test-guard.ts: a vite config is loaded
// before any workspace .ts dependency resolves. test/pg-test-guard.test.ts proves
// that loading this file with the variable unset throws.)
if (!process.env.HANDOVER_TEST_PG_URL) {
  throw new Error(
    '[handover-test-guard] HANDOVER_TEST_PG_URL is REQUIRED for the handover integration suite: ' +
      'refusing to run (and refusing to skip) without a throwaway Postgres on a non-5432 port',
  )
}

export default defineConfig({
  test: {
    include: ['test/**/*.integration.test.ts'],
    environment: 'node',
    globals: true,
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
})
