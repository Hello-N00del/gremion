// services/calendar/src/index.ts
// Process entrypoint for the calendar leaf service. Boots:
//   1. HTTP server (with all /api/v1/* routes + /healthz/tenants).
//   2. Per-tenant scheduler tick (CalDAV drain; gated on SCHEDULER_ENABLED,
//      default true — §D.3 step-0 cutover hold).
//   3. Audit relay: about every 30 s the outbox rows are delivered to the app over HTTP.
// Graceful shutdown (SIGTERM/SIGINT) stops all loops and the HTTP server.
//
// D6 (thin leaf): there is NO dispatch/mail pipeline here (that is the
// newsletter leaf's concern). CalDAV is direct (design §8). The one call to the
// app is the audit relay; kernel-client.ts stays an unused header seam.

import { randomUUID } from 'node:crypto'
import { createServer } from './http/server.js'
import { buildApiRoutes } from './http/routes.js'
import { storeFor, listTenants, closeAllPools } from './tenant-store.js'
import { createShutdown, resolveShutdownTimeoutMs } from './shutdown.js'
import { startScheduler } from './scheduler.js'
import { drainCaldavForTenant } from './caldav/tenant-drain.js'
import { runRelayPass } from './relay.js'
import { runRelayTick } from './relay-tick.js'
import type { TenantRef } from './tenant-store.js'
import { makeLogTracer, noopTracer, type TracerPort } from '@gremion/ports/tracer'
import { httpAuditPublisher, startRelayLoop } from '@gremion/ports/http-audit-publisher'
import { runMigrateOnlyCli } from './migrate-only.js'

// CD leaf step (`node dist/index.js --migrate-only`): answers the host's counts contract and exits; the
// module step migrates the customer databases (see migrate-only.ts). Nothing below runs in this mode (the
// process exits here, and top-level await holds the rest of the module back): no HTTP server, no
// scheduler, no NATS client, no outbox relay.
if (process.argv.slice(2).includes('--migrate-only')) {
  process.exit(await runMigrateOnlyCli())
}

const PORT = Number.parseInt(process.env.PORT ?? '8080', 10)
// 7s by default (compose's stop_grace_period is 10s, so a 10s timer raced the
// SIGKILL and the forced-exit log line lost). SHUTDOWN_TIMEOUT_MS overrides it —
// k8s gives this container 30s, compose gives it 10, and one constant cannot suit both.
const SHUTDOWN_TIMEOUT_MS = resolveShutdownTimeoutMs(process.env)

// Tenancy D1 HARDENING-3: there is nothing host-shaped in this leaf either.
// `resolveApexDomain()` is deleted, and no `x-tenant-host` threading replaced
// it: a kernel callback selects its tenant from `x-tenant-id`. The one call this
// leaf makes is the audit relay, which sends exactly that; nothing constructs
// kernel-client.ts in production.

async function main(): Promise<void> {
  // The customer databases are opened as the module's app role (GREMION_CALENDAR_PG_URL). Without it the leaf
  // would boot healthy and fail every request: refuse at boot, naming the variable (as the board leaf does).
  if (!process.env.GREMION_CALENDAR_PG_URL) {
    console.error('[calendar] GREMION_CALENDAR_PG_URL is unset: the module app role URL is required. Exiting.')
    return process.exit(1)
  }

  const secret = process.env.INTERNAL_CALENDAR_SECRET
  if (!secret) {
    // Boot anyway (health probe is exempt); every guarded route will 403.
    console.warn('[calendar] INTERNAL_CALENDAR_SECRET is unset — all guarded routes will 403')
  }

  const kernelBaseUrl = process.env.KERNEL_BASE_URL ?? ''
  if (!kernelBaseUrl) {
    console.warn('[calendar] KERNEL_BASE_URL is unset — audit rows stay in the outbox')
  }

  // TRACE_EXPORTER — 'log' activates logTracer (default for the leaf);
  // anything else (incl. 'none') falls back to the behaviorally-silent noopTracer.
  // A factory is used so each relay pass gets a tracer bound to THAT pass's
  // correlation id (not a shared singleton with a stale id).
  const traceExporter = process.env.TRACE_EXPORTER ?? 'log'
  function makeTracer(correlationId: string): TracerPort {
    return traceExporter === 'log' ? makeLogTracer(correlationId) : noopTracer
  }

  // ── API routes ───────────────────────────────────────────────────────────────
  // D-P1-1: pure node:http — no web framework.
  const routes = buildApiRoutes((tenant) => storeFor(tenant))

  // ── HTTP server ──────────────────────────────────────────────────────────────
  const server = createServer({
    secret,
    routes,
    healthz: {
      listTenants: () => listTenants(),
      storeFn: (tenant) => storeFor(tenant),
    },
  })

  server.listen(PORT, () => {
    console.log(`[calendar] listening on :${PORT}`)
  })

  // ── Scheduler (CalDAV drain) ──────────────────────────────────────────────────
  // Gated on SCHEDULER_ENABLED (default true); §D.3 step-0 cutover hold.
  // IMPORTANT: storeFor() returns a per-tenant pool — NEVER share across tenants.
  const schedulerHandle = startScheduler({
    listTenants: () => listTenants(),
    work: {
      async drainCaldav(tenant: TenantRef): Promise<{ succeeded: number; failed: number }> {
        const sql = await storeFor(tenant)
        // H06: per-tenant CalDAV target; refuses (pushes nothing) without one.
        return drainCaldavForTenant(sql, tenant)
      },
    },
  })

  // ── Audit relay ──────────────────────────────────────────────────────────────
  // About every 30 s each customer's outbox rows are delivered to the app of this colour (KERNEL_BASE_URL), one call
  // per row, under the rules in packages/ports/src/http-audit-publisher.ts. No message bus is involved.
  const send = httpAuditPublisher({ leaf: 'calendar', baseUrl: kernelBaseUrl, secret: secret ?? '' })
  const relay = startRelayLoop(() =>
    runRelayTick({
      listTenants: () => listTenants(),
      storeFn: (tenant) => storeFor(tenant),
      pass: (sql, tenant) => runRelayPass(sql, tenant.id, send, { tracer: makeTracer(randomUUID()) }),
    }),
  )

  // ── Graceful shutdown ────────────────────────────────────────────────────────
  // The drain is AWAITED inside the helper, bounded by the forced-exit timer.
  // This leaf never called the pool drain at all before R4: drainEvictedPools()
  // was exported and never invoked, and process.exit() never emits 'beforeExit',
  // so the store's drain-on-exit hook was structurally unreachable here.
  // closeAllPools() ends the LIVE tenant pools too, not only the evicted ones.
  const shutdown = createShutdown({
    name: 'calendar',
    server,
    drain: () => closeAllPools(),
    exit: (code) => process.exit(code),
    forceAfterMs: SHUTDOWN_TIMEOUT_MS,
    before: () => {
      schedulerHandle.stop()
      relay.stop()
    },
  })

  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

main().catch((err) => {
  console.error('[calendar] fatal boot error:', err)
  process.exit(1)
})
