// services/newsletter/src/index.ts
// Process entrypoint for the newsletter leaf service. Boots:
//   1. HTTP server (with all T9 API routes + /healthz/tenants).
//   2. Per-tenant scheduler tick (gated on SCHEDULER_ENABLED, default true).
//   3. Audit relay: about every 30 s the outbox rows are delivered to the app over HTTP.
// Graceful shutdown (SIGTERM/SIGINT) stops all loops and the HTTP server.

import { randomUUID } from 'node:crypto'
import { createServer } from './http/server.js'
import { buildApiRoutes } from './http/routes.js'
import { storeFor, storeForExisting, listTenants, closeAllPools } from './tenant-store.js'
import { startScheduler } from './scheduler.js'
import { dispatch, resolveLinkBase, logLinkBaseResolution, loopbackLinksAllowed } from './dispatch.js'
import { createShutdown, resolveShutdownTimeoutMs } from './shutdown.js'
import {
  resetStuckSending,
  getScheduledDueNewsletters,
  purgeSendTokensOlderThan90Days,
} from './store/index.js'
import { createKernelClient, type KernelClient } from './kernel-client.js'
import { runRelayPass } from './relay.js'
import { runRelayTick } from './relay-tick.js'
import type { MailTransport } from './dispatch.js'
import type { TenantRef, Sql } from './tenant-store.js'
import { makeLogTracer, noopTracer, type TracerPort } from '@gremion/ports/tracer'
import { httpAuditPublisher, startRelayLoop } from '@gremion/ports/http-audit-publisher'
import { runMigrateOnlyCli } from './migrate-only.js'

// CD leaf step (`node dist/index.js --migrate-only`): migrate every catalogued customer database and
// exit. Nothing below runs in this mode (the process exits here, and top-level await holds the rest of
// the module back): no HTTP server, no scheduler, no NATS client, no outbox relay.
if (process.argv.slice(2).includes('--migrate-only')) {
  process.exit(await runMigrateOnlyCli({ openStore: storeForExisting }))
}

/**
 * INTEGRATION-DELTA §1 (Option B2): production MailTransport is a thin adapter
 * over the per-tenant kernel send-mail callback. The leaf owns ZERO SMTP
 * transport resolution — it POSTs the rendered message and the kernel resolves
 * the per-tenant transport (SP-2) + per-tenant from-fields and sends. The
 * adapter just narrows the KernelClient.sendMail port to the MailTransport port
 * dispatch depends on.
 */
function kernelMailTransport(kernel: KernelClient): MailTransport {
  return {
    sendMail: (msg) => kernel.sendMail(msg),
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

async function main(): Promise<void> {
  const secret = process.env.INTERNAL_NEWSLETTER_SECRET
  if (!secret) {
    // Boot anyway (health probe is exempt); every guarded route will 403.
    console.warn('[newsletter] INTERNAL_NEWSLETTER_SECRET is unset — all guarded routes will 403')
  }

  const kernelBaseUrl = process.env.KERNEL_BASE_URL ?? ''
  if (!kernelBaseUrl) {
    console.warn('[newsletter] KERNEL_BASE_URL is unset — send dispatch will fail at render step')
  }

  // The link base is the public root every link in a rendered newsletter is
  // built from, including the UNSUBSCRIBE link. The per-call localhost defaults
  // this replaced meant an unconfigured leaf silently mailed localhost-rooted
  // links to real subscribers — broken for every recipient, with no signal
  // anywhere. (The literal is spelled out in test/origin.test.ts, which forbids
  // it appearing in this file at all.)
  //
  // It does NOT get the "boot anyway, warn loudly" treatment that
  // KERNEL_BASE_URL and INTERNAL_NEWSLETTER_SECRET get above: those degrade to a
  // 403 or a failed render INSIDE the deployment, whereas a bad link base
  // produces a plausible-looking unsubscribe link in mail that has already left
  // the building. Resolved ONCE at boot, FAILING CLOSED (#394 posture, same as
  // finance's requireRuntimePgUrl).
  //
  // ORIGIN ?? PUBLIC_BASE_URL, not ORIGIN alone: ORIGIN is declared in no
  // compose file, no k8s manifest and no .env.example, so requiring it would
  // fail closed on EVERY deployment — a crash-loop under `restart:
  // unless-stopped`, not a guard. PUBLIC_BASE_URL is provisioned to
  // newsletter-service in docker-compose.yml and k8s/base/newsletter/
  // configmap.yaml. That configmap's comment calls PUBLIC_BASE_URL "inert for
  // tenancy", which remains true and is a DIFFERENT concern: this leaf resolves
  // a tenant from the x-tenant-id it sends (Tenancy D1 HARDENING-3 below), never
  // from a host. Building an absolute link is not tenant selection.
  //
  // The value read here is INFORMATION ONLY. The base every link in a mail is built
  // from is the sending tenant's own host, which dispatch() asks the kernel for at
  // the start of every send (KernelClient.linkBase): one boot-time value would link
  // every customer's recipients to one host. So an unusable value here no longer
  // breaks a send; it is reported for the operator and nothing else reads it.
  const linkBase = resolveLinkBase(process.env, 'boot')
  const bootNote = '(boot value, informational only: each send uses the tenant host the kernel reports)'
  logLinkBaseResolution(linkBase, {
    error: (msg) => console.warn(`${msg} ${bootNote}`),
    warn: (msg) => console.warn(`${msg} ${bootNote}`),
    info: (msg) => console.log(`${msg} ${bootNote}`),
  })
  // BOOT CONTINUES on an unusable base. Both values this repo provisions (in
  // docker-compose.yml and k8s/base/newsletter/configmap.yaml) are loopback, so
  // failing the boot closed here would crash-loop the leaf on the DEPLOYED
  // configuration and take down every route that sends no mail at all. The
  // refusal belongs on the one operation a bad link base corrupts, and
  // dispatch() enforces it, on the kernel's answer, before a single recipient
  // is claimed.
  // The loopback override is the flag alone (NEWSLETTER_ALLOW_LOOPBACK_LINKS), not a function of the boot
  // value above: that one is informational, and the kernel's answer is what a send checks.
  const allowLoopbackLinks = loopbackLinksAllowed(process.env)

  // F3 (T16): TRACE_EXPORTER — 'log' activates logTracer (default for the leaf);
  // anything else (incl. 'none') falls back to the behaviorally-silent noopTracer.
  // A factory is used so each dispatch/relay pass gets a tracer bound to THAT
  // request's correlation id (not a shared singleton with a stale id).
  const traceExporter = process.env.TRACE_EXPORTER ?? 'log'
  function makeTracer(correlationId: string): TracerPort {
    return traceExporter === 'log' ? makeLogTracer(correlationId) : noopTracer
  }

  // ── SMTP transport (Option B2) ─────────────────────────────────────────────────
  // The leaf has NO SMTP env and NO leaf-local transport: every send goes through
  // the per-tenant kernel send-mail callback (see kernelMailTransport above). The
  // transport is built PER tenant alongside that tenant's kernel client so it
  // forwards the correct tenant headers; tests inject their own MailTransport.

  // ── API routes ───────────────────────────────────────────────────────────────
  // D-P1-1: pure node:http — no web framework.
  // sendDeps is the factory for dispatch dependencies used by the send route.
  const routes = buildApiRoutes(
    (tenant) => storeFor(tenant),
    {
      // F2 (T16): correlationId is now passed by the send route (read-or-minted
      // from the inbound x-correlation-id header) instead of a hard-coded 'send'.
      dispatchDeps: (tenant: TenantRef, sql: Sql, correlationId: string) => {
        const kernel = createKernelClient({
          baseUrl: kernelBaseUrl,
          secret: secret ?? '',
          tenant,
          correlationId,
        })
        return {
          sql,
          kernel,
          transport: kernelMailTransport(kernel),
          allowLoopbackLinks,
          correlationId,
          tracer: makeTracer(correlationId),
        }
      },
    },
  )

  // ── HTTP server ──────────────────────────────────────────────────────────────
  const server = createServer({
    secret,
    routes,
    healthz: {
      listTenants: () => listTenants(),
      storeFn: (tenant) => storeForExisting(tenant),
    },
  })

  server.listen(PORT, () => {
    console.log(`[newsletter] listening on :${PORT}`)
  })

  // ── Scheduler ────────────────────────────────────────────────────────────────
  // Gated on SCHEDULER_ENABLED (default true); §D.3 step-0 cutover hold.
  // Per-tenant work: resetStuck → dispatchDue → purgeTokens.
  // IMPORTANT: storeFor() returns a per-tenant pool — NEVER share across tenants.
  // The scheduler, the relay tick and the healthz probe walk the leaf catalog and attach with
  // storeForExisting: they never claim a catalog row or create a database (only a request does, via
  // storeFor), so a customer whose row or database is gone is not brought back by a tick.
  const schedulerHandle = startScheduler({
    listTenants: () => listTenants(),
    work: {
      async resetStuck(tenant: TenantRef): Promise<void> {
        const sql = await storeForExisting(tenant)
        const n = await resetStuckSending(sql, 30)
        if (n > 0) {
          console.info(`[scheduler] tenant ${tenant.slug}: reset ${n} stuck newsletters`)
        }
      },
      async dispatchDue(tenant: TenantRef): Promise<void> {
        const sql = await storeForExisting(tenant)
        const due = await getScheduledDueNewsletters(sql)
        for (const nl of due) {
          // Scheduler-initiated dispatches have no HTTP context — mint a fresh UUID.
          const { randomUUID } = await import('node:crypto')
          const corrId = randomUUID()
          const kernel = createKernelClient({
            baseUrl: kernelBaseUrl,
            secret: secret ?? '',
            tenant,
            correlationId: corrId,
            // Tenancy D1 HARDENING-3: nothing host-shaped. This call site is the
            // reason the hardening exists — the scheduler has no inbound request,
            // so it could only ever have used a host some EARLIER request had
            // taught this process. It sends the tenant id, which it always has.
          })
          await dispatch(tenant, nl.id, 'scheduler', {
            sql,
            kernel,
            transport: kernelMailTransport(kernel),
            allowLoopbackLinks,
            onlyIfDue: true,
            correlationId: corrId,
            tracer: makeTracer(corrId),
          }).catch((err) => {
            console.error(
              `[scheduler] dispatch failed newsletter #${nl.id} (${tenant.slug}):`,
              err instanceof Error ? err.message : String(err),
            )
          })
        }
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
  const send = httpAuditPublisher({ leaf: 'newsletter', baseUrl: kernelBaseUrl, secret: secret ?? '' })
  const relay = startRelayLoop(() =>
    runRelayTick({
      listTenants: () => listTenants(),
      storeFn: (tenant) => storeForExisting(tenant),
      pass: (sql, tenant) => runRelayPass(sql, tenant.id, send, { tracer: makeTracer(randomUUID()) }),
    }),
  )

  // ── Graceful shutdown ────────────────────────────────────────────────────────
  // The drain is AWAITED inside the helper, bounded by the forced-exit timer.
  // Round 3 issued the evicted-pool drain fire-and-forget here and exited from the
  // server.close callback on the next tick, so sql.end() never finished and the
  // pools died by the TCP reset the drain existed to prevent. closeAllPools()
  // ends the LIVE tenant pools too, not only the capacity-evicted ones.
  const shutdown = createShutdown({
    name: 'newsletter',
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
  console.error('[newsletter] fatal boot error:', err)
  process.exit(1)
})
