import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'

vi.mock('$env/dynamic/private', () => ({ env: { CONFIG_PATH: '/tmp/test-config.json' } }))
vi.mock('$lib/server/tenant/context', () => ({ requireTenant: () => ({ id: 'cust-1', configPath: '/tmp/test-config.json' }) }))
vi.mock('fs', () => {
  const existsSync = vi.fn()
  const readFileSync = vi.fn()
  const writeFileSync = vi.fn()
  const renameSync = vi.fn()
  return { existsSync, readFileSync, writeFileSync, renameSync, default: { existsSync, readFileSync, writeFileSync, renameSync } }
})

const mockFs = vi.mocked(fs)
const TENANT = { id: 'cust-1', configPath: '/tmp/test-config.json' }
/** 'board' is held off by the platform record, 'calendar' is an active module: both default to on. */
const HELD = 'board'
const ACTIVE = 'calendar'

type FileCase = { name: string; arrange: () => void; state: 'missing' | 'unreadable' }
const CASES: FileCase[] = [
  { name: 'a missing file', state: 'missing', arrange: () => mockFs.existsSync.mockReturnValue(false) },
  {
    name: 'a corrupt file',
    state: 'unreadable',
    arrange: () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue('{ "modules": { "board": false, ')
    },
  },
  {
    name: 'a schema-invalid file',
    state: 'unreadable',
    arrange: () => {
      mockFs.existsSync.mockReturnValue(true)
      mockFs.readFileSync.mockReturnValue(JSON.stringify({ setup_complete: 'yes', modules: { board: false } }))
    },
  },
]

describe('readConfig with a file that cannot be read', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  for (const c of CASES) {
    describe(`with ${c.name}`, () => {
      it('reads a module the platform holds off as off, and an active module as on', async () => {
        c.arrange()
        const { rememberPlatformHeld } = await import('./module-switch/platform-held')
        rememberPlatformHeld(TENANT.id, HELD, true)
        const { readConfig } = await import('./config')
        const config = readConfig(TENANT)
        expect(config.modules[HELD]).toBe(false)
        expect(config.modules[ACTIVE]).toBe(true)
      })

      it('does not take the app down: it still returns a complete config', async () => {
        c.arrange()
        const { readConfig } = await import('./config')
        const config = readConfig(TENANT)
        expect(config.setup_complete).toBe(false)
        expect(config.backups.retention_days).toBe(30)
      })

      it('another customer is not held by this customer record', async () => {
        c.arrange()
        const { rememberPlatformHeld } = await import('./module-switch/platform-held')
        rememberPlatformHeld('cust-2', HELD, true)
        const { readConfig } = await import('./config')
        expect(readConfig(TENANT).modules[HELD]).toBe(true)
      })

      it('reports the state of the file, and a held-off module is not on', async () => {
        c.arrange()
        const { rememberPlatformHeld } = await import('./module-switch/platform-held')
        rememberPlatformHeld(TENANT.id, HELD, true)
        const { readConfigWithState } = await import('./config')
        const read = readConfigWithState(TENANT)
        expect(read.state).toBe(c.state)
        expect(read.config.modules[HELD]).toBe(false)
      })
    })
  }

  it('a readable file is untouched: a stored on stays on, whatever the platform-held map says', async () => {
    mockFs.existsSync.mockReturnValue(true)
    mockFs.readFileSync.mockReturnValue(JSON.stringify({ modules: { board: true, calendar: false } }))
    const { rememberPlatformHeld } = await import('./module-switch/platform-held')
    rememberPlatformHeld(TENANT.id, HELD, true)
    const { readConfigWithState } = await import('./config')
    const read = readConfigWithState(TENANT)
    expect(read.state).toBe('ok')
    // the reconciler reads this value to see that the platform's hold is not yet in the file
    expect(read.config.modules.board).toBe(true)
    expect(read.config.modules.calendar).toBe(false)
  })

  it('a fresh install without a file and without any hold works: modules are the defaults', async () => {
    mockFs.existsSync.mockReturnValue(false)
    const { readConfig } = await import('./config')
    const config = readConfig(TENANT)
    expect(config.modules[HELD]).toBe(true)
    expect(config.modules[ACTIVE]).toBe(true)
  })
})
