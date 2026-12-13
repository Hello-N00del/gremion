// @vitest-environment node
//
// A save of the shared colour on a config file that cannot be read is refused with an error the person sees,
// and the file stays as it is. The real config module runs against a real file (only the environment, the
// tenant and the role check are doubles), so the bytes before and after are the post-condition.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const envMock: { CONFIG_PATH: string } = vi.hoisted(() => ({ CONFIG_PATH: '' }))

vi.mock('$env/dynamic/private', () => ({ env: envMock }))
vi.mock('$lib/server/tenant/context', () => ({
  requireTenant: () => ({ id: 'default', configPath: envMock.CONFIG_PATH }),
  getTenant: () => ({ id: 'default', configPath: envMock.CONFIG_PATH }),
}))
vi.mock('$lib/auth', () => ({ hasRole: () => true, Role: { Guest: 'guest', ITAdmin: 'it-admin' } }))

import { PATCH } from './+server'

const BROKEN = '{ "calendar": { "shared_event_color": "#112233", '
const SCHEMA_INVALID = JSON.stringify({ setup_complete: 'yes', org: { name: 'Beispiel e.V.', domain: 'example.org', logo_path: null } })

let dir = ''
let file = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'calendar-shared-unreadable-'))
  file = join(dir, 'config.json')
  envMock.CONFIG_PATH = file
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const patch = (body: unknown) =>
  PATCH({
    request: new Request('http://localhost/api/calendar/settings/shared', { method: 'PATCH', body: JSON.stringify(body) }),
    locals: { auth: async () => ({ user: { id: 'u1', roles: ['it-admin'] } }) },
  } as unknown as Parameters<typeof PATCH>[0])

describe('PATCH /api/calendar/settings/shared on a config file that cannot be read', () => {
  it.each([
    ['not valid JSON', BROKEN],
    ['not valid against the schema', SCHEMA_INVALID],
  ])('is refused with an error the person sees, and the file stays byte-identical (%s)', async (_label, content) => {
    writeFileSync(file, content)
    const res = await patch({ sharedEventColor: '#445566' })
    expect(res.status).toBe(409)
    const out = (await res.json()) as { success: boolean; code: string; error: string }
    expect(out.success).toBe(false)
    expect(out.code).toBe('CONFIG_UNREADABLE')
    expect(out.error).toMatch(/Konfigurationsdatei/)
    expect(readFileSync(file, 'utf-8')).toBe(content)
  })

  it('still saves on a readable file', async () => {
    writeFileSync(file, JSON.stringify({ setup_complete: true, org: { name: 'Beispiel e.V.', domain: 'example.org', logo_path: null } }))
    const res = await patch({ sharedEventColor: '#445566' })
    expect(res.status).toBe(200)
    expect(JSON.parse(readFileSync(file, 'utf-8')).calendar.shared_event_color).toBe('#445566')
  })
})
