// @vitest-environment node
// An elections module that cannot answer refuses the election, and the failure is visible in the log by class and code only.
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ provider: null as null | ((id: string) => Promise<string | null>) }))
vi.mock('../module-gate', () => ({ moduleStateForCurrentTenant: async () => ({ served: true }) }))
vi.mock('../modules/runtime-registry', () => ({ getDataProvider: () => h.provider }))

import { electionBelongsToUnit } from './holder-checks'

describe('electionBelongsToUnit', () => {
  it('answers false for a lookup that fails and logs its class and code, never its message', async () => {
    h.provider = async () => {
      throw Object.assign(new Error('relation for person@example.org is gone'), { name: 'PostgresError', code: '42P01' })
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await electionBelongsToUnit('e1', 'u1')).toBe(false)
    const line = log.mock.calls.flat().join(' ')
    expect(line).toContain('election_lookup_failed')
    expect(line).toContain('PostgresError 42P01')
    expect(line).not.toContain('example.org')
    log.mockRestore()
  })

  it('answers by the unit the module names', async () => {
    h.provider = async () => 'u1'
    expect(await electionBelongsToUnit('e1', 'u1')).toBe(true)
    expect(await electionBelongsToUnit('e1', 'u2')).toBe(false)
  })
})
