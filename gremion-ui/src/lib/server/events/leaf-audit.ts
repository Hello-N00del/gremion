// The app's intake for the audit rows of the calendar, content and newsletter services. A service keeps one outbox row
// per change and posts it here (routes/api/internal/leaf-audit/[leaf]); one row becomes one entry of the customer's
// audit_log, however often it is posted.
//
// Answers: 200 = the entry is committed, now or before. 422 = this row cannot be written as it is; the sender goes on
// with its next row and tries this one again later. 503 = not now; the sender stops and tries again. No answer is 200
// before the entry is committed. A request over the app's size limit is answered 413 before it gets here
// (security/body-size-guard.ts); the sender treats that like 422.
//
// The entry: `field` names the service and the act; `new_value` is `<scope>:<ids>[:by_<origin>]:t<seconds>:<result>`
// (the form of members-admin/audit.ts, ids and codes only); `correlation_id` is the outbox row's id; `user_id` is the
// person's subject, or `<service>-service` with `by_<origin>` saying why no person is named. `created_at` is the time of
// writing, the `t` part the time of the change.
import { z } from 'zod'
import type { CalendarEvent, ContentEvent, NewsletterEvent } from '@gremion/ports/broker'
import { getDb } from '$lib/server/db'
import { reportWhileRunning } from '$lib/server/events/audit-retry'
import { auditValue, customerScopeId } from '$lib/server/members-admin/audit'

interface Kind {
  field: string
  result: string
  /** the payload keys that go into the entry: the changed object's id first. No other key is ever copied. */
  idKeys: readonly [string, ...string[]]
}

const kind = (field: string, result: string, ...idKeys: Kind['idKeys']): Kind => ({ field, result, idKeys })

// One entry per event type a service can queue: the compiler refuses a type that is missing here.
const KINDS: {
  calendar: Record<CalendarEvent, Kind>
  content: Record<ContentEvent, Kind>
  newsletter: Record<NewsletterEvent, Kind>
} = {
  calendar: {
    'event.created': kind('calendar.event.create', 'ok', 'eventDbId'),
    'event.updated': kind('calendar.event.update', 'ok', 'eventDbId'),
    'event.deleted': kind('calendar.event.delete', 'ok', 'eventDbId'),
    'caldav.sync.failed': kind('calendar.caldav.sync', 'failed', 'eventDbId'),
  },
  content: {
    'publish.succeeded': kind('content.publish', 'ok', 'postId'),
    'publish.failed': kind('content.publish', 'failed', 'postId'),
    'channel.email.sent': kind('content.channel.email', 'ok', 'postId'),
    'channel.portal.sent': kind('content.channel.portal', 'ok', 'postId', 'news_posts_id'),
    'channel.instagram.enqueued': kind('content.channel.instagram', 'queued', 'postId'),
  },
  newsletter: {
    'send.succeeded': kind('newsletter.send', 'ok', 'newsletterId'),
    'send.failed': kind('newsletter.send', 'failed', 'newsletterId'),
  },
}

export type Leaf = keyof typeof KINDS

const Row = z.object({
  id: z.guid(),
  event_type: z.string(),
  created_at: z.iso.datetime({ offset: true }),
  payload: z.record(z.string(), z.unknown()),
})
type Row = z.infer<typeof Row>

/** A lowercase uuid: the only form audit_log.user_id takes for a person (migration 0061). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const NUMBER = /^[0-9]{1,18}$/
const ORIGINS = new Map<unknown, string>([['scheduler', 'by_schedule'], ['system', 'by_system'], ['public', 'by_public']])

/** The duplicate guard (event_consumption) is purged after 7 days; an older row is also looked up in audit_log. */
const LOOK_BACK_AFTER_MS = 6 * 24 * 60 * 60 * 1000
/** An entry is made after its row, but by another database's clock: the look-up starts this long before the row. */
const CLOCK_MARGIN_MS = 24 * 60 * 60 * 1000

/**
 * The time limits of each statement of the write, and of the read of the scope before it (a transaction of its
 * own). The sender waits 5 seconds for an answer: the read has one statement that can wait, the write at most
 * three (guard, look-up of an old row, entry). A statement over a limit fails, the transaction keeps nothing and
 * the answer is 503. The limits do not end the wait for a connection, or a connection that is dead; the report of
 * takeLeafAuditRow covers those.
 */
const LOCK_LIMIT = '1000ms'
const STATEMENT_LIMIT = '1250ms'
const SCOPE_LIMITS = { lock: '500ms', statement: '1000ms' }

function idOf(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const id = String(value).toLowerCase()
  return UUID.test(id) || NUMBER.test(id) ? id : null
}

/**
 * The committee a calendar change is filed under: only when the payload lists the event's committees and there is exactly
 * one. A single `committeeId` may be the first of several and proves nothing.
 */
function oneCommittee(committeeIds: unknown): string | null {
  if (!Array.isArray(committeeIds) || committeeIds.length !== 1) return null
  const id = String(committeeIds[0]).toLowerCase()
  return UUID.test(id) ? id : null
}

async function write(leaf: Leaf, row: Row, { field, result, idKeys }: Kind): Promise<void> {
  const { payload } = row
  const rowId = row.id.toLowerCase()
  const changedAt = Date.parse(row.created_at)
  const actor = payload.actor
  const person = typeof actor === 'string' && UUID.test(actor) ? actor : null
  const [objectKey, ...otherKeys] = idKeys

  const scopeId = (leaf === 'calendar' ? oneCommittee(payload.committeeIds) : null) ?? (await customerScopeId(SCOPE_LIMITS))
  const newValue = auditValue({
    scopeId,
    parts: [
      idOf(payload[objectKey]) ?? 'x',
      ...otherKeys.flatMap((key) => idOf(payload[key]) ?? []),
      ...(person ? [] : [ORIGINS.get(actor) ?? 'by_unknown']),
      `t${Math.floor(changedAt / 1000)}`,
    ],
    result,
  })

  await getDb().begin(async (tx) => {
    // For this transaction only: the pooled connection serves the customer's other queries too.
    await tx`SELECT set_config('lock_timeout', ${LOCK_LIMIT}, true), set_config('statement_timeout', ${STATEMENT_LIMIT}, true)`
    const fresh = await tx`
      INSERT INTO event_consumption (consumer, event_id) VALUES (${`leaf-audit:${leaf}`}, ${rowId})
      ON CONFLICT (consumer, event_id) DO NOTHING RETURNING event_id`
    if (fresh.length === 0) return
    if (Date.now() - changedAt > LOOK_BACK_AFTER_MS) {
      // Bounded by the time the entry can have been made: the index (field, created_at) of migration 0024.
      const written = await tx`
        SELECT 1 AS one FROM audit_log
         WHERE field = ${field} AND created_at >= ${new Date(changedAt - CLOCK_MARGIN_MS)} AND correlation_id = ${rowId}
         LIMIT 1`
      if (written.length > 0) return
    }
    await tx`
      INSERT INTO audit_log (user_id, field, old_value, new_value, correlation_id)
      VALUES (${person ?? `${leaf}-service`}, ${field}, NULL, ${newValue}, ${rowId})`
  })
}

/**
 * The customers with a write in flight, over all three services. A database that does not answer then holds one
 * connection of the customer's small pool, not all of them, and a hanging write is never run a second time beside
 * itself. An entry leaves only when its write has ended.
 */
const writing = new Set<string>()

/** Takes one outbox row of `leaf` for the customer `customerId`, which must be the current tenant. */
export async function takeLeafAuditRow(leaf: Leaf, customerId: string, body: unknown): Promise<200 | 422 | 503> {
  const row = Row.safeParse(body)
  const kinds: Readonly<Record<string, Kind>> = KINDS[leaf]
  if (!row.success) {
    // The names of the fields that fail, from the schema above; never anything the sender put in them.
    const fields = [...new Set(row.error.issues.map((issue) => String(issue.path[0] ?? 'body')))].join(', ')
    console.warn(`[leaf-audit] ${leaf}: a row was refused, it cannot be read (${fields})`)
    return 422
  }
  if (!Object.hasOwn(kinds, row.data.event_type)) {
    // The id is a checked uuid; the type is free text.
    console.warn(`[leaf-audit] ${leaf}: row ${row.data.id.toLowerCase()} was refused, its type is unknown`)
    return 422
  }
  if (writing.has(customerId)) return 503
  writing.add(customerId)
  // Meanwhile every other row of this customer is answered 503 without a line in the log: say what holds them up.
  const stopReports = reportWhileRunning((seconds) =>
    console.warn(
      `[leaf-audit] ${leaf}: row ${row.data.id} of customer "${customerId}" is still being written after ${seconds} s`,
    ),
  )
  try {
    await write(leaf, row.data, kinds[row.data.event_type]!)
    return 200
  } catch (err) {
    // The code or the name, never the message: a message may hold a value or a connection string.
    const code = (err as { code?: unknown } | null)?.code
    const reason = typeof code === 'string' ? code : (err as Error | null)?.name
    console.warn(`[leaf-audit] ${leaf}: row ${row.data.id} not written (${reason})`)
    // Classes 22 (data exception) and 23 (integrity violation): this row, not the database.
    return typeof code === 'string' && /^2[23]/.test(code) ? 422 : 503
  } finally {
    stopReports()
    writing.delete(customerId)
  }
}
