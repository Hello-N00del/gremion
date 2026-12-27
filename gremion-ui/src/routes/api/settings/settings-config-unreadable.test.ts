// @vitest-environment node
//
// A settings save on a config file that cannot be read is refused with a visible error and writes nothing.
// The real config module runs against a real file here (only the environment, the tenant and the role check
// are doubles), so the bytes of the file before and after are the post-condition.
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
vi.mock('$lib/auth', () => ({ hasRole: () => true, Role: { ITAdmin: 'it-admin', Member: 'member' } }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: vi.fn(async () => undefined) }))
// the shared rights check runs beside the old gate (shadow mode): nothing of it may reach a database in this file
vi.mock('$lib/server/rollout', () => ({ getRollout: async () => 'shadow' }))
vi.mock('$lib/rights/can', async (original) => ({ ...(await original<typeof import('$lib/rights/can')>()), canStrict: async () => false }))
vi.mock('$lib/rights/shadow', async (original) => ({ ...(await original<typeof import('$lib/rights/shadow')>()), shadowLog: async () => {} }))

const BROKEN = '{ "org": { "name": "Beispiel e.V.", '
const SCHEMA_INVALID = JSON.stringify({ setup_complete: 'yes', org: { name: 'Beispiel e.V.', domain: 'example.org', logo_path: null } })

let dir = ''
let file = ''
const locals = { user: { id: 'u1', roles: ['it-admin'], signInAt: Math.floor(Date.now() / 1000) }, auth: async () => ({ user: { id: 'u1', roles: ['it-admin'] } }) }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'settings-unreadable-'))
  file = join(dir, 'config.json')
  envMock.CONFIG_PATH = file
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const call = async (load: () => Promise<Record<string, unknown>>, method: 'PATCH' | 'POST', body: unknown) => {
  const handlers = await load()
  const request = new Request('http://localhost/api/settings', { method, body: JSON.stringify(body) })
  return (handlers[method] as (e: unknown) => Promise<Response>)({ request, locals })
}

const routes: Array<[string, () => Promise<Record<string, unknown>>, 'PATCH' | 'POST', unknown]> = [
  ['PATCH /api/settings', () => import('./+server'), 'PATCH', { org: { name: 'Neu' } }],
  ['PATCH /api/settings/loeschkonzept', () => import('./loeschkonzept/+server'), 'PATCH', { dpo_name: 'Beispiel' }],
  ['PATCH /api/settings/verarbeitungsverzeichnis', () => import('./verarbeitungsverzeichnis/+server'), 'PATCH', { overrides: {} }],
  ['POST /api/settings/reset', () => import('./reset/+server'), 'POST', { confirm: 'ZURÜCKSETZEN' }],
]

describe.each(routes)('%s on a config file that cannot be read', (_name, load, method, body) => {
  it.each([
    ['not valid JSON', BROKEN],
    ['not valid against the schema', SCHEMA_INVALID],
  ])('is refused with an error the person sees, and the file stays byte-identical (%s)', async (_label, content) => {
    writeFileSync(file, content)
    const res = await call(load, method, body)
    expect(res.status).toBe(409)
    const out = (await res.json()) as { success: boolean; code: string; error: string }
    expect(out.success).toBe(false)
    expect(out.code).toBe('CONFIG_UNREADABLE')
    expect(out.error).toMatch(/Konfigurationsdatei/)
    // the reader is the IT admin: only the operator can repair the host file
    expect(out.error).toMatch(/Betreiber/)
    expect(out.error).not.toMatch(/IT-Administration/)
    expect(readFileSync(file, 'utf-8')).toBe(content)
  })
})
