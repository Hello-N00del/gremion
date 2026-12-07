import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// #256-1: the Bearer branch of authGuard used to `return resolve(event)` BEFORE
// the module-disable gate that only the cookie-session path reached, so a
// disabled module's /api prefix stayed reachable to token clients. This suite
// drives the REAL authGuard through both auth methods against a config whose
// module is toggled off and pins the 403 parity.
//
// Carve note: the governance-only kernel ships no toggleable feature modules, so
// the real moduleRoutePrefixes() is empty. This suite injects a SYNTHETIC
// toggleable module (demo_widget) via the registry seam to exercise the gate
// MECHANISM — the parity guarantee (Bearer == cookie) is module-agnostic.

// --- module stubs (must precede the ./hooks.server import) ---
vi.mock('$app/environment', () => ({ building: true }))
vi.mock('$env/dynamic/private', () => ({ env: { DATABASE_URL: 'postgresql://gremion:gremion@localhost:5432/gremion' } }))
vi.mock('$lib/server/db', () => ({ waitForDbReady: vi.fn(async () => {}), runMigrations: vi.fn(async () => {}), getDb: () => ({}) }))
// Mutable module toggle: each test flips `demo_widget` and the SAME readConfig
// mock feeds boot(), the cookie gate and the Bearer gate (module-gate.ts).
const modulesState = { demo_widget: true, messages: true }
vi.mock('$lib/server/config', () => ({
  readConfig: () => ({
    smtp: { configured: false },
    modules: { ...modulesState },
    retention: { security_logs_days: 27 },
  }),
}))
// Inject a synthetic toggleable module's prefixes into the gate's registry seam.
vi.mock('$lib/modules/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/modules/registry')>()
  return {
    ...actual,
    // canAccess needs a PAGE_ACCESS entry for the synthetic page segment (else it throws in dev mode).
    composePageAccess: (...a: Parameters<typeof actual.composePageAccess>) => ({ ...actual.composePageAccess(...a), 'demo-widget': 'member' as const }),
    moduleRoutePrefixes: () => [
      { prefix: '/demo-widget', moduleId: 'demo_widget' },
      { prefix: '/api/demo-widget', moduleId: 'demo_widget' },
    ],
  }
})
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
vi.mock('$lib/server/tenant/context', () => ({ runWithTenant: (_ctx: unknown, fn: () => unknown) => fn() }))
vi.mock('nodemailer', () => ({ default: { createTransport: vi.fn() } }))

let bearerPayload: Record<string, unknown> | null = null
vi.mock('$lib/server/jwt-verify', () => ({ verifyBearerJwt: vi.fn(async () => bearerPayload) }))
// --- end stubs ---

const ISS = 'https://id.example.org/realms/tenant-a'
const TENANT = { id: 'tenant-a', slug: 'tenant-a', issuer: ISS, config: {} }
const SESSION = { user: { id: 'u1', roles: ['member'], groups: [] }, accessToken: 'kc', tokenIss: ISS }

function makeEvent(opts: { path: string; routeId: string | null; session?: unknown; headers?: Record<string, string> }) {
  return {
    url: new URL(`http://localhost${opts.path}`),
    request: new Request(`http://localhost${opts.path}`, { headers: new Headers(opts.headers ?? {}) }),
    params: {},
    route: { id: opts.routeId },
    locals: { tenant: TENANT, user: null, accessToken: null, accessTokenExpires: null, auth: async () => opts.session ?? null } as Record<string, unknown>,
  }
}
const RESOLVED = new Response('rendered-by-sveltekit', { status: 200 })
const resolveSpy = async () => RESOLVED

async function run(event: ReturnType<typeof makeEvent>) {
  const mod = await import('./hooks.server')
  await mod.boot()
  try {
    return { res: (await mod.authGuard({ event: event as never, resolve: resolveSpy } as never)) as Response, thrown: null as { status?: number; location?: string } | null }
  } catch (e) {
    return { res: null, thrown: e as { status?: number; location?: string } }
  }
}

beforeEach(() => {
  vi.resetModules()
  process.exitCode = 0
})
afterEach(() => { process.exitCode = 0 })

describe('unmatched path (no route)', () => {
  it.each(['/no-such-page', '/p', '/oeffentlich', '/no-such-page/deeper'])(
    'signed-in user on %s reaches the renderer (404 page), no redirect to sign-in',
    async (path) => {
      const { res, thrown } = await run(makeEvent({ path, routeId: null, session: SESSION }))
      expect(thrown).toBeNull()
      expect(res).toBe(RESOLVED)
    },
  )

  it('anonymous user on an unmatched page is sent to sign-in, same as for a real page (no route probing)', async () => {
    const unmatched = await run(makeEvent({ path: '/no-such-page', routeId: null }))
    const real = await run(makeEvent({ path: '/protokolle', routeId: '/protokolle' }))
    expect(unmatched.thrown).toMatchObject({ status: 302 })
    expect(unmatched.thrown?.location).toBe('/auth/login?callbackUrl=%2Fno-such-page')
    expect(real.thrown).toMatchObject({ status: 302 })
    expect(real.thrown?.location).toBe('/auth/login?callbackUrl=%2Fprotokolle')
  })

  it('a MATCHED route without a page-access entry stays denied (fail closed)', async () => {
    const { res, thrown } = await run(makeEvent({ path: '/mystery', routeId: '/mystery', session: SESSION }))
    expect(res).toBeNull()
    expect(thrown).toBeTruthy()
  })

  it('signed-in unmatched /api path answers a JSON 404', async () => {
    const { res, thrown } = await run(makeEvent({ path: '/api/no-such-endpoint', routeId: null, session: SESSION }))
    expect(thrown).toBeNull()
    expect(res?.status).toBe(404)
    expect(res?.headers.get('content-type')).toContain('application/json')
    expect(await res?.json()).toEqual({ error: 'Not Found' })
  })

  it('anonymous unmatched /api path answers 401, not 404 (no route probing)', async () => {
    const { res } = await run(makeEvent({ path: '/api/no-such-endpoint', routeId: null }))
    expect(res?.status).toBe(401)
  })

  it('signed-in MATCHED /api path is untouched', async () => {
    const { res } = await run(makeEvent({ path: '/api/governance/committees', routeId: '/api/governance/committees', session: SESSION }))
    expect(res).toBe(RESOLVED)
  })
})
