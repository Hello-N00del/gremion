// @vitest-environment node
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'

// TASK-044-b: PATCH /api/settings never widens level 1 (the platform enablement). A modules entry set true while
// the platform has not enabled the module for the customer answers 409 with the German reason and writes nothing;
// false is always allowed; with the platform state unreadable any true entry answers 503 and writes nothing.

const { mockReadConfig, mockWriteConfig, privateEnv } = vi.hoisted(() => ({
  mockReadConfig: vi.fn(),
  mockWriteConfig: vi.fn(),
  privateEnv: {} as Record<string, string | undefined>,
}))

vi.mock('$lib/server/config', () => ({ readConfig: mockReadConfig, writeConfig: mockWriteConfig }))
vi.mock('$env/dynamic/private', () => ({ env: privateEnv }))
vi.mock('$lib/server/tenant/context', () => ({ getTenant: () => ({ id: 'tenant-1' }) }))
vi.mock('$lib/auth', () => ({ hasRole: () => true, Role: { ITAdmin: 'it-admin', Member: 'member' } }))

import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _setLevel1ReaderForTests } from '$lib/server/module-level1'

const baseConfig = {
  setup_complete: true,
  org: { name: 'TestOrg', domain: 'example.org', logo_path: null },
  smtp: { configured: true, host: 'smtp.example.org', port: 587, from_address: 'noreply@example.org', from_name: 'Test' },
  modules: { files: true, messages: true, calendar: true, board: false, votes: true, elections: false },
  elections: { tracked_uuids: [] },
}

async function patch(body: unknown) {
  const { PATCH } = await import('./+server')
  const request = new Request('http://localhost', { method: 'PATCH', body: JSON.stringify(body) })
  // @ts-expect-error partial event
  return PATCH({ request, locals: { auth: async () => ({ user: { roles: ['it-admin'] } }) } })
}

function enforce(read: () => Promise<ReadonlySet<string>>) {
  privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = 'postgresql://reader@db.example.org:5432/platform'
  const spy = vi.fn(read)
  _setLevel1ReaderForTests(spy)
  return spy
}

/**
 * The config lives in a REAL file: the route's readConfig and writeConfig are backed by it, so the hash of the
 * file's bytes before and after is the post-condition of "nothing written" (a write through writeConfig changes it).
 */
let dir = ''
let file = ''
const fileHash = () => createHash('sha256').update(readFileSync(file)).digest('hex')

describe('PATCH /api/settings: level 1', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL
    _setLevel1ReaderForTests(null)
    dir = mkdtempSync(join(tmpdir(), 'settings-level1-'))
    file = join(dir, 'config.json')
    writeFileSync(file, JSON.stringify(baseConfig, null, 2))
    mockReadConfig.mockImplementation(() => JSON.parse(readFileSync(file, 'utf8')))
    mockWriteConfig.mockImplementation((update: { modules?: Record<string, boolean> }) => {
      const next = JSON.parse(readFileSync(file, 'utf8'))
      next.modules = { ...next.modules, ...update.modules }
      writeFileSync(file, JSON.stringify(next, null, 2))
      return next
    })
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('a modules entry set true while level 1 is off -> 409 with the German reason, nothing written', async () => {
    enforce(async () => new Set(['calendar', 'files', 'messaging']))
    const before = fileHash()
    const res = await patch({ modules: { board: true } })
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body).toMatchObject({ success: false, error: 'Modul ist vom Plattform-Betreiber nicht freigeschaltet', modules: ['board'] })
    expect(mockWriteConfig).not.toHaveBeenCalled()
    expect(fileHash()).toBe(before)
  })

  it('refuses the whole request when one entry of several is off at level 1 (other fields are not written either)', async () => {
    enforce(async () => new Set(['calendar']))
    const res = await patch({ org: { name: 'Other' }, modules: { calendar: true, board: true } })
    expect(res.status).toBe(409)
    expect(mockWriteConfig).not.toHaveBeenCalled()
  })

  it('true for a module level 1 enables is written; false is always allowed, whatever level 1 says', async () => {
    enforce(async () => new Set(['calendar']))
    const before = fileHash()
    expect((await patch({ modules: { calendar: true, votes: false } })).status).toBe(200)
    expect(mockWriteConfig).toHaveBeenCalledTimes(1)
    expect(fileHash()).not.toBe(before) // the file hash does move when the route writes (the check can fail)
    expect((await patch({ modules: { board: false, files: false } })).status).toBe(200)
    expect(mockWriteConfig).toHaveBeenCalledTimes(2)
  })

  it('level 1 unreadable with a true entry -> 503 with Retry-After, nothing written', async () => {
    enforce(async () => {
      throw new Error('down')
    })
    const before = fileHash()
    const res = await patch({ modules: { calendar: true } })
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('30')
    expect(await res.json()).toMatchObject({ success: false, code: 'MODULE_STATE_UNAVAILABLE' })
    expect(mockWriteConfig).not.toHaveBeenCalled()
    expect(fileHash()).toBe(before)
  })

  it('level 1 unreadable with only false entries (or none) -> allowed, the platform is not even asked', async () => {
    const spy = enforce(async () => {
      throw new Error('down')
    })
    expect((await patch({ modules: { calendar: false } })).status).toBe(200)
    expect((await patch({ org: { name: 'X' } })).status).toBe(200)
    expect(spy).not.toHaveBeenCalled()
  })

  it('without the platform URL the route behaves as before (level 2 only)', async () => {
    const spy = vi.fn(async () => new Set<string>())
    _setLevel1ReaderForTests(spy)
    expect((await patch({ modules: { board: true } })).status).toBe(200)
    expect(spy).not.toHaveBeenCalled()
  })
})
