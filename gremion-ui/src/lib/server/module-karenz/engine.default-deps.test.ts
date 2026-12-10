// @vitest-environment node
//
// The Karenz pass with its PRODUCTION deps against real config files (engine.test.ts replaces
// moduleOnInConfig with a double, engine.config-state.test.ts calls the helper with a reader double). This
// pins the wiring in engine.ts defaults(): a missing, corrupt or schema-invalid file never gives the
// restored mark, whether the module is held off by the platform record or active.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TenantContext } from '$lib/server/tenant/context'
import { _clearPlatformHeldForTests, rememberPlatformHeld } from '$lib/server/module-switch/platform-held'
import { _defaultKarenzDepsForTests } from './engine'

const TENANT_ID = '11111111-1111-4111-8111-111111111111'
const HELD = 'board'
const ACTIVE = 'calendar'

let dir: string
let configPath: string
let tenant: TenantContext

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'karenz-config-'))
  configPath = join(dir, 'config.json')
  tenant = { id: TENANT_ID, slug: 'rat-a', db: {}, configPath } as unknown as TenantContext
  _clearPlatformHeldForTests()
  rememberPlatformHeld(TENANT_ID, HELD, true)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const BROKEN: Array<{ name: string; arrange: () => void }> = [
  { name: 'missing', arrange: () => {} },
  { name: 'corrupt', arrange: () => writeFileSync(configPath, '{ "modules": { "board": false, ') },
  { name: 'schema-invalid', arrange: () => writeFileSync(configPath, JSON.stringify({ setup_complete: 'yes', modules: { board: false } })) },
]

describe('the production moduleOnInConfig of the Karenz pass', () => {
  for (const c of BROKEN) {
    it(`gives no restored mark for a held-off module or an active one when the file is ${c.name}`, () => {
      c.arrange()
      const { moduleOnInConfig } = _defaultKarenzDepsForTests()
      expect(moduleOnInConfig(tenant, HELD)).toBe(false)
      expect(moduleOnInConfig(tenant, ACTIVE)).toBe(false)
    })
  }

  it('reads a valid file: a module switched off is off, one switched on or absent is on', () => {
    writeFileSync(configPath, JSON.stringify({ modules: { [HELD]: false, [ACTIVE]: true } }))
    const { moduleOnInConfig } = _defaultKarenzDepsForTests()
    expect(moduleOnInConfig(tenant, HELD)).toBe(false)
    expect(moduleOnInConfig(tenant, ACTIVE)).toBe(true)
    expect(moduleOnInConfig(tenant, 'files')).toBe(true)
  })
})
