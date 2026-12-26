// services/calendar/src/outbox.ts
//
// P0.3a transactional outbox for the calendar leaf.
//
// Design:
//  - enqueueOutbox() is called INSIDE the same transaction that changes state,
//    so the outbox row is co-committed (never a phantom publish, never a missed
//    publish on crash).
//  - drainOutbox() reads the due rows (status='pending', or 'failed' with
//    next_attempt_at <= now()), hands each to the sender and marks it in a
//    statement of its own. It holds no transaction and no row lock while a call
//    runs; two processes may send one row, and the app writes it once by its id.
//  - A refused row backs off, at most 5 minutes apart, and is never given up.
//  - A delivered row is removed 7 days after it was made. A row that is not
//    delivered is never removed.
//
// The caller supplies a postgres-js Sql instance bound to the tenant DB.
// `tx` in enqueueOutbox is the in-progress transaction (postgres-js tx object).

import type { Sql } from './tenant-store.ts'
import { deliverAuditRows, type AuditAnswer } from '@gremion/ports/http-audit-publisher'
import type { CalendarEvent } from '@gremion/ports/broker'

/** Shape of a row returned from the outbox query. */
export interface OutboxRow {
  id: string
  event_type: string
  payload: unknown
  correlation_id: string | null
  status: 'pending' | 'ok' | 'failed'
  attempts: number
  next_attempt_at: Date | null
  first_failed_at: Date | null
  last_error: string | null
  created_at: Date
}

/**
 * Enqueue an outbox row inside an existing postgres-js transaction.
 * Must be called within the same tx that transitions calendar state so the
 * outbox row is co-committed (atomic publish guarantee).
 *
 * @param tx          postgres-js transaction Sql (the value yielded by sql.begin())
 * @param eventType   Short CalendarEvent ('event.created' | 'event.updated' |
 *                    'event.deleted' | 'caldav.sync.failed') — never a full
 *                    subject (D-P1-7).
 * @param payload     Arbitrary JSON payload stored in the outbox.
 * @param correlationId  Optional correlation id (e.g. event id as string).
 */
export async function enqueueOutbox(
  tx: Sql,
  eventType: CalendarEvent,
  payload: unknown,
  correlationId: string | null = null,
): Promise<string> {
  const rows = await tx<{ id: string }[]>`
    INSERT INTO outbox (event_type, payload, correlation_id)
    VALUES (${eventType}, ${tx.json(payload as Parameters<typeof tx.json>[0])}, ${correlationId})
    RETURNING id
  `
  return rows[0]!.id
}

/**
 * The due rows of one pass, oldest first, read without a lock.
 *
 * A row is "due" when:
 *  - status = 'pending' (fresh, never attempted), OR
 *  - status = 'failed' AND next_attempt_at <= now().
 */
export async function fetchDueRows(sql: Sql, limit = 50): Promise<OutboxRow[]> {
  return sql<OutboxRow[]>`
    SELECT id, event_type, payload, correlation_id, status, attempts,
           next_attempt_at, first_failed_at, last_error, created_at
    FROM outbox
    WHERE status = 'pending'
       OR (status = 'failed' AND (next_attempt_at IS NULL OR next_attempt_at <= now()))
    ORDER BY created_at
    LIMIT ${limit}
  `
}

/**
 * Mark an outbox row as successfully published.
 * Clears all backoff / error fields (reset-on-recovery semantics).
 */
export async function markOutboxOk(sql: Sql, id: string): Promise<void> {
  await sql`
    UPDATE outbox SET
      status          = 'ok',
      last_error      = NULL,
      next_attempt_at = NULL,
      first_failed_at = NULL,
      attempts        = 0
    WHERE id = ${id}
  `
}

/**
 * Mark an outbox row as failed, increment attempts, and schedule the next try:
 * the capped exponential backoff of ledger.ts (P0.3a), at most 5 minutes. A
 * delivered row is left as it is: a failure that arrives late (the other colour
 * has delivered the row meanwhile) does not reset it.
 */
export async function markOutboxFailed(sql: Sql, id: string, error: string): Promise<void> {
  await sql`
    UPDATE outbox SET
      status          = 'failed',
      last_error      = ${error.slice(0, 2000)},
      attempts        = attempts + 1,
      next_attempt_at = now() + make_interval(
        secs => LEAST(300, 30 * power(2, LEAST(attempts + 1, 12))::int)),
      first_failed_at = COALESCE(first_failed_at, now())
    WHERE id = ${id} AND status <> 'ok'
  `
}

/** Removes the delivered rows made more than 7 days ago. A row that is not delivered stays. */
async function deleteDeliveredRows(sql: Sql): Promise<void> {
  await sql`DELETE FROM outbox WHERE status = 'ok' AND created_at < now() - interval '7 days'`
}

/**
 * One drain pass over a tenant's outbox: the sweep, then row after row to
 * `send`, under the limits of deliverAuditRows (@gremion/ports).
 *
 * Returns how many rows were delivered and how many were refused.
 */
export async function drainOutbox(
  sql: Sql,
  send: (row: OutboxRow, timeoutMs: number) => Promise<AuditAnswer>,
  limit = 50,
): Promise<{ ok: number; failed: number }> {
  return deliverAuditRows<OutboxRow>(
    {
      due: () => fetchDueRows(sql, limit),
      delivered: (id) => markOutboxOk(sql, id),
      refused: (id, status) => markOutboxFailed(sql, id, status),
      sweep: () => deleteDeliveredRows(sql),
    },
    send,
  )
}
