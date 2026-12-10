// @vitest-environment node
//
// The reconciler against the REAL config reader and writer (reconciler.test.ts replaces both with doubles):
// a config file that cannot be read is not written over by an alignment or a follow, and the modules the
// platform holds off read as off from it. This pins the production wiring in reconciler.ts defaults().
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ getCouncilDb: vi.fn() }))
vi.mock('./council-db', () => ({ getCouncilDb: h.getCouncilDb }))

import { readConfig } from '$lib/server/config'
import type { TenantContext } from '$lib/server/tenant/context'
import { _clearPlatformHeldForTests } from './platform-held'
import { runModuleSwitchPass, type CouncilPort, type CouncilStateRow, type ReconcilerState, type ReconcilerStore } from './reconciler'

const TENANT_ID = '11111111-1111-4111-8111-111111111111'
const CATALOGUE = ['board', 'calendar', 'elections', 'files', 'handover', 'messaging', 'publishing', 'votes', 'vault']
const st = (module_key: string, state = 'disabled', has_row = false): CouncilStateRow => ({ module_key, state, has_row })
const BROKEN = '{ "modules": { "board": false, '

let dir: string
let configPath: string
let tenant: TenantContext
let platform: CouncilStateRow[]
let clock: number
let state: ReconcilerState

const store = { listSwitches: async () => [], pendingSwitches: async () => [] } as unknown as ReconcilerStore
const council: CouncilPort = { requests: async () => [], state: async () => platform }
// only the council, the store and the clock are doubles: readConfig, configState and writeConfig are the production defaults
const deps = () => ({ council: () => council, store, state, now: () => clock, migrate: async () => ({ ok: true }) })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'reconciler-config-'))
  configPath = join(dir, 'config.json')
  tenant = { id: TENANT_ID, slug: 'rat-a', db: {}, configPath } as unknown as TenantContext
  platform = CATALOGUE.map((k) => st(k))
  clock = Date.parse('2026-12-01T10:00:00Z')
  state = { aligned: new Set(), sweptAt: new Map(), alignRetryAt: new Map(), migrateOwed: new Set() }
  _clearPlatformHeldForTests()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

describe('the reconciler with a config file that cannot be read', () => {
  it('does not write over the file at boot, and the modules the platform holds off read as off', async () => {
    writeFileSync(configPath, BROKEN)
    platform = CATALOGUE.map((k) => (k === 'board' || k === 'calendar' ? st(k, 'disabled', true) : k === 'handover' ? st(k, 'enabled', true) : st(k)))
    await runModuleSwitchPass(tenant, deps())
    expect(readFileSync(configPath, 'utf-8')).toBe(BROKEN)
    const modules = readConfig(tenant).modules as Record<string, boolean>
    expect(modules.board).toBe(false)
    expect(modules.calendar).toBe(false)
    expect(modules.votes).toBe(true) // no hold: the app stays usable
  })

  it('does not write over the file when a platform change is followed', async () => {
    writeFileSync(configPath, JSON.stringify({ modules: { board: true } }))
    platform = CATALOGUE.map((k) => (k === 'board' ? st(k, 'enabled', true) : st(k)))
    await runModuleSwitchPass(tenant, deps()) // boot: aligned on a readable file
    writeFileSync(configPath, BROKEN)
    platform = CATALOGUE.map((k) => (k === 'board' ? st(k, 'disabled', true) : st(k)))
    clock += 60_000
    await runModuleSwitchPass(tenant, deps())
    expect(readFileSync(configPath, 'utf-8')).toBe(BROKEN)
    expect((readConfig(tenant).modules as Record<string, boolean>).board).toBe(false)
  })
})
