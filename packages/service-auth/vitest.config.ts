import { defineConfig } from 'vitest/config'

// @gremion/service-auth: a local key set, a recording SQL tag and injected
// readers, so the suite runs standalone. passWithNoTests is deliberately NOT
// set: a run that collects zero tests is a failure.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
})
