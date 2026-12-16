import { defineConfig } from 'vitest/config'

// @gremion/rights: pure, no database, no network. passWithNoTests is deliberately NOT set:
// a run that collects zero tests is a failure.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
})
