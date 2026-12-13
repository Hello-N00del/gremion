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
import { ConfigUnreadableError, CONFIG_UNREADABLE_DEFERRAL } from '$lib/server/config-unreadable'
import type { TenantContext } from '$lib/server/tenant/context'
import { _clearPlatformHeldForTests, platformHeldOffModules } from './platform-held'
import type { SwitchRow, SwitchState } from './store'
import { _clearPreApplyHooksForTests, registerPreApplyHook, runModuleSwitchPass, type CouncilPort, type CouncilRequestRow, type CouncilStateRow, type ReconcilerState, type ReconcilerStore } from './reconciler'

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
  _clearPreApplyHooksForTests()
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

/** In-memory request records with the claim semantics of store.ts (atomic steps, a lease on `applying`). */
class MemoryStore {
  rows = new Map<string, SwitchRow>()
  clock = Date.parse('2026-12-01T10:00:00Z')
  seed(requestId: string, moduleId: string, action: 'enable' | 'disable') {
    this.rows.set(requestId, {
      requestId,
      moduleId,
      action,
      actorUserId: '22222222-2222-4222-8222-222222222222',
      submittedAt: new Date(this.clock),
      state: 'queued' as SwitchState,
      outcome: null,
      configError: null,
      appliedAt: null,
      finishedAt: null,
      notifiedAt: null,
      claimedAt: null,
    })
  }
  async listSwitches() {
    return [...this.rows.values()].map((r) => ({ ...r }))
  }
  async pendingSwitches() {
    return [...this.rows.values()].filter((r) => ['queued', 'succeeded', 'applying'].includes(r.state)).map((r) => ({ ...r }))
  }
  async updateSwitch(_db: unknown, requestId: string, patch: Partial<SwitchRow>) {
    const r = this.rows.get(requestId)
    if (!r) return false
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (r as unknown as Record<string, unknown>)[k] = v
    return true
  }
  async claimTransition(_db: unknown, requestId: string, from: readonly SwitchState[], to: SwitchState) {
    const r = this.rows.get(requestId)
    if (!r) return null
    const expired = to === 'applying' && r.state === 'applying' && (r.claimedAt === null || r.claimedAt.getTime() < this.clock - 120_000)
    if (!from.includes(r.state) && !expired) return null
    r.state = to
    r.claimedAt = new Date(this.clock)
    return { ...r }
  }
  async claimNotification(_db: unknown, requestId: string) {
    const r = this.rows.get(requestId)
    if (!r || r.notifiedAt !== null) return false
    r.notifiedAt = new Date(this.clock)
    return true
  }
}

describe('a council apply against a config file that cannot be read', () => {
  const R1 = '33333333-3333-4333-8333-333333333331'
  const customer = { setup_complete: true, org: { name: 'Beispiel e.V.', domain: 'example.org', logo_path: null }, modules: { votes: true, board: true } }
  const SCHEMA_INVALID = JSON.stringify({ ...customer, setup_complete: 'yes' })
  const request = (module: string): CouncilRequestRow => ({
    request_id: R1,
    kind: 'enable_module',
    module,
    state: 'succeeded',
    outcome: null,
    actor: '22222222-2222-4222-8222-222222222222',
    created_at: new Date(clock),
    finished_at: new Date(clock + 1000),
  })
  let ms: MemoryStore
  const run = (extra: Record<string, unknown> = {}) => {
    const councilWith: CouncilPort = { requests: async () => [request(module)], state: async () => platform }
    return runModuleSwitchPass(tenant, { council: () => councilWith, store: ms as unknown as ReconcilerStore, state, now: () => ms.clock, migrate: async () => ({ ok: true }), ...extra })
  }
  let module = 'votes'
  beforeEach(() => {
    ms = new MemoryStore()
    ms.clock = clock
  })

  it.each([
    ['not valid JSON', BROKEN],
    ['not valid against the schema', SCHEMA_INVALID],
  ])('a disable on a file that is %s leaves the file byte-identical and the request applying with its error', async (_label, content) => {
    module = 'votes'
    ms.seed(R1, 'votes', 'disable')
    writeFileSync(configPath, content)
    const out = await run()
    expect(readFileSync(configPath, 'utf-8')).toBe(content)
    expect(out).toMatchObject({ applied: 0 })
    const row = ms.rows.get(R1)!
    expect(row.state).toBe('applying')
    expect(row.configError).toBe(CONFIG_UNREADABLE_DEFERRAL)
    expect(row.notifiedAt).toBeNull()
  })

  it('an enable of a module the defaults already list as on is not reported applied on the fallback', async () => {
    module = 'votes'
    ms.seed(R1, 'votes', 'enable')
    writeFileSync(configPath, BROKEN)
    const out = await run()
    expect(readFileSync(configPath, 'utf-8')).toBe(BROKEN)
    expect(out.applied).toBe(0)
    expect(ms.rows.get(R1)!.state).toBe('applying')
  })

  it('applies once the file is repaired, keeping every other setting of the customer', async () => {
    module = 'votes'
    ms.seed(R1, 'votes', 'disable')
    writeFileSync(configPath, BROKEN)
    await run()
    writeFileSync(configPath, JSON.stringify(customer))
    ms.clock += 130_000 // the lease of the first claim has expired
    const out = await run()
    expect(out.applied).toBe(1)
    const row = ms.rows.get(R1)!
    expect(row.state).toBe('applied')
    expect(row.configError).toBeNull()
    const written = JSON.parse(readFileSync(configPath, 'utf-8'))
    expect(written.modules.votes).toBe(false)
    expect(written.org.name).toBe('Beispiel e.V.')
  })

  it('a missing file (a fresh install) is still created by an apply', async () => {
    module = 'votes'
    ms.seed(R1, 'votes', 'disable')
    const out = await run()
    expect(out.applied).toBe(1)
    expect(JSON.parse(readFileSync(configPath, 'utf-8')).modules.votes).toBe(false)
  })

  it('a file that breaks between the check and the write is deferred like any other: the stored reason names no path', async () => {
    module = 'votes'
    ms.seed(R1, 'votes', 'disable')
    writeFileSync(configPath, JSON.stringify(customer))
    const out = await run({
      writeConfig: () => {
        throw new ConfigUnreadableError(configPath)
      },
    })
    expect(out.applied).toBe(0)
    const row = ms.rows.get(R1)!
    expect(row.state).toBe('applying')
    expect(row.configError).toBe(CONFIG_UNREADABLE_DEFERRAL)
    expect(row.configError).not.toContain(configPath)
  })

  it('an enable deferred on a file that cannot be read keeps the module off and runs no pre-apply work until the file is repaired', async () => {
    module = 'votes'
    const hook = vi.fn(async () => undefined)
    registerPreApplyHook(hook)
    // boot on a readable file where the module is off and the platform holds it off
    writeFileSync(configPath, JSON.stringify({ ...customer, modules: { votes: false, board: true } }))
    platform = CATALOGUE.map((k) => (k === 'votes' ? st(k, 'disabled', true) : st(k)))
    await run()
    expect((readConfig(tenant).modules as Record<string, boolean>).votes).toBe(false)
    // the file breaks, the platform enables the module and the enable request has succeeded
    writeFileSync(configPath, BROKEN)
    platform = CATALOGUE.map((k) => (k === 'votes' ? st(k, 'enabled', true) : st(k)))
    ms.seed(R1, 'votes', 'enable')
    ms.clock += 70_000 // past the follow interval: the platform state is read again
    const out = await run()
    expect(out.applied).toBe(0)
    expect(readFileSync(configPath, 'utf-8')).toBe(BROKEN)
    expect(ms.rows.get(R1)!.state).toBe('applying')
    expect(hook).not.toHaveBeenCalled()
    // the module does not come back on from the fallback before its pre-apply work has run
    expect((readConfig(tenant).modules as Record<string, boolean>).votes).toBe(false)
    // repaired: the work runs before the write, the module comes back on and the hold is gone
    writeFileSync(configPath, JSON.stringify({ ...customer, modules: { votes: false, board: true } }))
    ms.clock += 130_000
    const again = await run()
    expect(again.applied).toBe(1)
    expect(hook).toHaveBeenCalledTimes(1)
    expect(ms.rows.get(R1)!.state).toBe('applied')
    expect(JSON.parse(readFileSync(configPath, 'utf-8')).modules.votes).toBe(true)
    expect((readConfig(tenant).modules as Record<string, boolean>).votes).toBe(true)
    expect(platformHeldOffModules(TENANT_ID)).not.toContain('votes')
  })

  it('the hold of a deferred enable is set before the lease of an earlier claim has expired', async () => {
    module = 'votes'
    ms.seed(R1, 'votes', 'enable')
    ms.rows.get(R1)!.state = 'applying' // claimed by a process that has since restarted
    ms.rows.get(R1)!.claimedAt = new Date(ms.clock)
    writeFileSync(configPath, BROKEN)
    await run()
    expect((readConfig(tenant).modules as Record<string, boolean>).votes).toBe(false)
  })

  it('the write itself refuses an unreadable file when the state check is not made', async () => {
    module = 'votes'
    ms.seed(R1, 'votes', 'disable')
    writeFileSync(configPath, BROKEN)
    const out = await run({ configState: () => 'ok' })
    expect(out.applied).toBe(0)
    expect(readFileSync(configPath, 'utf-8')).toBe(BROKEN)
    const row = ms.rows.get(R1)!
    expect(row.state).toBe('applying')
    expect(row.configError).toBe(CONFIG_UNREADABLE_DEFERRAL)
  })
})
