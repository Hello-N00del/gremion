/**
 * The integration suites share ONE scratch Postgres server: they drop the shared calendar_test_% databases and
 * the module roles, so two files running at the same moment break each other. vitest 5 ignores pool options
 * such as singleFork; the top-level fileParallelism switch is what runs the files one after the other.
 * PG-free: it reads the config object only.
 */
import { describe, it, expect } from 'vitest'
import config from '../vitest.integration.config.ts'

describe('vitest.integration.config.ts', () => {
  it('runs the test files one after the other (fileParallelism is off)', () => {
    expect(config.test?.fileParallelism).toBe(false)
  })

  it('still collects the integration suites (a run that collects nothing passes)', () => {
    expect(config.test?.include).toContain('test/**/*.integration.test.ts')
  })
})
