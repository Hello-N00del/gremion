import { beforeEach, describe, expect, it, vi } from 'vitest'

// moduleStateForCurrentTenant: the route gate's answer for server code that is not a route (one module asking
// another for data). A module the tenant switched off is not served, a kernel-core id always is, and a config that
// cannot be read is never "on".

vi.mock('$env/dynamic/private', () => ({ env: {} }))
const mockReadConfig = vi.fn()
vi.mock('$lib/server/config', () => ({ readConfig: () => mockReadConfig() }))

import { moduleStateForCurrentTenant } from './module-gate'

beforeEach(() => {
  mockReadConfig.mockReset()
})

describe('moduleStateForCurrentTenant', () => {
  it('a toggleable module the tenant switched off is not served', async () => {
    mockReadConfig.mockReturnValue({ modules: { board: false } })
    expect(await moduleStateForCurrentTenant('board')).toEqual({ served: false, reason: 'level2-off' })
  })

  it('a toggleable module the tenant switched on is served', async () => {
    mockReadConfig.mockReturnValue({ modules: { board: true } })
    expect(await moduleStateForCurrentTenant('board')).toEqual({ served: true })
  })

  it('a key that is absent reads as off, as in the route gate', async () => {
    mockReadConfig.mockReturnValue({ modules: {} })
    expect((await moduleStateForCurrentTenant('board')).served).toBe(false)
  })

  it('an id no toggleable manifest owns (kernel core, such as minutes) is served and the config is not read', async () => {
    expect(await moduleStateForCurrentTenant('minutes')).toEqual({ served: true })
    expect(mockReadConfig).not.toHaveBeenCalled()
  })

  it('a config that cannot be read (no tenant scope) is unavailable, never on', async () => {
    mockReadConfig.mockImplementation(() => {
      throw new Error('no tenant scope')
    })
    expect(await moduleStateForCurrentTenant('board')).toEqual({ served: false, reason: 'unavailable' })
  })
})
