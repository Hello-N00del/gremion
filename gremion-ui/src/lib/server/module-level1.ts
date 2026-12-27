// src/lib/server/module-level1.ts
// Level 1 of module enablement, read per request (TASK-044-b, gremion-ui side).
//
// Two levels decide which module a customer is served from. Level 2 is the customer's own
// config.modules (a council admin switches it). Level 1 is the platform record
// plt.module_enablement in gremion_platform (the operator enables a module for a customer after the
// isolation test and the DPIA). Level 2 never widens level 1 (TRD-063, FLOW-OPS-003): a module is served
// only when BOTH say on. module-gate.ts combines them in one pure function; this file only reads level 1.
//
// The read goes through a dedicated read-only role (PLATFORM_ENABLEMENT_DATABASE_URL, wired by the
// role-plumbing unit) and a single query. A request reads it at most once: the result is memoised on the
// request (the `locals` object, which hooks and load functions share), so a page load that passes the
// hook gate and the layout load costs one read.
//
// ASSUMPTION (named in the commit): level 1 is enforced only where PLATFORM_ENABLEMENT_DATABASE_URL is set.
// The app has no "pooled install" predicate (TASK-042 removed the single/multi deployment toggle: every tenant
// comes from the registry), and a non-pooled install has no gremion_platform to read. Setting the variable is
// the switch that turns enforcement on. Only a module with an enabled row is served from then on: a module
// without a row, or one still awaiting its isolation test, reads as not enabled, exactly as
// plt.council_module_state reports it. Check the rows of every live customer before the variable is set.
// An EMPTY variable means level 1 is not enforced (the role-plumbing unit's compose, env example and upgrade
// runbook say the same), a FILLED one turns enforcement on: the role must exist by then (init, upgrade runbook
// step 10), because until it does every toggleable module answers 503. Release the gremion-ui that reads level 1
// only after that step and after the row check.
import postgres from 'postgres'
import { env } from '$env/dynamic/private'

/** The platform's answer: the enabled module keys (catalogue ids) of one customer, or "could not read". */
export type Level1Result =
  | { readonly ok: true; readonly enabled: ReadonlySet<string> }
  | { readonly ok: false; readonly reason: 'unavailable' }

/** Reads the enabled module keys of one customer. Rejects when the platform cannot be read. */
export type Level1Reader = (customerId: string) => Promise<ReadonlySet<string>>

/** Pool size and time limits of the default reader. */
export const LEVEL1_POOL_MAX = 3
export const LEVEL1_TIMEOUT_MS = 2000
/** After a failed read, further reads fail at once for this long, so a down platform does not cost every request the timeout. */
const FAILURE_BACKOFF_MS = 3000
/** At most one error line per this interval. */
const LOG_INTERVAL_MS = 60_000

/** True where level 1 is enforced: the install has a platform enablement database configured. */
export function level1Enforced(): boolean {
  const url = env.PLATFORM_ENABLEMENT_DATABASE_URL
  return typeof url === 'string' && url.length > 0
}

let pool: ReturnType<typeof postgres> | null = null
let failedAt = 0
let loggedAt = 0

function getPool(): ReturnType<typeof postgres> {
  if (!pool) {
    const url = env.PLATFORM_ENABLEMENT_DATABASE_URL
    if (!url) throw new Error('PLATFORM_ENABLEMENT_DATABASE_URL not configured')
    pool = postgres(url, {
      max: LEVEL1_POOL_MAX,
      idle_timeout: 20,
      connect_timeout: Math.ceil(LEVEL1_TIMEOUT_MS / 1000),
      connection: { statement_timeout: LEVEL1_TIMEOUT_MS },
    })
  }
  return pool
}

/** A short code for the log line: a SQLSTATE or error name, never a message (it can carry the URL or a password). */
export function errorCode(err: unknown): string {
  const raw = (err as { code?: unknown } | null)?.code ?? (err as { name?: unknown } | null)?.name
  return typeof raw === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(raw) ? raw : 'UNKNOWN'
}

/**
 * True when the platform itself cannot be asked: a connection or timeout error (not a PostgresError), or a server
 * error of class 08 (connection), 28 (authorisation), 53 (resources) or 57 (shutdown). Any other server error
 * (a data exception for one customer's value, an unreadable row) is that read's own and fails fast without a backoff.
 */
function platformFailure(err: unknown): boolean {
  const e = err as { name?: unknown; code?: unknown } | null
  if (e?.name !== 'PostgresError') return true
  const state = typeof e.code === 'string' ? e.code.slice(0, 2) : ''
  return state === '08' || state === '28' || state === '53' || state === '57'
}

function logFailure(err: unknown, now: number): void {
  if (now - loggedAt < LOG_INTERVAL_MS) return
  loggedAt = now
  console.error(`[module-level1] platform enablement read failed (${errorCode(err)})`)
}

/** The default reader: one query against plt.module_enablement joined to plt.module, bounded by LEVEL1_TIMEOUT_MS. */
export const defaultLevel1Reader: Level1Reader = async (customerId) => {
  const now = Date.now()
  if (failedAt !== 0 && now - failedAt < FAILURE_BACKOFF_MS) throw new Error('backoff')
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const query = getPool()<{ module_key: string }[]>`
      SELECT m.module_key
        FROM plt.module_enablement e
        JOIN plt.module m ON m.module_id = e.module_id
       WHERE e.customer_id = ${customerId}::uuid AND e.state = 'enabled'`
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })), LEVEL1_TIMEOUT_MS)
    })
    const rows = await Promise.race([query, timeout])
    failedAt = 0
    return new Set(rows.map((r) => r.module_key))
  } catch (err) {
    const at = Date.now()
    // Only a failure of the platform itself starts the process-wide backoff; one customer's own query error must
    // not make every other customer's module paths unavailable.
    if (platformFailure(err)) failedAt = at
    logFailure(err, at)
    throw err
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

let reader: Level1Reader = defaultLevel1Reader

/** The level-1 answer for one customer. Never throws: an unreadable platform is `{ ok: false, reason: 'unavailable' }`. */
export async function getLevel1(customerId: string, read: Level1Reader = reader): Promise<Level1Result> {
  try {
    return { ok: true, enabled: await read(customerId) }
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}

const perRequest = new WeakMap<object, Map<string, Promise<Level1Result>>>()

/**
 * getLevel1 memoised on the request: `memo` is any object that lives as long as the request (event.locals).
 * Two calls with the same memo and customer share one read.
 */
export function getLevel1ForRequest(memo: object, customerId: string): Promise<Level1Result> {
  let byCustomer = perRequest.get(memo)
  if (!byCustomer) {
    byCustomer = new Map()
    perRequest.set(memo, byCustomer)
  }
  let hit = byCustomer.get(customerId)
  if (!hit) {
    hit = getLevel1(customerId)
    byCustomer.set(customerId, hit)
  }
  return hit
}

/** Test-only: replace the reader (null restores the default) and reset the failure state. */
export function _setLevel1ReaderForTests(next: Level1Reader | null): void {
  reader = next ?? defaultLevel1Reader
  failedAt = 0
  loggedAt = 0
  pool = null
}
