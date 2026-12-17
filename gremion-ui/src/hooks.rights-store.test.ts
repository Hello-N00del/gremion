/**
 * User management (U5): the rights request store is open around authGuard, and the token is read when it is asked for.
 */
import { describe, it, expect, vi } from 'vitest'

// ── Module stubs (must precede the hooks.server import) ──────────────────────
vi.mock('$app/environment', () => ({ building: true }))
vi.mock('$env/dynamic/private', () => ({ env: { DATABASE_URL: 'postgresql://gremion:gremion@localhost:5432/gremion' } }))
vi.mock('$lib/server/db', () => ({ waitForDbReady: vi.fn(async () => {}), runMigrations: vi.fn(async () => {}), getDb: () => ({}) }))
vi.mock('$lib/server/config', () => ({ readConfig: () => ({ smtp: { configured: false }, modules: { finance: true }, retention: { security_logs_days: 27 } }) }))
vi.mock('$lib/server/calendar/notification-scheduler', () => ({ startNotificationScheduler: vi.fn() }))
vi.mock('$lib/server/calendar/caldav-sync', () => ({ startCalDavSyncWorker: vi.fn() }))
vi.mock('$lib/server/governance/provisioning/worker', () => ({ startProvisioningWorker: vi.fn() }))
vi.mock('$lib/server/audit-db', () => ({ verifyAuditChain: vi.fn(async () => ({ ok: true })) }))
vi.mock('./auth', () => ({ handle: async ({ event, resolve }: { event: unknown; resolve: (e: unknown) => unknown }) => resolve(event) }))
vi.mock('$lib/server/jwt-verify', () => ({ verifyBearerJwt: vi.fn(async () => null) }))
vi.mock('$lib/server/tenant/control-migrations', () => ({ runControlMigrations: vi.fn(async () => {}) }))
vi.mock('$lib/server/tenant/registry', () => ({
  resolveTenantBySlug: vi.fn(async () => ({ id: 'default', slug: 'default', issuer: 'https://kc/realms/gremion-test' })),
  listActiveTenants: vi.fn(async () => [{ id: 'tid-1', slug: 'default', status: 'active' }]),
  startTenantMigrationRun: vi.fn(async () => 'run-1'),
  finishTenantMigrationRun: vi.fn(async () => {}),
}))
vi.mock('$lib/server/tenant/context', () => ({ runWithTenant: (_ctx: unknown, fn: () => unknown) => fn(), getTenantOrNull: () => null }))
vi.mock('nodemailer', () => ({ default: { createTransport: vi.fn() } }))
vi.mock('$lib/server/events/newsletter-audit-consumer', () => ({ startNewsletterAuditConsumer: vi.fn() }))
// ── end stubs ─────────────────────────────────────────────────────────────────


import { rightsRequestHandle } from './hooks.server'
import { getRequestStore } from '$lib/rights/request-store'

describe('rightsRequestHandle', () => {
  it('opens the request store around the rest of the chain; the token is the one the guard sets later, in the same request', async () => {
    const locals: Record<string, unknown> = { accessToken: null }
    let seen: { accessToken: string | null } | undefined
    const resolve = vi.fn(async () => {
      // what authGuard does after the store is open: the session (or Bearer) token lands on locals
      locals.accessToken = 'session-token'
      seen = getRequestStore()
      return new Response('ok')
    })
    expect(getRequestStore()).toBeUndefined()
    const res = await rightsRequestHandle({ event: { locals } as never, resolve } as never)
    expect(await res.text()).toBe('ok')
    expect(seen?.accessToken).toBe('session-token')
    expect(getRequestStore()).toBeUndefined()
  })

  it('two requests in flight do not share a store', async () => {
    const stores: unknown[] = []
    const run = (token: string) =>
      rightsRequestHandle({ event: { locals: { accessToken: token } } as never, resolve: async () => { await Promise.resolve(); stores.push(getRequestStore()); return new Response(token) } } as never)
    const [a, b] = await Promise.all([run('a'), run('b')])
    expect([await a.text(), await b.text()]).toEqual(['a', 'b'])
    expect(stores[0]).not.toBe(stores[1])
    expect((stores[0] as { accessToken: string }).accessToken).not.toBe((stores[1] as { accessToken: string }).accessToken)
  })

  it('stands before authGuard in the handle sequence, behind the session handle', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(process.cwd() + '/src/hooks.server.ts', 'utf8')
    const seq = src.slice(src.indexOf('export const handle = sequence('))
    const idx = (n: string) => seq.indexOf(n + ',')
    expect(idx('rightsRequestHandle')).toBeGreaterThan(idx('authHandleUnlessExempt'))
    expect(idx('rightsRequestHandle')).toBeLessThan(idx('authGuard'))
  })
})
