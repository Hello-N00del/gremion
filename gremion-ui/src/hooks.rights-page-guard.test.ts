import { describe, it, expect, vi, beforeEach } from 'vitest'
import { vendorRoleFacts, type Facts } from '@gremion/rights'

// User management (U5): the REAL authGuard meets the page guard. A committee admin whose only realm role is guest opens the
// page of THEIR committee once the roster is in the kernel, is sent to the sign-in page for another committee's, and the
// old gate alone decides while the roster is still in the app tables. Revert the page guard in authGuard to the bare segment
// check and the first case goes RED. The rights core is real; the facts and the rollout flags are stood in.

// --- module stubs (as hooks.module-gate.test.ts; must precede the ./hooks.server import) ---
vi.mock('$app/environment', () => ({ building: true }))
vi.mock('$env/dynamic/private', () => ({ env: { DATABASE_URL: 'postgresql://gremion:gremion@localhost:5432/gremion' } }))
vi.mock('$lib/server/db', () => ({ waitForDbReady: vi.fn(async () => {}), runMigrations: vi.fn(async () => {}), getDb: () => ({}) }))
vi.mock('$lib/server/config', () => ({ readConfig: () => ({ smtp: { configured: false }, modules: { board: true }, retention: { security_logs_days: 27 } }) }))
vi.mock('$lib/server/governance/provisioning/worker', () => ({ startProvisioningWorker: vi.fn() }))
vi.mock('$lib/server/audit-db', () => ({ verifyAuditChain: vi.fn(async () => ({ ok: true })) }))
vi.mock('./auth', () => ({ handle: async ({ event, resolve }: { event: unknown; resolve: (e: unknown) => unknown }) => resolve(event) }))
vi.mock('$lib/server/tenant/control-migrations', () => ({ runControlMigrations: vi.fn(async () => {}) }))
vi.mock('$lib/server/tenant/registry', () => ({
  resolveTenantBySlug: vi.fn(async () => ({ id: 'default', slug: 'default', issuer: 'https://kc/realms/gremion-test' })),
  listActiveTenants: vi.fn(async () => [{ id: 'tid-1', slug: 'default', status: 'active' }]),
  startTenantMigrationRun: vi.fn(async () => 'run-1'),
  finishTenantMigrationRun: vi.fn(async () => {}),
}))
vi.mock('$lib/server/tenant/context', () => ({ runWithTenant: (_ctx: unknown, fn: () => unknown) => fn(), getTenant: () => ({ id: 'tenant-a' }) }))
vi.mock('nodemailer', () => ({ default: { createTransport: vi.fn() } }))
vi.mock('$lib/server/jwt-verify', () => ({ verifyBearerJwt: vi.fn(async () => null) }))

const h = vi.hoisted(() => ({ source: 'app', facts: new Map<string, unknown>(), logged: [] as Record<string, unknown>[] }))
vi.mock('$lib/server/rollout', () => ({
  getRollout: async (key: string) => (key === 'roster.source' ? h.source : 'shadow'),
  withRolloutMemo: <T,>(fn: () => Promise<T>) => fn(),
}))
vi.mock('$lib/rights/load', () => ({
  loadFacts: async (user: { id: string }) => h.facts.get(user.id) ?? { ...floor() },
}))
vi.mock('$lib/rights/shadow', () => ({
  shadowLog: async (e: Record<string, unknown>) => void h.logged.push(e),
  reportOnce: () => {},
}))
// --- end stubs ---

const ISS = 'https://id.example.org/realms/tenant-a'
const TENANT = { id: 'tenant-a', slug: 'tenant-a', issuer: ISS, config: {} }
const A = '0192f3e0-1a2b-7c3d-8e4f-00000000000a'
const B = '0192f3e0-1a2b-7c3d-8e4f-00000000000b'
const BODY_A = '0192f3e0-1a2b-7c3d-8e4f-0000000000a1'
const BODY_B = '0192f3e0-1a2b-7c3d-8e4f-0000000000b1'

function floor(): Facts {
  return { grants: [], unitBody: new Map(), verwaltungBodyId: null, roles: new Map(), now: new Date(), disabledModules: new Set(), votingUnits: new Set(), officeUnits: new Set(), accountActive: false }
}
const adminOfA = (): Facts => ({
  ...floor(), accountActive: true, unitBody: new Map([[A, BODY_A], [B, BODY_B]]), roles: vendorRoleFacts(),
  grants: [{ kind: 'role', roleKey: 'body_admin', bodyId: BODY_A, resourceId: A, validFrom: new Date(Date.now() - 86_400_000), validUntil: null, state: 'active' }],
})

function committeeEvent(unit: string, roles: string[], userId: string) {
  const path = `/members/committees/${unit}`
  return {
    url: new URL(`http://localhost${path}`),
    request: new Request(`http://localhost${path}`),
    params: { id: unit },
    route: { id: '/members/committees/[id]' },
    locals: { tenant: TENANT, user: null, accessToken: null, accessTokenExpires: null, auth: async () => ({ user: { id: userId, roles, groups: [] }, accessToken: 'kc', tokenIss: ISS }) } as Record<string, unknown>,
  }
}
const RESOLVED = new Response('resolved', { status: 200 })
const resolveSpy = async () => RESOLVED

beforeEach(() => {
  vi.resetModules()
  process.exitCode = 0
  h.source = 'app'
  h.facts.clear()
  h.logged.length = 0
  h.facts.set('admin-a', adminOfA())
})

describe('authGuard and the page guard', () => {
  it('roster in the kernel: a committee admin with only the guest role opens their own committee page', async () => {
    h.source = 'kernel'
    const mod = await import('./hooks.server'); await mod.boot()
    const res = (await mod.authGuard({ event: committeeEvent(A, ['guest'], 'admin-a') as never, resolve: resolveSpy } as never)) as Response
    expect(res.status).toBe(200)
    expect(h.logged.some((e) => e.tag === 'legacy_or_can')).toBe(true)
  }, 30_000)

  it("roster in the kernel: the same admin is sent to the sign-in page for another committee's page", async () => {
    h.source = 'kernel'
    const mod = await import('./hooks.server'); await mod.boot()
    const path = `/members/committees/${B}`
    await expect(mod.authGuard({ event: committeeEvent(B, ['guest'], 'admin-a') as never, resolve: resolveSpy } as never)).rejects.toMatchObject({
      status: 302,
      location: `/auth/login?error=forbidden&callbackUrl=${encodeURIComponent(path)}`,
    })
  })

  it('roster in the app tables: the old gate decides alone, so the same admin is turned away and a plain member is not', async () => {
    const mod = await import('./hooks.server'); await mod.boot()
    await expect(mod.authGuard({ event: committeeEvent(A, ['guest'], 'admin-a') as never, resolve: resolveSpy } as never)).rejects.toMatchObject({ status: 302 })
    const res = (await mod.authGuard({ event: committeeEvent(A, ['member'], 'someone') as never, resolve: resolveSpy } as never)) as Response
    expect(res.status).toBe(200)
    expect(h.logged).toEqual([])
  })
})
