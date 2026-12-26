// How the calendar, content and newsletter services deliver the audit rows of their outbox to the app: one HTTP
// call per row to the app's intake (gremion-ui lib/server/events/leaf-audit.ts), authenticated with the service's
// own secret and naming the customer by id.
//
// The rules:
//   - the row keeps its own id on every send, so the app writes one entry however often it arrives;
//   - no database transaction is open while a call runs: read the due rows, post, then mark;
//   - 2xx: the row is delivered. 422: the app cannot write this row as it is; 413: the row is larger than the app
//     takes. Either way it is marked failed and tried again later, and the pass goes on. Anything else: the app
//     cannot take rows now; the pass of this customer ends and the row stays as it was;
//   - 5 seconds for a call, 20 seconds for the calls of one customer in one pass, one tick at a time, about every
//     30 seconds;
//   - no row is given up.
//
// A row's payload is sent to the app and written nowhere else: logs and the outbox's last_error hold the row's id,
// its type and the status only.

export type AuditLeaf = 'calendar' | 'content' | 'newsletter'

/** The columns of an outbox row that are sent. */
export interface AuditRow {
  readonly id: string
  readonly event_type: string
  readonly created_at: Date
  readonly payload: unknown
}

export interface AuditAnswer {
  readonly delivery: 'delivered' | 'refused' | 'unavailable'
  /** The HTTP status, or 'timeout' or 'network' when there was none. */
  readonly status: string
}

export type SendAuditRow = (tenantId: string, row: AuditRow, timeoutMs: number) => Promise<AuditAnswer>

/** The outbox of one customer. Each call is one short statement of its own. */
export interface AuditOutbox<Row extends AuditRow> {
  /** The rows to send now, oldest first. */
  due(): Promise<Row[]>
  delivered(id: string): Promise<unknown>
  refused(id: string, status: string): Promise<unknown>
  /** Removes delivered rows that are past their time; never a row that is not delivered. */
  sweep(): Promise<unknown>
}

const CALL_TIMEOUT_MS = 5_000
const PASS_BUDGET_MS = 20_000
const RELAY_INTERVAL_MS = 30_000

export interface HttpAuditPublisherOptions {
  leaf: AuditLeaf
  /** The app of the service's own colour (KERNEL_BASE_URL). */
  baseUrl: string
  /** The service's own internal secret. */
  secret: string
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch
}

export function httpAuditPublisher({ leaf, baseUrl, secret, fetchImpl }: HttpAuditPublisherOptions): SendAuditRow {
  const url = `${baseUrl.replace(/\/+$/, '')}/api/internal/leaf-audit/${leaf}`
  return async (tenantId, row, timeoutMs) => {
    let answer: AuditAnswer
    try {
      const res = await (fetchImpl ?? fetch)(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-internal-auth': secret, 'x-tenant-id': tenantId },
        body: JSON.stringify({
          id: row.id,
          event_type: row.event_type,
          created_at: row.created_at,
          payload: row.payload,
        }),
        // A redirect is not an answer of the intake: following one could end in a 200 that wrote nothing.
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      })
      void res.body?.cancel().catch(() => {})
      const delivery = res.ok ? 'delivered' : res.status === 422 || res.status === 413 ? 'refused' : 'unavailable'
      answer = { delivery, status: String(res.status) }
    } catch (err) {
      // The class of the failure only: a message may quote the request.
      const timedOut = (err as Error | null)?.name === 'TimeoutError'
      answer = { delivery: 'unavailable', status: timedOut ? 'timeout' : 'network' }
    }
    if (answer.delivery !== 'delivered') {
      console.warn(
        `[audit-relay] ${leaf}: row ${row.id} (${row.event_type}) of customer ${tenantId} was not taken: ${answer.status}`,
      )
    }
    return answer
  }
}

/** One pass over one customer's outbox. */
export async function deliverAuditRows<Row extends AuditRow>(
  outbox: AuditOutbox<Row>,
  send: (row: Row, timeoutMs: number) => Promise<AuditAnswer>,
  now: () => number = Date.now,
): Promise<{ ok: number; failed: number }> {
  // Before the calls, so that it happens in every pass, also in one that ends early.
  await outbox.sweep()
  const rows = await outbox.due()
  const started = now()
  let ok = 0
  let failed = 0
  for (const row of rows) {
    // No call that could not end within the pass.
    if (now() - started > PASS_BUDGET_MS - CALL_TIMEOUT_MS) break
    const answer = await send(row, CALL_TIMEOUT_MS)
    if (answer.delivery === 'unavailable') break
    if (answer.delivery === 'delivered') {
      await outbox.delivered(row.id)
      ok += 1
    } else {
      await outbox.refused(row.id, `HTTP ${answer.status}`)
      failed += 1
    }
  }
  return { ok, failed }
}

/**
 * Runs `tick` about every 30 seconds, never beside itself: a turn that falls into a running tick is left out.
 *
 * Each wait is drawn anew, from 5/6 to 7/6 of the interval. The app writes one entry of a customer at a time, over
 * all three services, so services that start together must not stay in step.
 */
export function startRelayLoop(tick: () => Promise<unknown>, intervalMs = RELAY_INTERVAL_MS): { stop(): void } {
  let running = false
  let timer: ReturnType<typeof setTimeout>
  const turn = () => {
    // The next turn first, so that `stop` also ends the loop while a tick runs.
    arm()
    if (running) return
    running = true
    void (async () => {
      try {
        await tick()
      } catch (err) {
        // The class and the code (a database's SQLSTATE) only: a message may quote a value.
        const { name, code } = (err ?? {}) as { name?: string; code?: unknown }
        const suffix = typeof code === 'string' ? ` ${code}` : ''
        console.error(`[audit-relay] tick failed: ${name ?? 'non-Error throw'}${suffix}`)
      } finally {
        running = false
      }
    })()
  }
  const arm = () => {
    timer = setTimeout(turn, intervalMs + (Math.random() - 0.5) * (intervalMs / 3))
    timer.unref?.()
  }
  arm()
  return { stop: () => clearTimeout(timer) }
}
