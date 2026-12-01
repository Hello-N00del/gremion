import { defineConfig } from 'vitest/config'

// Integration test config for the calendar leaf service.
// Runs against a real disposable Postgres. CALENDAR_TEST_PG_URL is REQUIRED (no
// default) and MUST point at a throwaway container on a NON-5432 port — port 5432
// on this host is the LIVE staging Postgres. The fail-closed guard in
// test/support/pg-test-guard.ts enforces required-env + localhost-only + non-5432
// port + the calendar_test_ DB-name prefix (mirrors #249 / finance PR #393 / #394).
export default defineConfig({
  test: {
    include: ['test/**/*.integration.test.ts', 'test/relay.test.ts'],
    environment: 'node',
    globals: true,
    // The suites share ONE scratch server and drop the shared calendar_test_% databases and the module
    // roles, so the files must run one after the other. vitest 5 ignores pool options such as singleFork:
    // the top-level fileParallelism switch is what serialises the files.
    fileParallelism: false,
    pool: 'forks',
    testTimeout: 30_000,
  },
})
