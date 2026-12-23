import { defineConfig } from 'vitest/config'

// Integration test config for the messages+video leaf service. The leaf is
// stateless (no PG), so integration tests here would exercise a real Matrix /
// LiveKit endpoint. None exist yet; this config exists for shape-parity with the
// other leaves and so `pnpm --filter messages-service test:integration` resolves.
export default defineConfig({
  test: {
    include: ['test/**/*.integration.test.ts'],
    environment: 'node',
    globals: true,
    // Suites added here would share one external endpoint, so their files must run one after the other.
    // vitest 5 ignores pool options such as singleFork: the top-level fileParallelism switch is what
    // serialises the files.
    fileParallelism: false,
    pool: 'forks',
    testTimeout: 30_000,
  },
})
