// A repeated revoke of an admin grant (user management) brings the realm roles AND the sessions in line. The projection of the first call takes the
// role away and then ends the sessions; if only that last step fails, a plain projection sees nothing to remove, so the repeat has to ask for the
// sessions to be ended. Real flow and real projection; the model reads and Keycloak are stood in for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectionKc } from '$lib/server/roster/realm-projection'

const h = vi.hoisted(() => ({
  grantKey: 'it_admin',
  customerWide: true,
  audited: [] as { field: string; result: string }[],
}))
const PERSON = '00000000-0000-7000-8000-000000000001'
const GRANT = '00000000-0000-7000-8000-000000000002'
const SUBJECT = '00000000-0000-7000-8000-000000000003'

vi.mock('$lib/server/roster/kernel-read', () => ({
  kernelRead: async () => ({ idp_subject: '00000000-0000-7000-8000-000000000003', account_state: 'active', admin_roles: [], placed: false }),
}))
vi.mock('$lib/server/roster/ids', async (original) => ({ ...(await original<object>()), rosterRead: async () => [] }))
vi.mock('./scope', () => ({
  ROLE_KEY: /^[a-z0-9_]+$/,
  authorise: async () => null,
  locateUnit: async () => ({ scope: null, row: null }),
  locateGrant: async (id: string) => ({
    scope: 'customer',
    row: { grantId: id, bodyId: 'b', personId: '00000000-0000-7000-8000-000000000001', kind: 'role', key: h.grantKey, appUnitId: null, state: 'revoked', source: 'admin', validFrom: '2026-01-01T00:00:00.000Z', validUntil: null },
  }),
  reachFor: async () => ({ customerWide: h.customerWide, units: h.customerWide ? [] : ['u'] }),
  scopeIdOf: async () => 'administration',
}))
vi.mock('./audit', () => ({
  customerScopeId: async () => 'administration',
  audit: async (a: { field: string; result: string }) => {
    h.audited.push({ field: a.field, result: a.result })
    return true
  },
}))
vi.mock('./people', () => ({ noGaps: () => ({}), handleWarnings: () => [], peopleOf: async () => new Map(), personByHandle: async () => ({ personId: '00000000-0000-7000-8000-000000000001' }) }))
// the write of a revoke-all that finds nothing open (an earlier call closed it all), and what follows it
vi.mock('./flow', () => ({
  appRefusal: vi.fn(),
  deny: vi.fn(),
  refuse: vi.fn(),
  commit: async (a: { write: (kw: unknown, rights: () => unknown) => Promise<unknown>; after: (v: unknown) => Promise<{ warnings?: unknown[] }> }) => {
    const value = await a.write(undefined, () => ({ revokeAllAuthzGrants: async () => ({ grants: [], remainingDerived: [] }) }))
    return { ok: true, value, warnings: (await a.after(value)).warnings ?? [] }
  },
}))

import { portDeps, resetPortDepsForTest } from '$lib/server/roster/kernel-port'
import { projectAfterAdminChange, revokeAllFlow, revokeFlow } from './grants'

/** The person holds the it-admin realm role. `down`: ending sessions fails from the moment a role was removed. */
function directory() {
  const state = { down: true, removed: false, held: new Set(['it-admin']), logouts: 0 }
  const role = { id: 'r1', name: 'it-admin' }
  const roles = () => (state.held.has(role.name) ? [role] : [])
  const kc = {
    listRealmRoles: async () => [role],
    listUserRoles: async () => roles(),
    listDirectRealmRoles: async () => roles(),
    assignRoles: async () => undefined,
    removeRealmRoles: async () => {
      state.held.clear()
      state.removed = true
    },
    addRequiredActions: async () => undefined,
    hasOtpCredential: async () => true,
    logoutUser: async (subject: string) => {
      expect(subject).toBe(SUBJECT)
      if (state.down && state.removed) throw new Error('directory down')
      state.logouts += 1
    },
  } as unknown as ProjectionKc
  return { kc, state }
}

const entered = { actor: 'a', user: { id: 'a', loa: 2, authTime: 0 } } as never
let dir: ReturnType<typeof directory>

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  Object.assign(h, { grantKey: 'it_admin', customerWide: true, audited: [] })
  resetPortDepsForTest()
  dir = directory()
  portDeps.projection = { kc: dir.kc, mode: 'shadow', retryDelayMs: 0 }
  // the first call: the role is removed, ending the sessions afterwards keeps failing. Every case starts from that state, so the hook stops without it
  const first = await projectAfterAdminChange(PERSON)
  const told = (first.warnings ?? []).map((w) => `${w.code}:${w.detail}`).join()
  if (told !== 'projection_failed:sessions_not_ended' || dir.state.held.size !== 0) throw new Error(`the first call left another state: ${told || 'no warning'}, ${dir.state.held.size} role(s) held`)
  dir.state.logouts = 0
})
afterEach(() => {
  resetPortDepsForTest()
  vi.restoreAllMocks()
})

interface Answer {
  data: { alreadyClosed?: boolean; closed?: number }
  warnings?: { code: string; detail?: string }[]
}
const repeat = async (): Promise<Answer> => {
  const r = await revokeFlow('site', entered, {} as never, GRANT, { adminOnly: true })
  expect(r.status).toBe(200)
  return (await r.json()) as Answer
}
const repeatAll = async (): Promise<Answer> => {
  const r = await revokeAllFlow(entered, { handle: 'someone' })
  expect(r.status).toBe(200)
  return (await r.json()) as Answer
}

describe('a repeated revoke of a customer admin grant', () => {
  it('ends the sessions although no role is left to remove', async () => {
    dir.state.down = false
    const body = await repeat()
    expect(body.data.alreadyClosed).toBe(true)
    expect(body.warnings).toBeUndefined()
    expect(dir.state.logouts).toBe(1)
    expect(h.audited).toEqual([{ field: 'admin.revoke', result: 'ok' }])
  })

  it('says so when the sessions still cannot be ended', async () => {
    expect((await repeat()).warnings).toEqual([expect.objectContaining({ code: 'projection_failed', detail: 'sessions_not_ended' })])
    expect(h.audited).toEqual([{ field: 'admin.revoke', result: 'projection_failed' }])
  })

  it('of a committee admin grant ends no session: that grant has no realm role', async () => {
    dir.state.down = false
    h.grantKey = 'body_admin'
    expect((await repeat()).warnings).toBeUndefined()
    expect(dir.state.logouts).toBe(0)
  })
})

describe('a repeated revoke-all', () => {
  it('that closes nothing ends the sessions, and says so when it cannot', async () => {
    expect((await repeatAll()).warnings).toEqual([expect.objectContaining({ code: 'projection_failed', detail: 'sessions_not_ended' })])
    dir.state.down = false
    const body = await repeatAll()
    expect(body.data.closed).toBe(0)
    expect(body.warnings).toBeUndefined()
    expect(dir.state.logouts).toBe(1)
  })

  it('by a committee admin ends no session: a committee admin closes no customer admin grant', async () => {
    dir.state.down = false
    h.customerWide = false
    expect((await repeatAll()).warnings).toBeUndefined()
    expect(dir.state.logouts).toBe(0)
  })
})
