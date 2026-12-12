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

// A customer on a secondary host is created with every module its install has not opted in pinned off
// (pinned_off_modules, written once by the host's create). The handover is operator-enabled and follows the
// platform row, and the host admits that row for such a customer only when the install opted the module in, so a
// platform enable is the one signal that frees THAT module's pin: the module then reads on, and every other pin stays.
describe('the handover of a customer that was created with it pinned off', () => {
  const PINNED = ['content', 'files', 'handover', 'votes']
  const writeStored = (): void =>
    writeFileSync(configPath, JSON.stringify({ modules: { content: false, files: false, handover: false, votes: false }, pinned_off_modules: PINNED }))
  const stored = (): { modules: Record<string, boolean>; pinned_off_modules?: string[] } => JSON.parse(readFileSync(configPath, 'utf-8'))
  const modulesOf = (): Record<string, boolean> => readConfig(tenant).modules as Record<string, boolean>

  it('a platform enable seen at the alignment turns the handover on and frees only its pin', async () => {
    writeStored()
    platform = CATALOGUE.map((k) => (k === 'handover' ? st(k, 'enabled', true) : st(k)))
    await runModuleSwitchPass(tenant, deps())
    expect(modulesOf().handover).toBe(true)
    expect(stored().pinned_off_modules).toEqual(['content', 'files', 'votes'])
    expect(modulesOf().files).toBe(false)
    expect(modulesOf().votes).toBe(false)
    expect(modulesOf().content).toBe(false)
  })

  it('a platform enable that appears after the alignment is followed the same way', async () => {
    writeStored()
    await runModuleSwitchPass(tenant, deps()) // boot: no row for the handover
    expect(modulesOf().handover).toBe(false)
    platform = CATALOGUE.map((k) => (k === 'handover' ? st(k, 'enabled', true) : st(k)))
    clock += 60_000
    await runModuleSwitchPass(tenant, deps())
    expect(modulesOf().handover).toBe(true)
    expect(stored().pinned_off_modules).toEqual(['content', 'files', 'votes'])
  })

  it('the pin stays while the platform says disabled or says nothing, and a later disable turns the module off again', async () => {
    writeStored()
    platform = CATALOGUE.map((k) => (k === 'handover' ? st(k, 'disabled', true) : st(k)))
    await runModuleSwitchPass(tenant, deps())
    expect(modulesOf().handover).toBe(false)
    expect(stored().pinned_off_modules).toEqual(PINNED)
    platform = CATALOGUE.map((k) => (k === 'handover' ? st(k, 'awaiting_isolation_test', true) : st(k)))
    clock += 60_000
    await runModuleSwitchPass(tenant, deps())
    expect(stored().pinned_off_modules).toEqual(PINNED)
    platform = CATALOGUE.map((k) => (k === 'handover' ? st(k, 'enabled', true) : st(k)))
    clock += 60_000
    await runModuleSwitchPass(tenant, deps())
    expect(modulesOf().handover).toBe(true)
    platform = CATALOGUE.map((k) => (k === 'handover' ? st(k, 'disabled', true) : st(k)))
    clock += 60_000
    await runModuleSwitchPass(tenant, deps())
    expect(modulesOf().handover).toBe(false)
  })

  it('a platform enable of a module that is not platform-followed frees nothing', async () => {
    writeStored()
    platform = CATALOGUE.map((k) => (k === 'votes' || k === 'files' ? st(k, 'enabled', true) : st(k)))
    await runModuleSwitchPass(tenant, deps())
    expect(stored().pinned_off_modules).toEqual(PINNED)
    expect(modulesOf().votes).toBe(false)
    expect(modulesOf().files).toBe(false)
  })

  it('a platform enable of the board keeps its pin: only the handover pin is ever lifted', async () => {
    writeFileSync(configPath, JSON.stringify({ modules: { board: false, handover: false }, pinned_off_modules: ['board', 'handover'] }))
    platform = CATALOGUE.map((k) => (k === 'board' || k === 'handover' ? st(k, 'enabled', true) : st(k)))
    await runModuleSwitchPass(tenant, deps())
    expect(stored().pinned_off_modules).toEqual(['board'])
    expect(modulesOf().handover).toBe(true)
  })

  it('a customer without any pin is untouched: the stored file gains no pinned list', async () => {
    writeFileSync(configPath, JSON.stringify({ modules: { handover: false } }))
    platform = CATALOGUE.map((k) => (k === 'handover' ? st(k, 'enabled', true) : st(k)))
    await runModuleSwitchPass(tenant, deps())
    expect(modulesOf().handover).toBe(true)
    expect('pinned_off_modules' in stored()).toBe(false)
  })
})
