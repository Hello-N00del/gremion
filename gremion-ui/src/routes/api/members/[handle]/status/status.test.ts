// @vitest-environment node
// The status route while the roster is still in the app (roster.source = 'app'): the old rules decide, exactly as before; the answers are
// JSON `{ success: false, error }` instead of a thrown error. The kernel path is status.rights.test.ts.
import { beforeEach, it, expect, vi } from 'vitest'

const kc = {
  updateUser: vi.fn(async () => {}),
  getUser: vi.fn(async (_id: string) => ({ username: 'anna.berger' })),
  listUserRoles: vi.fn(async (_id: string) => [{ id: 'r', name: 'member' }] as { id: string; name: string }[]),
  logoutUser: vi.fn(async () => {}),
}
const audits: { userId: string; field: string; newValue: string }[] = []
const kernelCalls = vi.hoisted(() => ({ n: [] as string[] }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClient: () => kc }))
vi.mock('$lib/server/members/resolve-handle', () => ({
  resolveHandle: vi.fn(async (h: string) =>
    h === 'anna.berger' ? 'uuid-anna' : h === 'it.boss' ? 'uuid-it' : h === 'service-account-gremion' ? 'uuid-sa' : h === 'me' ? 'u1' : null,
  ),
}))
// the flags: the roster is in the app, the rights mode is shadow; nothing here reaches a database
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/rollout', () => ({ getRollout: async (k: string) => (k === 'roster.source' ? 'app' : 'shadow'), getRolloutFresh: async (k: string) => (k === 'roster.source' ? 'app' : 'shadow') }))
vi.mock('$lib/rights/can', async (original) => ({ ...(await original<typeof import('$lib/rights/can')>()), canStrict: async () => false }))
vi.mock('$lib/rights/shadow', async (original) => ({ ...(await original<typeof import('$lib/rights/shadow')>()), shadowLog: async () => {} }))
// the kernel model: any touch in app mode is a failure of this file
vi.mock('$lib/rights/load', () => ({ loadFacts: async () => { kernelCalls.n.push('loadFacts'); throw new Error('touched') }, readAdministrationBodyId: async () => { kernelCalls.n.push('readAdministrationBodyId'); return null } }))
vi.mock('$lib/server/roster/ids', () => ({ personIdOf: async () => { kernelCalls.n.push('personIdOf'); return null } }))
vi.mock('$lib/server/roster/kernel-read', () => ({ kernelRead: async () => { kernelCalls.n.push('kernelRead'); return null } }))
vi.mock('$lib/server/roster/system-writer', async (original) => ({ ...(await original<typeof import('$lib/server/roster/system-writer')>()), kernelWrite: async () => { kernelCalls.n.push('kernelWrite') } }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: async (e: { userId: string; field: string; newValue: string }) => void audits.push(e) }))

import { PATCH } from './+server'

// Auth is read via locals.auth() and gated on the council-admin role (which admits the it-admin by the hierarchy).
const eventFor = (roles: string[], body: unknown, handle = 'anna.berger') => ({
  params: { handle },
  request: new Request('http://x', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  locals: { auth: async () => ({ user: { id: 'u1', roles } }) },
})
const status = async (ev: unknown) => (await PATCH(ev as never)).status

beforeEach(() => {
  kernelCalls.n.length = 0
  audits.length = 0
  kc.updateUser.mockClear()
  kc.logoutUser.mockClear()
})

it('disables a member for a council-admin and writes one audit entry with ids only', async () => {
  const res = await PATCH(eventFor(['council-admin'], { enabled: false }) as never)
  expect(res.status).toBe(200)
  expect(kc.updateUser).toHaveBeenCalledWith('uuid-anna', { enabled: false })
  expect(audits).toEqual([{ userId: 'u1', field: 'member.status.disable', oldValue: null, newValue: '00000000-0000-0000-0000-000000000000:uuid-anna:ok' }])
  expect(audits[0]!.newValue).not.toContain('@')
})

it('allows it-admin (admits via role hierarchy) and audits an enable', async () => {
  const res = await PATCH(eventFor(['it-admin'], { enabled: true }) as never)
  expect(res.status).toBe(200)
  expect(kc.updateUser).toHaveBeenCalledWith('uuid-anna', { enabled: true })
  expect(audits.map((a) => a.field)).toEqual(['member.status.enable'])
})

it('403 for a plain member, as JSON { success: false, error }', async () => {
  const res = await PATCH(eventFor(['member'], { enabled: false }) as never)
  expect(res.status).toBe(403)
  expect(await res.json()).toMatchObject({ success: false, error: expect.any(String) })
  expect(kc.updateUser).not.toHaveBeenCalled()
})

it('403 when not signed in', async () => {
  const ev = {
    params: { handle: 'anna.berger' },
    request: new Request('http://x', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) }),
    locals: { auth: async () => null },
  }
  expect(await status(ev)).toBe(403)
})

it('404 when the handle does not resolve', async () => {
  expect(await status(eventFor(['council-admin'], { enabled: false }, 'nobody'))).toBe(404)
})

it('400 when enabled is not a boolean', async () => {
  expect(await status(eventFor(['council-admin'], { enabled: 'yes' }))).toBe(400)
})

it('403 when a council-admin targets an it-admin (rank), no update', async () => {
  kc.getUser.mockResolvedValueOnce({ username: 'it.boss' })
  kc.listUserRoles.mockResolvedValueOnce([{ id: 'r', name: 'it-admin' }])
  expect(await status(eventFor(['council-admin'], { enabled: false }, 'it.boss'))).toBe(403)
  expect(kc.updateUser).not.toHaveBeenCalled()
  expect(audits).toEqual([])
})

it('it-admin may target another it-admin', async () => {
  kc.getUser.mockResolvedValueOnce({ username: 'it.boss' })
  kc.listUserRoles.mockResolvedValueOnce([{ id: 'r', name: 'it-admin' }])
  expect(await status(eventFor(['it-admin'], { enabled: false }, 'it.boss'))).toBe(200)
})

it('403 for service accounts', async () => {
  kc.getUser.mockResolvedValueOnce({ username: 'service-account-gremion' })
  expect(await status(eventFor(['it-admin'], { enabled: false }, 'service-account-gremion'))).toBe(403)
  expect(kc.updateUser).not.toHaveBeenCalled()
})

it('403 on self-disable (a self change answers 403, as before)', async () => {
  expect(await status(eventFor(['it-admin'], { enabled: false }, 'me'))).toBe(403)
  expect(kc.updateUser).not.toHaveBeenCalled()
})

it('app mode reads and writes nothing of the kernel model itself: no person, no facts, no write, no logout, no projection', async () => {
  expect((await PATCH(eventFor(['council-admin'], { enabled: false }) as never)).status).toBe(200)
  expect((await PATCH(eventFor(['council-admin'], { enabled: true }) as never)).status).toBe(200)
  expect(kernelCalls.n).toEqual([])
  expect(kc.logoutUser).not.toHaveBeenCalled()
})
