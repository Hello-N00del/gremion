// retry-on-timeout.ts — events that meet a slow database wait in a queue for their customer and are
// retried in the background (issue 190).
//
// One consumer serves every customer and takes one message at a time, so the caller never waits for
// a retry. Only the affected customer is held back, and its events keep their order.

import { TenantProbeTimeoutError } from './tenant-store.js'

/** The waits between the tries of one event; the last one repeats without a last attempt. */
const RETRY_DELAYS_MS = [1_000, 5_000, 15_000, 60_000]

/**
 * The code of a slow database: the check's deadline, a connection that did not open in time, or a
 * lock that was not granted in time. Undefined for every other error. The code is what the retry
 * warning names; an error message may hold a connection string.
 */
function slowDatabaseCode(err: unknown): string | undefined {
  if (err instanceof TenantProbeTimeoutError) return err.code
  const code = (err as { code?: unknown } | null | undefined)?.code
  return code === 'CONNECT_TIMEOUT' || code === '55P03' ? code : undefined
}

/** A wait that does not keep the process alive. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref()
  })
}

/**
 * Deliver events through `work`, in order per tenant. A tenant without a queue gets one inline try,
 * and every error but a slow database is thrown to the caller. On a slow database the event goes into
 * a queue for its tenant; while that queue exists, later events are appended without being tried.
 * Once `isStopped` is true the queues are dropped.
 */
export function createTenantRetry<E extends { eventId: string }>(
  work: (tenantId: string, event: E) => Promise<void>,
  isStopped: () => boolean,
): (tenantId: string, event: E) => Promise<void> {
  const queues = new Map<string, E[]>()

  async function drain(tenantId: string, queue: E[], cause: string): Promise<void> {
    // Failed tries of the oldest event. The one that opened the queue has had its inline try.
    let failed = 1
    // No await between finding the queue empty and removing it, so no event is left behind.
    while (queue.length > 0 && !isStopped()) {
      const event = queue[0]!
      if (failed > 0) {
        await sleep(RETRY_DELAYS_MS[Math.min(failed, RETRY_DELAYS_MS.length) - 1]!)
        if (isStopped()) break
        console.warn(
          `[org-unit-consumer] slow database for tenant "${tenantId}" (${cause}): retry ${failed}, ${queue.length} event(s) queued`,
        )
      }
      try {
        await work(tenantId, event)
      } catch (err) {
        const code = slowDatabaseCode(err)
        if (code !== undefined) {
          cause = code
          failed += 1
          continue
        }
        console.error(`[org-unit-consumer] event ${event.eventId} failed and is dropped:`, err)
      }
      queue.shift()
      failed = 0
    }
    queues.delete(tenantId)
  }

  return async (tenantId, event) => {
    // Looking up the queue and appending are one synchronous step.
    const waiting = queues.get(tenantId)
    if (waiting !== undefined) {
      waiting.push(event)
      return
    }
    try {
      await work(tenantId, event)
    } catch (err) {
      const code = slowDatabaseCode(err)
      if (code === undefined) throw err
      const queue = [event]
      queues.set(tenantId, queue)
      void drain(tenantId, queue, code).catch((loopErr: unknown) => {
        queues.delete(tenantId)
        console.error(`[org-unit-consumer] retry loop for tenant "${tenantId}" ended:`, loopErr)
      })
    }
  }
}
