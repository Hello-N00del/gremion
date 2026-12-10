// @vitest-environment node
//
// The restored mark waits for config.modules to show the module on. A config file that cannot be read
// shows nothing: its fallback is the defaults, which turn modules on, so the mark must not be given from it.
import { describe, expect, it } from 'vitest'
import type { ConfigReadState, GremionConfig } from '$lib/server/config'
import type { TenantContext } from '$lib/server/tenant/context'
import { defaultModuleOnInConfig } from './engine'

const tenant = { id: 'cust-1', slug: 'cust-1' } as unknown as TenantContext

/** A reader that answers like readConfigWithState: the defaults read every module on. */
function reader(state: ConfigReadState, modules: Record<string, boolean>) {
  return () => ({ config: { modules } as unknown as GremionConfig, state })
}

describe('defaultModuleOnInConfig', () => {
  for (const state of ['missing', 'unreadable'] as const) {
    it(`is false for a held-off module when the file is ${state}, although the defaults say on`, () => {
      expect(defaultModuleOnInConfig(tenant, 'board', reader(state, { board: true, calendar: true }))).toBe(false)
    })

    it(`is false for an active module too when the file is ${state}: the restored mark is not given from a fallback`, () => {
      expect(defaultModuleOnInConfig(tenant, 'calendar', reader(state, { board: false, calendar: true }))).toBe(false)
    })
  }

  it('reads the value of a readable file: off is off, on is on, an absent key counts as on', () => {
    expect(defaultModuleOnInConfig(tenant, 'board', reader('ok', { board: false, calendar: true }))).toBe(false)
    expect(defaultModuleOnInConfig(tenant, 'calendar', reader('ok', { board: false, calendar: true }))).toBe(true)
    expect(defaultModuleOnInConfig(tenant, 'files', reader('ok', {}))).toBe(true)
  })
})
