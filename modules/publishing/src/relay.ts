// services/newsletter/src/relay.ts
//
// Relay: delivers the per-tenant outbox to the app's audit intake, one HTTP call per row
// (packages/ports/src/http-audit-publisher.ts says the rules).
//
// The relay is stateless: index.ts calls runRelayPass() for each tenant about every 30 seconds.

import type { SendAuditRow } from '@gremion/ports/http-audit-publisher'
import { noopTracer, type TracerPort } from '@gremion/ports/tracer'
import type { Sql } from './tenant-store.js'
import { drainOutbox } from './outbox.js'

export interface RelayOptions {
  /** Max rows to drain per pass (default 50). */
  limit?: number
  /** Each row sent is wrapped in a 'newsletter.relay.publish' span. Defaults to noopTracer. */
  tracer?: TracerPort
}

/**
 * Run one relay pass for a tenant: every due row of its outbox, oldest first, to `send`.
 *
 * @param sql       postgres-js Sql bound to the tenant DB.
 * @param tenantId  The tenant's id: the app selects the customer by it.
 * @param send      The sender (httpAuditPublisher in production).
 */
export async function runRelayPass(
  sql: Sql,
  tenantId: string,
  send: SendAuditRow,
  opts: RelayOptions = {},
): Promise<{ ok: number; failed: number }> {
  const tracer = opts.tracer ?? noopTracer
  return drainOutbox(
    sql,
    async (row, timeoutMs) => {
      const span = tracer.startSpan('newsletter.relay.publish', { eventType: row.event_type, tenant: tenantId })
      const answer = await send(tenantId, row, timeoutMs)
      span.end(answer.delivery === 'delivered' ? undefined : new Error(answer.status))
      return answer
    },
    opts.limit,
  )
}
