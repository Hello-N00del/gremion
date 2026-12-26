// services/content/src/index.ts
// Process entrypoint for the content leaf service. Boots:
//   1. HTTP server (with all Task-21 API routes + /healthz/tenants).
//   2. Per-tenant scheduler tick (gated on SCHEDULER_ENABLED, default true).
//   3. Audit relay: about every 30 s the outbox rows are delivered to the app over HTTP.
// Graceful shutdown (SIGTERM/SIGINT) stops all loops and the HTTP server.

import { randomUUID } from 'node:crypto'
import { createServer } from './http/server.js'
import { buildApiRoutes } from './http/routes.js'
import { buildAdminRoutes } from './http/admin-routes.js'
import { storeFor, storeForExisting, listTenants, closeAllPools } from './tenant-store.js'
import { createShutdown, resolveShutdownTimeoutMs } from './shutdown.js'
import { startScheduler, dispatchDueChannels, resetStuckDispatches } from './scheduler.js'
import { purgeSendTokensOlderThan90Days } from './store/index.js'
import { resolveInstagramCredentials } from './instagram/credentials.js'
import { resolveContentLinkBase } from './link-base.js'
import { createKernelClient, type KernelClient } from './kernel-client.js'
import { runRelayPass } from './relay.js'
import { runRelayTick } from './relay-tick.js'
import { drainInstagramPublishOps } from './instagram/drain.js'
import type { DispatchDeps } from './dispatch.js'
import type { TenantRef, Sql } from './tenant-store.js'
import { makeLogTracer, noopTracer, type TracerPort } from '@gremion/ports/tracer'
import { httpAuditPublisher, startRelayLoop } from '@gremion/ports/http-audit-publisher'
import type { ChannelTransport } from './dispatch.js'
import { runMigrateOnlyCli } from './migrate-only.js'

// CD leaf step (`node dist/index.js --migrate-only`): migrate every catalogued customer database and
// exit. Nothing below runs in this mode (the process exits here, and top-level await holds the rest of
// the module back): no HTTP server, no scheduler, no NATS client, no outbox relay.
if (process.argv.slice(2).includes('--migrate-only')) {
  process.exit(await runMigrateOnlyCli({ openStore: storeForExisting }))
}

/**
 * Production email ChannelTransport: thin adapter over the per-tenant kernel
 * send-mail callback. The leaf owns ZERO SMTP transport resolution — it POSTs
 * the rendered message and the kernel resolves the per-tenant transport + sends.
 */
function kernelEmailTransport(kernel: KernelClient): ChannelTransport {
  return {
    send: (msg) =>
      kernel.sendMail({
        to: msg.to ?? '',
        subject: msg.subject ?? '',
        html: msg.html ?? '',
      }).then((r) => ({ id: r.messageId })),
  }
}

const PORT = Number.parseInt(process.env.PORT ?? '8080', 10)
// 7s by default (compose's stop_grace_period is 10s, so a 10s timer raced the
// SIGKILL and the forced-exit log line lost). SHUTDOWN_TIMEOUT_MS overrides it —
// k8s gives this container 30s, compose gives it 10, and one constant cannot suit both.
const SHUTDOWN_TIMEOUT_MS = resolveShutdownTimeoutMs(process.env)

// Tenancy D1 HARDENING-3: this leaf sends NO hostname on its kernel callbacks,
// and holds none. `resolveApexDomain()` (which built `<slug>.<apexDomain>` from
// PUBLIC_BASE_URL) is deleted, and so is the `x-tenant-host` threading that
// briefly replaced it: the kernel selects a callback's tenant from the
// `x-tenant-id` this leaf already sends, authenticated by the same shared secret
// the callback route validates. That removed the one thing the SCHEDULER could
// not have — a host, with no inbound request to read it from — so a scheduled
// send no longer depends on some earlier request having taught this process a
// control-plane fact.
//
// PUBLIC_BASE_URL is still read below, for the boot log ONLY. The origin of the links in
// a mail is the sending tenant's own host, asked of the kernel at the start of every
// email send (KernelClient.linkBase): one boot-time value would link every customer's
// subscribers to one host.

async function main(): Promise<void> {
  const secret = process.env.INTERNAL_CONTENT_SECRET
  if (!secret) {
    console.warn('[content] INTERNAL_CONTENT_SECRET is unset — all guarded routes will 403')
  }

  // The kernel's mail callbacks (group resolve, send) check this secret. When it
  // is unset the client falls back to the content secret, which they refuse.
  if (!process.env.INTERNAL_NEWSLETTER_SECRET) {
    console.warn(
      '[content] INTERNAL_NEWSLETTER_SECRET is unset — the mail callbacks (resolve group, send mail) will 403',
    )
  }

  const kernelBaseUrl = process.env.KERNEL_BASE_URL ?? ''
  if (!kernelBaseUrl) {
    console.warn('[content] KERNEL_BASE_URL is unset — dispatch will fail at publish step')
  }

  // K5#8 / K5#33: the unsubscribe link base. No localhost default, and no boot-time value
  // in a mail any more: every email publish asks the kernel for the sending tenant's own
  // host and fails closed (publishChannel/dispatch check the answer) instead of mailing
  // dead links. PUBLIC_BASE_URL is only reported here, for the operator.
  const allowLoopbackLinks = process.env.CONTENT_ALLOW_LOOPBACK_LINKS === '1'
  const linkBase = resolveContentLinkBase(process.env)
  if (linkBase.usable) {
    console.log(
      `[content] PUBLIC_BASE_URL is ${linkBase.base} (informational only: each email publish uses the tenant host the kernel reports)`,
    )
  } else {
    console.warn(
      `[content] ${linkBase.reason} (informational only: each email publish uses the tenant host the kernel reports)`,
    )
  }

  // F3: TRACE_EXPORTER — 'log' activates logTracer; anything else → noopTracer.
  const traceExporter = process.env.TRACE_EXPORTER ?? 'log'
  function makeTracer(correlationId: string): TracerPort {
    return traceExporter === 'log' ? makeLogTracer(correlationId) : noopTracer
  }

  // ── API routes ───────────────────────────────────────────────────────────────
  const routes = buildApiRoutes(
    (tenant) => storeFor(tenant),
    {
      dispatchDeps: (tenant: TenantRef, sql: Sql, correlationId: string): DispatchDeps => {
        const kernel = createKernelClient({
          baseUrl: kernelBaseUrl,
          secret: secret ?? '',
          mailSecret: process.env.INTERNAL_NEWSLETTER_SECRET,
          tenant,
          correlationId,
        })
        // Production channels: email via kernel (Option B2). Portal + instagram
        // via kernel.portalPublish / dispatch internals. Channel transports are
        // NO-OP placeholders for portal/instagram (dispatch wires the real call).
        const portalTransport: ChannelTransport = { send: async () => ({ id: '' }) }
        const channels = new Map<'email' | 'portal' | 'instagram', ChannelTransport>([
          ['email', kernelEmailTransport(kernel)],
          ['portal', portalTransport],
          // Instagram disabled-by-default: not in channels map until credentials
          // are explicitly provisioned (activation is separately ticketed).
        ])
        return {
          sql,
          kernel,
          channels,
          allowLoopbackLinks,
          correlationId,
          tracer: makeTracer(correlationId),
        }
      },
    },
  )

  // ── Admin routes (secret-only, no tenant headers — tenant teardown) ─────────
  const adminRoutes = buildAdminRoutes({
    secret,
    pgUrl: process.env.CONTENT_PG_URL,
  })

  // ── HTTP server ──────────────────────────────────────────────────────────────
  const server = createServer({
    secret,
    routes,
    adminRoutes,
    healthz: {
      listTenants: () => listTenants(),
      storeFn: (tenant) => storeForExisting(tenant),
    },
  })

  server.listen(PORT, () => {
    console.log(`[content] listening on :${PORT}`)
  })

  // ── Scheduler ────────────────────────────────────────────────────────────────
  // Gated on SCHEDULER_ENABLED (default true).
  // Per-tenant work: resetStuck → dispatchDue → drainPublishOps → purgeTokens.
  // The scheduler, the relay tick and the healthz probe walk the leaf catalog and attach with
  // storeForExisting: they never claim a catalog row or create a database (only a request does, via
  // storeFor), so a customer whose row or database is gone is not brought back by a tick.
  const schedulerHandle = startScheduler({
    listTenants: () => listTenants(),
    work: {
      async resetStuck(tenant: TenantRef): Promise<void> {
        // K5#6: a whole-post dispatch that died mid-flight no longer pins its
        // post in 'sending' forever.
        await resetStuckDispatches(tenant, await storeForExisting(tenant))
      },
      async dispatchDue(tenant: TenantRef): Promise<void> {
        const sql = await storeForExisting(tenant)
        const { randomUUID } = await import('node:crypto')
        const corrId = randomUUID()
        const kernel = createKernelClient({
          baseUrl: kernelBaseUrl,
          secret: secret ?? '',
          mailSecret: process.env.INTERNAL_NEWSLETTER_SECRET,
          tenant,
          correlationId: corrId,
          // Tenancy D1 HARDENING-3: nothing host-shaped. This call site is the
          // reason the hardening exists — the scheduler has no inbound request,
          // so it could only ever have used a host some EARLIER request had
          // taught this process. It sends the tenant id, which it always has.
        })
        // A1: publish every DUE scheduled post_channel (email/portal), keyed off
        // content.post_channels — NOT content.posts.status. publishChannel advances
        // each channel's status. Instagram stays disabled-by-default until its
        // credentials are provisioned.
        await dispatchDueChannels(tenant, {
          sql,
          kernel,
          emailTransport: kernelEmailTransport(kernel),
          allowLoopbackLinks,
          instagramConfigured: resolveInstagramCredentials() != null,
          tracer: makeTracer(corrId),
        })
      },
      async drainPublishOps(tenant: TenantRef): Promise<void> {
        const sql = await storeForExisting(tenant)
        // Instagram drain (disabled-by-default — NotConfigured seam marks ops failed).
        await drainInstagramPublishOps(sql).catch((err) => {
          console.error(
            `[scheduler] IG drain failed (${tenant.slug}):`,
            err instanceof Error ? err.message : String(err),
          )
        })
      },
      async purgeTokens(tenant: TenantRef): Promise<void> {
        const sql = await storeForExisting(tenant)
        await purgeSendTokensOlderThan90Days(sql)
      },
    },
  })

  // ── Audit relay ──────────────────────────────────────────────────────────────
  // About every 30 s each customer's outbox rows are delivered to the app of this colour (KERNEL_BASE_URL), one call
  // per row, under the rules in packages/ports/src/http-audit-publisher.ts. No message bus is involved.
  const send = httpAuditPublisher({ leaf: 'content', baseUrl: kernelBaseUrl, secret: secret ?? '' })
  const relay = startRelayLoop(() =>
    runRelayTick({
      listTenants: () => listTenants(),
      storeFn: (tenant) => storeForExisting(tenant),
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
    name: 'content',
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
  console.error('[content] fatal boot error:', err)
  process.exit(1)
})
