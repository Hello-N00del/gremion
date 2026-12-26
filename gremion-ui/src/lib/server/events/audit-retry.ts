// audit-retry.ts — an event for the audit log that meets a database which does not answer waits in a
// queue for its customer and is retried in the background.
//
// The consumers that use this serve every customer and take one message at a time. So the caller waits
// for the first try only, and at most FIRST_TRY_WAIT_MS. Only the affected customer is held back, and
// its events keep their order. The queue is the one the finance module uses for its mirror
// (modules/finance/src/retry-on-timeout.ts), with a wider list of errors that are retried.
//
// The queues live in memory and have no size limit: dropping an event would be a gap in the audit log.

import { isTransientDbStartupError } from '$lib/server/db'

/** The waits between the tries of one event; the last one repeats without a last attempt. */
const RETRY_DELAYS_MS = [1_000, 5_000, 15_000, 60_000]

/** How long the caller waits for the first try. The try itself goes on. */
const FIRST_TRY_WAIT_MS = 5_000

/** While one try keeps running it is reported after FIRST_TRY_WAIT_MS and then again after each of these. */
const STILL_RUNNING_EVERY_MS = 60_000

/**
 * Codes that are retried on top of the ones isTransientDbStartupError knows. That function also
 * decides at boot between waiting and exiting, so it is not widened here.
 */
const ALSO_RETRIED = new Set([
  '55P03', // lock not granted in time
  '57014', // statement cancelled, for example by a timeout
  '08P01', // protocol violation
  'CONNECTION_CLOSED',
  'CONNECTION_DESTROYED',
  'CONNECTION_ENDED',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
])

function errorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

function isRetryable(err: unknown): boolean {
  if (isTransientDbStartupError(err)) return true
  const code = errorCode(err)
  if (code === undefined) return false
  // Class 53: the server is out of connections, memory or disk.
  return ALSO_RETRIED.has(code) || /^53[0-9A-Z]{3}$/.test(code)
}

/** A timer that does not keep the process alive. Under jsdom a timer is a plain number. */
function startTimer(run: () => void, ms: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(run, ms)
  const handle = timer as { unref?: () => void }
  if (typeof handle.unref === 'function') handle.unref()
  return timer
}

/**
 * Calls `report` with the seconds passed while something is still running. The returned function ends it.
 * A report that throws is ignored: it runs in a timer, where nothing could catch it.
 */
export function reportWhileRunning(report: (seconds: number) => void): () => void {
  let passed = FIRST_TRY_WAIT_MS
  const tick = (): void => {
    timer = startTimer(tick, STILL_RUNNING_EVERY_MS)
    try {
      report(passed / 1000)
    } catch {
      // The write itself goes on, and the next report comes in a minute.
    }
    passed += STILL_RUNNING_EVERY_MS
  }
  let timer = startTimer(tick, FIRST_TRY_WAIT_MS)
  return () => clearTimeout(timer)
}

/**
 * Deliver events through `work`, in order per customer. `work` is tried again after a database that
 * does not answer, so it has to be safe to run twice for one event. Any other error is logged and the
 * event is dropped.
 *
 * The returned function never rejects. It resolves when the first try has settled, after
 * FIRST_TRY_WAIT_MS at the latest, and at once while the customer already has a queue.
 */
export function createAuditRetry<E extends { eventId: string }>(
  label: string,
  work: (tenantId: string, event: E) => Promise<void>,
): (tenantId: string, event: E) => Promise<void> {
  const queues = new Map<string, E[]>()

  async function drain(tenantId: string, queue: E[], firstTrySettled: () => void): Promise<void> {
    // Failed tries of the oldest event.
    let failed = 0
    // No await between finding the queue empty and removing it, so no event is left behind.
    while (queue.length > 0) {
      const event = queue[0]!
      try {
        // One try at a time. It is never given up on, so a hanging query is not run a second time
        // beside itself in the customer's small pool.
        const stopReports = reportWhileRunning((seconds) =>
          console.warn(
            `[${label}] a write for tenant "${tenantId}" is still running after ${seconds} s, ${queue.length} event(s) queued`,
          ),
        )
        try {
          await work(tenantId, event)
        } finally {
          stopReports()
          firstTrySettled()
        }
      } catch (err) {
        if (isRetryable(err)) {
          failed += 1
          const wait = RETRY_DELAYS_MS[Math.min(failed, RETRY_DELAYS_MS.length) - 1]!
          // The code or the name, not the message: a message may hold a connection string.
          console.warn(
            `[${label}] database not answering for tenant "${tenantId}" (${errorCode(err) ?? (err as Error).name}): retry ${failed} in ${wait / 1000} s, ${queue.length} event(s) queued`,
          )
          await new Promise<void>((resolve) => startTimer(resolve, wait))
          continue
        }
        console.error(`[${label}] event ${event.eventId} failed and is dropped:`, err)
      }
      queue.shift()
      failed = 0
    }
    queues.delete(tenantId)
  }

  return (tenantId, event) => {
    // Looking up the queue and appending or creating it are one synchronous step.
    const waiting = queues.get(tenantId)
    if (waiting !== undefined) {
      waiting.push(event)
      return Promise.resolve()
    }
    const queue = [event]
    queues.set(tenantId, queue)

    return new Promise<void>((resolve) => {
      const timer = startTimer(release, FIRST_TRY_WAIT_MS)
      function release(): void {
        clearTimeout(timer)
        resolve()
      }
      void drain(tenantId, queue, release).catch((loopErr: unknown) => {
        // A queue that nothing drains would hold every later event of this customer.
        if (queues.get(tenantId) === queue) queues.delete(tenantId)
        console.error(
          `[${label}] retry loop for tenant "${tenantId}" ended, ${queue.length} event(s) not written:`,
          loopErr,
        )
        release()
      })
    })
  }
}
