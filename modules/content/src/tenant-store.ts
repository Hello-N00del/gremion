// services/content/src/tenant-store.ts
//
// D-P1-2: tenant→storage seam for the content leaf service.
//
// Responsibilities:
//  1. Control DB (`content_control`): holds `tenant_catalog` (tenant_id,
//     slug, db_name, created_at). Created once on first use.
//  2. Per-tenant DB ensure: on first contact for a tenant, CREATE DATABASE
//     `content_<slug>` (if not exists) + bind its catalog row (id, slug).
//  3. Leaf migration runner: manifest-hash pattern (mirrors
//     gremion-ui/scripts/build-migration-manifest.mjs / G-012). Reads
//     migrations/*.sql, verifies SHA-256 against migrations/manifest.json,
//     runs each pending migration IN ORDER (idempotent — all migrations use
//     CREATE … IF NOT EXISTS / DO $$ … IF NOT EXISTS).
//  4. Per-tenant pool map: bounded true-LRU registry keyed by tenant id.
//     Fire-and-forget drain on evict (mirrors db/pool-registry.ts semantics).
//
// The public API is intentionally narrow: callers (future route handlers +
// the scheduler) call `storeFor(tenant)` and get back a ready postgres-js Sql
// instance bound to that tenant's DB.

import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'

/**
 * Resolve the runtime Postgres URL, failing closed. In production CONTENT_PG_URL
 * is set; we deliberately DO NOT fall back to localhost:5432 — on the staging host
 * that port is the LIVE kernel Postgres (#394 require-explicit-env posture). Fires
 * only when neither an explicit pgUrl nor the env var is set (a misconfiguration).
 */
export function requireRuntimePgUrl(explicit: string | undefined, envName: string): string {
  const url = explicit ?? process.env[envName]
  if (!url) {
    throw new Error(
      `[content] no Postgres URL configured — set ${envName} (or pass options.pgUrl). ` +
        'Refusing to default to localhost:5432 (the LIVE kernel Postgres on the staging host).',
    )
  }
  return url
}

// ── types ─────────────────────────────────────────────────────────────────────

/**
 * The minimal tenant shape this module needs.
 *
 * Tenancy D1 HARDENING-3: id + slug, and nothing host-shaped. This leaf used to
 * carry the tenant's registered hostname here so that scheduler-driven kernel
 * callbacks (which have no inbound request to read a header from) could stamp
 * one. The kernel now selects a callback's tenant from its id, so the hostname —
 * a control-plane fact this process could only ever hold as a stale replica —
 * is gone from the leaf entirely.
 */
export interface TenantRef {
  readonly id: string
  readonly slug: string
}

/** Options for storeFor (mostly to allow test overrides). */
export interface StoreForOptions {
  /** Admin PG URL (connects to the Postgres instance for CREATE DATABASE). */
  pgUrl?: string
  /**
   * DB name prefix. Production = `content_`; tests override to
   * `content_test_` so all test DBs are easily identified and never collide
   * with a production DB name.
   */
  dbPrefix?: string
  /**
   * Test-only: override the manifest content so we can inject a bad hash to
   * test the mismatch-abort path without touching disk.
   */
  _overrideManifest?: Record<string, string>
}

/** A postgres-js Sql instance (the pool type). */
export type Sql = ReturnType<typeof postgres>

/**
 * Thrown by every pool-opening path once closeAllPools() has run.
 *
 * closeAllPools() is the SIGTERM drain. Without a latch, a request already in
 * flight when the signal landed re-enters storeFor(), finds the registry empty,
 * and opens a brand-new pool BEHIND the drain that just closed everything -
 * a pool nothing will ever close, on a process that exits seconds later. The
 * request cannot be served either way; failing it loudly is the difference
 * between a 503 in the access log and a silent connection leak.
 */
export class ShuttingDownError extends Error {
  readonly code = 'SHUTTING_DOWN'
  constructor(what: string) {
    super(
      `[tenant-store] ${what} refused: this process is shutting down and every pool has ` +
        `already been closed. Opening a new one here would leak it - the process exits as ` +
        `soon as the drain completes.`,
    )
    this.name = 'ShuttingDownError'
  }
}

/**
 * The (tenant id, slug) pair of a request disagrees with the one the catalog
 * binds: on a warm pool (the registry entry keeps the catalog slug) or on a cold
 * miss (a catalog row for the id with another slug, or for the slug with another
 * id). Nothing is created, nothing is upserted and no pool is handed out; the
 * HTTP layer answers 409 tenant_identity_mismatch.
 *
 * The database name is derived from the slug alone, so a store that follows a
 * changed slug silently hands the tenant a new, empty database and orphans the
 * old one. A slug rename is an operator procedure (rename the database, update
 * the catalog row, restart the leaf), never a side effect of a request. Same
 * contract as the board store's R29-BOARD-STORE-S B2c; audit #534.
 */
export class TenantIdentityMismatchError extends Error {
  readonly code = 'TENANT_IDENTITY_MISMATCH'
  constructor(tenant: TenantRef, bound: TenantRef) {
    super(
      `[tenant-store] tenant identity mismatch: request (${tenant.id}, ${tenant.slug}) vs ` +
        `catalogued (${bound.id}, ${bound.slug}) - refusing (no database created, nothing upserted)`,
    )
    this.name = 'TenantIdentityMismatchError'
  }
}

/**
 * The tenant id is not a canonical lowercase uuid (Postgres' own rendering). The
 * catalog comparison is on tenant_id::text and the id keys the pool registry, so
 * any other spelling is refused before a catalog row, a database or a pool is
 * touched. The HTTP layer answers 400 invalid_tenant_id; the message and the
 * response name nothing the caller sent (follow-up to audit #534).
 */
export class InvalidTenantIdError extends Error {
  readonly code = 'TENANT_ID_INVALID'
  constructor() {
    super('[tenant-store] tenant id is not a canonical lowercase uuid - refusing (no database created, nothing upserted)')
    this.name = 'InvalidTenantIdError'
  }
}

/** A slug storeFor refuses to build a database name from (grammar, or reserved). */
export class InvalidTenantSlugError extends Error {
  readonly code = 'INVALID_TENANT_SLUG'
  constructor(message: string) {
    super(message)
    this.name = 'InvalidTenantSlugError'
  }
}

/**
 * storeForExisting() found no catalog row for the customer. Only the request path claims
 * rows (storeFor); a loop over the catalog never does, so a customer whose row was removed
 * is not served by it and not brought back. Nothing was created.
 */
export class TenantNotProvisionedError extends Error {
  readonly code = 'TENANT_NOT_PROVISIONED'
  constructor(tenant: TenantRef) {
    super(`[tenant-store] tenant ${tenant.id} has no catalog row - refusing (no database created, nothing upserted)`)
    this.name = 'TenantNotProvisionedError'
  }
}

/**
 * storeForExisting() found the catalog row but not the customer's database. Only the request
 * path creates databases (storeFor); a loop over the catalog never does, so a dropped database
 * is not re-created empty. Nothing was created.
 */
export class TenantDatabaseMissingError extends Error {
  readonly code = 'TENANT_DATABASE_MISSING'
  constructor(tenant: TenantRef) {
    super(`[tenant-store] the database of tenant ${tenant.id} does not exist - refusing (nothing created)`)
    this.name = 'TenantDatabaseMissingError'
  }
}

/**
 * A background probe did not answer in time. The connection it ran on is treated as lost: the
 * caller skips the customer for this pass. It says nothing about whether the database exists.
 */
export class TenantProbeTimeoutError extends Error {
  readonly code = 'TENANT_PROBE_TIMEOUT'
  constructor(what: string) {
    super(`[tenant-store] ${what} did not answer within ${PROBE_TIMEOUT_MS} ms`)
    this.name = 'TenantProbeTimeoutError'
  }
}

/** Latched by closeAllPools(); cleared only by the test reset helpers. */
let _closing = false

// ── constants ─────────────────────────────────────────────────────────────────

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations')
const MANIFEST_FILE = path.join(MIGRATIONS_DIR, 'manifest.json')

/** Max live tenant pools in the registry. */
const POOL_REGISTRY_MAX = 16

/**
 * #256-4 parity with the kernel registry
 * (gremion-ui/src/lib/server/db/pool-registry.ts): how long a CAPACITY-evicted
 * pool keeps serving in-flight queries before it is drained. A burst of other
 * tenants can push out a pool whose owner still has queries on the wire; ending
 * that pool synchronously tears those sockets down mid-flight, and postgres-js
 * surfaces it as a generic connection error with nothing tying it back to an
 * eviction. Defer instead. Explicit resets still drain immediately — nothing is
 * in flight there.
 */
const EVICTED_POOL_DRAIN_GRACE_MS = 30_000

/**
 * Cap on pools awaiting a deferred drain. Without it the deferral silently
 * removes POOL_REGISTRY_MAX as a bound on LIVE pools: a burst rotating N>MAX
 * tenants inside one grace window holds MAX live + (N-MAX) pending, and the
 * excess is largest exactly when the connection budget is tightest. Past this
 * cap the OLDEST pending drain is performed immediately, so simultaneously-open
 * pools never exceed POOL_REGISTRY_MAX + PENDING_DRAIN_MAX.
 *
 * A SMALL CONSTANT, not POOL_REGISTRY_MAX. Setting it to POOL_REGISTRY_MAX made
 * the ceiling 16 live + 16 pending = 32 pools (x4 connections each) - precisely
 * the 2x doubling this bound exists to prevent. 4 keeps the worst case at
 * 16 + 4 = 20 pools while still absorbing the ordinary case (a handful of
 * evictions inside one 30s window).
 */
const PENDING_DRAIN_MAX = 4

/**
 * Per-victim throttle window for the capacity-eviction warn. Once the live
 * fleet exceeds POOL_REGISTRY_MAX every cold request evicts, so an unthrottled
 * warn fires per REQUEST rather than per incident - and a log that fires
 * thousands of times an hour is as silent as no log at all.
 */
const EVICTION_WARN_THROTTLE_MS = 60_000

// ── pool registry (true LRU, bounded, deferred drain on capacity evict) ──
//
// We implement a simple bounded Map that evicts the LEAST RECENTLY USED entry
// when the limit is reached. Recency is a monotonic stamp refreshed on every
// get AND set, scanned linearly on evict (fine for N≤16 tenants per process
// instance) — no doubly-linked-list needed. Mirrors pool-registry.ts semantics:
// on capacity eviction the drain is DEFERRED by a grace period, the pending
// set is BOUNDED at PENDING_DRAIN_MAX, and a failed end() is LOGGED by
// endEvictedPool rather than swallowed by a bare .catch(() => {}).

interface PoolEntry {
  sql: Sql
  /**
   * The catalog slug this tenant id is bound to. The hot path compares it with
   * the request's slug before handing the pool out, so the identity binding
   * holds on a warm cache too, not only on a miss.
   */
  slug: string
  /** Monotonic recency stamp — bumped on every get AND every set (true LRU). */
  lastUsedOrder: number
}

let _nextOrder = 0
const _poolMap = new Map<string, PoolEntry>()

function getEntry(tenantId: string): PoolEntry | undefined {
  const entry = _poolMap.get(tenantId)
  if (entry === undefined) return undefined
  // A read IS a use. Without this bump the registry degrades to FIFO and
  // evicts the HOTTEST tenant (inserted first, touched on every request) the
  // moment POOL_REGISTRY_MAX is reached.
  entry.lastUsedOrder = _nextOrder++
  return entry
}

function getPool(tenantId: string): Sql | undefined {
  return getEntry(tenantId)?.sql
}

/**
 * A pool evicted on capacity but not yet drained. The `Sql` handle is stored
 * ALONGSIDE its timer: a structure holding only the timer can CANCEL a drain
 * but can never PERFORM it, and the evicted entry is already out of
 * `_poolMap` - so cancelling would orphan the pool with nothing left holding a
 * reference to end() it.
 */
interface PendingDrain {
  /**
   * Insertion id. The map used to be keyed on the TIMER HANDLE, whose identity
   * and even its type depend on the environment (Node returns a Timeout object,
   * fake timers a number). An explicit monotonic id makes deletion exact and
   * insertion order total, independent of what setTimeout happens to return.
   */
  id: number
  timer: ReturnType<typeof setTimeout>
  tenantId: string
  /** The catalog slug the pool was bound under (teardown matches on it). */
  slug: string
  sql: Sql
}

/**
 * Pools evicted on capacity and awaiting their deferred drain, OLDEST FIRST
 * (Map preserves insertion order - the bound below drains from the front).
 */
const _pendingDrains = new Map<number, PendingDrain>()
/** Monotonic insertion counter for _pendingDrains keys. */
let _nextDrainId = 0

/**
 * The installed drain-on-exit hook, or null. Held by reference (rather than
 * behind a boolean) so reset() can REMOVE it: a listener that only ever
 * accumulates makes process.listenerCount('beforeExit') useless as an
 * assertion, which is exactly why the round-3 hook test could not fail.
 */
let _drainOnExitHook: (() => void) | null = null

/**
 * The deferred drain timer is `unref`'d - it must not hold the process open for
 * the whole grace window - so a process exiting INSIDE that window would
 * abandon the evicted pool's sockets to a TCP reset instead of a clean
 * terminate. `beforeExit` fires exactly when the loop has emptied and still
 * permits async work: that is the shutdown path for those pools.
 */
function installDrainOnExit(): void {
  if (_drainOnExitHook !== null) return
  const hook = (): void => {
    _drainOnExitHook = null
    void drainPendingNow()
  }
  _drainOnExitHook = hook
  process.once('beforeExit', hook)
}

/** Remove the drain-on-exit hook (reset path). Idempotent. */
function uninstallDrainOnExit(): void {
  if (_drainOnExitHook === null) return
  process.removeListener('beforeExit', _drainOnExitHook)
  _drainOnExitHook = null
}

/** Seconds an evicted pool is given to finish its queries before its connections are destroyed. */
const POOL_END_TIMEOUT_S = 5

/** Milliseconds a background probe (a warm pool's SELECT 1, the database existence check) may take. */
const PROBE_TIMEOUT_MS = 5_000

/**
 * End one evicted pool, LOGGING a failure instead of swallowing it: a
 * persistently failing end() leaks the connections that pool held, and a bare
 * `.catch(() => {})` leaves zero signal until Postgres refuses new connections.
 */
function endEvictedPool(tenantId: string, sql: Sql): Promise<boolean> {
  // Bounded: a connection that closed with a query in flight leaves that query pending, and an end()
  // without a timeout on such a pool never settles. Past the timeout the connections are destroyed.
  return sql.end({ timeout: POOL_END_TIMEOUT_S }).then(
    () => true,
    (err: unknown) => {
      console.warn(
        `[tenant-store] evicted pool drain FAILED for tenant ${tenantId}: ${String(err)} - ` +
          `its connections are leaked; repeated failures exhaust the Postgres connection budget`,
      )
      return false
    },
  )
}

/**
 * Drain a capacity-evicted pool after EVICTED_POOL_DRAIN_GRACE_MS, keeping the
 * handle so every other path can still end it.
 *
 * BOUNDED: deferring would otherwise remove POOL_REGISTRY_MAX as a bound on
 * LIVE pools. Past PENDING_DRAIN_MAX the oldest pending drain is performed
 * immediately, so simultaneously-open pools never exceed
 * POOL_REGISTRY_MAX + PENDING_DRAIN_MAX.
 */
function deferDrain(tenantId: string, sql: Sql, slug: string): void {
  const id = _nextDrainId++
  const timer = setTimeout(() => {
    _pendingDrains.delete(id)
    // The throttle entry is DELIBERATELY left in place. Round 4 deleted it
    // here, which cut the effective warn window from EVICTION_WARN_THROTTLE_MS
    // (60s) to EVICTED_POOL_DRAIN_GRACE_MS (30s) — the map is bounded by
    // prune-on-insert in warnEviction(), not by a deletion that also destroys
    // the suppression it exists to provide.
    void endEvictedPool(tenantId, sql)
  }, EVICTED_POOL_DRAIN_GRACE_MS)
  // Node returns a Timeout (unref keeps shutdown clean); fake timers return a
  // number - hence the defensive optional call.
  ;(timer as unknown as { unref?: () => void }).unref?.()
  _pendingDrains.set(id, { id, timer, tenantId, slug, sql })
  installDrainOnExit()
  enforcePendingDrainBound()
}

/**
 * THE one place the pending-drain bound is enforced. Called SYNCHRONOUSLY by
 * deferDrain immediately after the insert, so no caller can ever observe
 * _pendingDrains above PENDING_DRAIN_MAX and there is exactly ONE code path
 * that can grow the set.
 *
 * Round 3 inlined this loop in deferDrain and the finance suite still saw 21
 * pending drains against a cap of 16 in 2 of 6 full-suite runs. Pulling it into
 * a named function next to the single insertion point removes the possibility
 * of a second, uncapped eviction path being added later without the bound; the
 * guard test now asserts the invariant after EVERY insertion rather than once
 * at the end, so a future escape names the insert that caused it.
 */
function enforcePendingDrainBound(): void {
  while (_pendingDrains.size > PENDING_DRAIN_MAX) {
    const oldest: PendingDrain | undefined = _pendingDrains.values().next().value
    if (oldest === undefined) break
    clearTimeout(oldest.timer)
    _pendingDrains.delete(oldest.id)
    // NOT silent, but THROTTLED: this fires on the same per-request path the
    // eviction warn is throttled on, so an unthrottled copy of it reintroduces
    // exactly the flood the eviction throttle exists to stop. Round 4 also
    // deleted the victim's throttle entry here, which meant the ONE path that
    // fires per request had no suppression at all.
    warnOverflow(oldest.tenantId)
    void endEvictedPool(oldest.tenantId, oldest.sql)
  }
}

/**
 * End EVERY pool awaiting a deferred drain, here and now. This is what the
 * explicit-reset and shutdown paths call: cancelling the timers WITHOUT ending
 * their pools leaks the connections outright, because after eviction nothing
 * else holds the handle.
 */
async function drainPendingNow(): Promise<{ ended: number; failed: number }> {
  const pending = [..._pendingDrains.values()]
  _pendingDrains.clear()
  for (const entry of pending) clearTimeout(entry.timer)
  const results = await Promise.all(
    pending.map((entry) => endEvictedPool(entry.tenantId, entry.sql)),
  )
  return { ended: results.length, failed: results.filter((ok) => !ok).length }
}

/**
 * PUBLIC shutdown seam: end EVERY pool this process holds - the ones awaiting a
 * deferred drain AND the up-to-POOL_REGISTRY_MAX pools still LIVE in the
 * registry.
 *
 * Supersedes the old drainEvictedPools()-only seam (removed — unused, no
 * caller left after closeAllPools() was wired into every leaf's shutdown
 * handler; see the note on that call below).
 *
 * drainEvictedPools() alone left the larger half of the hole open: SIGTERM tore
 * down as many as POOL_REGISTRY_MAX x pool-size live connections by TCP reset
 * while carefully draining the handful that happened to be evicted in the last
 * grace window. This is what the leaf's shutdown handler awaits.
 */
export interface PoolDrainCounts {
  /** Live per-tenant pools ended. */
  readonly live: number
  /** Capacity-evicted pools still inside their grace window. */
  readonly evicted: number
  /** The control-DB pool: 1 once the leaf has booted, 0 before. */
  readonly control: number
  /** Pools whose end() REJECTED — every one of these is a leaked connection. */
  readonly failed: number
}

export async function closeAllPools(): Promise<PoolDrainCounts> {
  // Set FIRST: an in-flight request that lands mid-drain would otherwise open a
  // fresh pool behind the drain that just closed everything, and nothing would
  // ever close that one — the process exits seconds later.
  _closing = true

  const live = [..._poolMap.entries()]
  _poolMap.clear()

  // The CONTROL pool is not in _poolMap and is never evicted, so a drain that
  // walks only the registry misses the one pool a running leaf is guaranteed to
  // hold. Detach it before ending it so the guard above cannot hand it out.
  const control = _controlSql
  _controlSql = null
  _controlInitialized = false
  _controlInitPromise = null

  const [pending, liveResults, controlOk] = await Promise.all([
    drainPendingNow(),
    Promise.all(live.map(([tenantId, entry]) => endEvictedPool(tenantId, entry.sql))),
    control === null ? Promise.resolve(null) : endEvictedPool('<control>', control),
  ])

  const counts: PoolDrainCounts = {
    live: liveResults.length,
    evicted: pending.ended,
    control: control === null ? 0 : 1,
    failed:
      liveResults.filter((ok) => !ok).length + pending.failed + (controlOk === false ? 1 : 0),
  }
  // REAL counts, not a bare "drained": a rejected end() used to be swallowed
  // into a resolved promise and the shutdown logged success over the top of
  // leaked connections.
  console.log(
    `[tenant-store] closeAllPools: live=${counts.live} evicted=${counts.evicted} ` +
      `control=${counts.control} failed=${counts.failed}`,
  )
  return counts
}

/**
 * Last capacity-eviction warn per VICTIM tenant (throttle state).
 *
 * THE KEY IS THE VICTIM, deliberately. The warn names the victim, and what has
 * to be suppressed is the same tenant being evicted again on every cold request
 * once the live fleet exceeds POOL_REGISTRY_MAX. Keying on the evicting CAUSE
 * (the incoming tenant) would suppress along the wrong axis: one hot newcomer
 * would silence the warns for every tenant it displaced. A single global
 * once-per-window key would do the same to the whole fleet.
 *
 * BOUNDED: the entry is removed when that victim's pool is actually drained -
 * on the deferred timer, on the forced overflow drain, and on drainPendingNow -
 * so the map is bounded by the pending set instead of gaining one entry per
 * tenant-ever-evicted for the lifetime of the process.
 */
const _lastEvictionWarnAt = new Map<string, number>()
/** Monotonic eviction counter - carried in the warn so suppression is visible. */
let _evictionCount = 0

/**
 * Last pending-drain-overflow warn (null = never). GLOBAL, not per victim: the
 * message is about the process-wide PENDING_DRAIN_MAX cap, and the victim it
 * names is whichever pool happened to be oldest.
 */
let _lastOverflowWarnAt: number | null = null
/** Monotonic overflow counter - carried in the warn so suppression is visible. */
let _overflowCount = 0

/**
 * Warn on a forced overflow drain, at most once per throttle window.
 *
 * Ending a pool BEFORE its grace period elapsed is the exact harm the grace
 * period exists to avoid, so it must not be silent - but this fires on the same
 * per-request path warnEviction() is throttled on, so an unthrottled copy is
 * the same flood wearing a different message.
 */
function warnOverflow(tenantId: string): void {
  _overflowCount += 1
  const now = Date.now()
  if (_lastOverflowWarnAt !== null && now - _lastOverflowWarnAt < EVICTION_WARN_THROTTLE_MS) return
  _lastOverflowWarnAt = now
  console.warn(
    '[tenant-store] pending-drain overflow #' +
      _overflowCount +
      ': tenant ' +
      tenantId +
      ' pool ended BEFORE its ' +
      EVICTED_POOL_DRAIN_GRACE_MS +
      'ms grace period because PENDING_DRAIN_MAX=' +
      PENDING_DRAIN_MAX +
      ' was exceeded. Its in-flight queries fail with a generic connection error; ' +
      'the tenant fan-out on this instance exceeds what POOL_REGISTRY_MAX=' +
      POOL_REGISTRY_MAX +
      ' was sized for. Further overflows are suppressed for ' +
      EVICTION_WARN_THROTTLE_MS +
      'ms; the counter keeps rising.',
  )
}

/** Warn on a capacity eviction, at most once per victim per throttle window. */
function warnEviction(tenantId: string): void {
  _evictionCount += 1
  const now = Date.now()
  const last = _lastEvictionWarnAt.get(tenantId)
  if (last !== undefined && now - last < EVICTION_WARN_THROTTLE_MS) return
  // PRUNE-ON-INSERT is what bounds this map. Round 4 bounded it by deleting a
  // victim's entry when its pool drained, which also ended the suppression
  // window early - 30s instead of 60s on the deferred path, and immediately on
  // the overflow path. Dropping entries that have OUTLIVED their window keeps
  // the map bounded by the window without shortening it for anyone.
  for (const [victim, at] of _lastEvictionWarnAt) {
    if (now - at >= EVICTION_WARN_THROTTLE_MS) _lastEvictionWarnAt.delete(victim)
  }
  _lastEvictionWarnAt.set(tenantId, now)
  console.warn(
    `[tenant-store] capacity eviction #${_evictionCount}: tenant ${tenantId}'s pool pushed out ` +
      `past POOL_REGISTRY_MAX=${POOL_REGISTRY_MAX} live pools - drain deferred by ` +
      `${EVICTED_POOL_DRAIN_GRACE_MS}ms so in-flight queries can finish. Further evictions of ` +
      `this tenant are suppressed for ${EVICTION_WARN_THROTTLE_MS}ms; the counter keeps rising.`,
  )
}

function setPool(tenantId: string, sql: Sql, slug: string): void {
  if (_poolMap.size >= POOL_REGISTRY_MAX && !_poolMap.has(tenantId)) {
    // Evict the LEAST RECENTLY USED entry (smallest lastUsedOrder).
    let lruKey: string | undefined
    let lruOrder = Infinity
    for (const [k, v] of _poolMap) {
      if (v.lastUsedOrder < lruOrder) {
        lruOrder = v.lastUsedOrder
        lruKey = k
      }
    }
    if (lruKey !== undefined) {
      const evicted = _poolMap.get(lruKey)!
      _poolMap.delete(lruKey)
      // Log LOUDLY (kernel parity): a recurring capacity eviction means
      // POOL_REGISTRY_MAX is too low for the live fleet, and a SILENT one is
      // undiagnosable from the victim tenant's side — it just sees connection
      // errors. Name the tenant so the log identifies the victim.
      warnEviction(lruKey)
      deferDrain(lruKey, evicted.sql, evicted.slug)
    }
  }
  const existing = _poolMap.get(tenantId)
  if (existing !== undefined && existing.sql !== sql) {
    // storeFor() has no in-flight dedupe, so two concurrent calls for the SAME
    // tenant both open a pool. The loser used to be dropped from the map with
    // nothing left holding a reference to end() it - no warn, no pending drain,
    // no counter; the sockets survived until idle_timeout. Route it through the
    // same deferred drain a capacity victim gets: it may have queries in flight.
    console.warn(
      '[tenant-store] pool for tenant ' +
        tenantId +
        ' was REPLACED while one was already registered (concurrent storeFor); the ' +
        'displaced pool is drained after ' +
        EVICTED_POOL_DRAIN_GRACE_MS +
        'ms instead of being orphaned',
    )
    deferDrain(tenantId, existing.sql, existing.slug)
  }
  _poolMap.set(tenantId, { sql, slug, lastUsedOrder: _nextOrder++ })
}

/**
 * Teardown seam (the admin DELETE routes): end and remove every pool this
 * process holds for a tenant whose database or catalog row is being removed -
 * the live registry entry AND any capacity-evicted pool still inside its drain
 * grace window. Both keep connections open, an open connection blocks DROP
 * DATABASE, and a pool left behind would keep serving (or re-creating) a tenant
 * that no longer exists. Matches on the tenant id and/or the catalog slug.
 * Resolves to how many pools were ended.
 */
export async function evictTenantPools(match: { id?: string; slug?: string }): Promise<number> {
  const hit = (id: string, slug: string): boolean =>
    (match.id !== undefined && id === match.id) || (match.slug !== undefined && slug === match.slug)
  const ending: Promise<boolean>[] = []
  for (const [id, entry] of _poolMap) {
    if (!hit(id, entry.slug)) continue
    _poolMap.delete(id)
    ending.push(endEvictedPool(id, entry.sql))
  }
  for (const pending of _pendingDrains.values()) {
    if (!hit(pending.tenantId, pending.slug)) continue
    clearTimeout(pending.timer)
    _pendingDrains.delete(pending.id)
    ending.push(endEvictedPool(pending.tenantId, pending.sql))
  }
  await Promise.all(ending)
  return ending.length
}

/**
 * Test-only handle on the bounded pool registry. Lets
 * test/tenant-store.pool-registry.test.ts assert eviction ORDER on registry
 * MEMBERSHIP without opening POOL_REGISTRY_MAX+1 real Postgres pools.
 */
export const _poolRegistryForTests = {
  MAX: POOL_REGISTRY_MAX,
  DRAIN_GRACE_MS: EVICTED_POOL_DRAIN_GRACE_MS,
  PENDING_MAX: PENDING_DRAIN_MAX,
  WARN_THROTTLE_MS: EVICTION_WARN_THROTTLE_MS,
  get: (tenantId: string): Sql | undefined => getPool(tenantId),
  set: (tenantId: string, sql: Sql, slug = 'registry-test'): void => setPool(tenantId, sql, slug),
  /** The catalog slug a live entry is bound to (undefined when absent). */
  slug: (tenantId: string): string | undefined => _poolMap.get(tenantId)?.slug,
  keys: (): string[] => [..._poolMap.keys()],
  /**
   * Recency stamp of a live entry (undefined when absent). Lets the LRU test
   * assert the getPool BUMP directly instead of inferring it from an eviction
   * outcome — a direct assertion no ordering accident can satisfy.
   */
  order: (tenantId: string): number | undefined => _poolMap.get(tenantId)?.lastUsedOrder,
  /** How many evicted pools are still waiting on a deferred drain. */
  pending: (): number => _pendingDrains.size,
  /**
   * Victim tenants currently recorded in the eviction-warn throttle map. Lets
   * the guard test prove an entry SURVIVES its victim's drain (the throttle
   * window is 60s; the drain lands at 30s) and is pruned only once it expires.
   */
  warnedVictims: (): string[] => [..._lastEvictionWarnAt.keys()],
  /**
   * The shutdown path: end every pending evicted pool NOW (what the
   * `beforeExit` hook runs when the process leaves inside the grace window).
   */
  drainPending: async (): Promise<void> => {
    await drainPendingNow()
  },
  /**
   * PG-free reset of every piece of registry state: entries, recency counter,
   * eviction-warn throttle, pending deferred drains AND the beforeExit hook.
   * The pending drains are ENDED, not merely cancelled - see drainPendingNow().
   * "Synchronous" is true of INVOCATION only: the end() calls start here and
   * settle on a later microtask, which is why the rejection is caught rather
   * than left to surface as an unhandled rejection in a later test.
   * Tests call this per test so none can inherit another's state or timers.
   */
  reset: (): void => {
    void drainPendingNow().catch(() => {})
    uninstallDrainOnExit()
    _poolMap.clear()
    _nextOrder = 0
    _nextDrainId = 0
    _lastEvictionWarnAt.clear()
    _evictionCount = 0
    _lastOverflowWarnAt = null
    _overflowCount = 0
    // A test that ran closeAllPools() latched the shutdown flag; leaving it set
    // would make every later storeFor() in the file reject for a reason that
    // has nothing to do with the test asserting it.
    _closing = false
    _controlSql = null
    _controlInitialized = false
    _controlInitPromise = null
  },
  /** Is the store latched shut by closeAllPools()? */
  closing: (): boolean => _closing,
  /**
   * Install a stand-in control-DB pool. The control pool is opened by
   * ensureControlDb() against a real Postgres, so proving closeAllPools() ends
   * it needs a seam - otherwise the one pool a running leaf always holds is the
   * one no PG-free test can cover.
   */
  setControl: (sql: Sql | null): void => {
    _controlSql = sql
    _controlInitialized = sql !== null
    _controlInitPromise = null
  },
  /** Does the store still hold a control pool? */
  hasControl: (): boolean => _controlSql !== null,
  /** Direct handle on the control-DB initializer (for the shutdown guard). */
  ensureControl: (adminUrl: string, dbPrefix: string): Promise<Sql> =>
    ensureControlDb(adminUrl, dbPrefix),
}

// ── slug validation ───────────────────────────────────────────────────────────

/**
 * Mirrors the kernel's SLUG_PATTERN from gremion-ui/src/lib/server/tenant/slug.ts,
 * with the additional constraint from the brief: no leading or trailing hyphen.
 * Anchored: ^[a-z0-9][a-z0-9-]{0,28}[a-z0-9]$  (2–30 chars with interior hyphens)
 * OR        ^[a-z0-9]$                            (1 char, no hyphen needed)
 */
const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,28}[a-z0-9])?$/

/**
 * Validate the tenant slug before it is interpolated into any DB identifier.
 * Throws with a clear message on any mismatch so callers never reach CREATE DATABASE
 * with a malformed slug.
 */
function assertValidSlug(slug: string): void {
  if (slug.length === 0 || slug.length > 30 || !SLUG_PATTERN.test(slug)) {
    throw new InvalidTenantSlugError(
      `[tenant-store] invalid tenant slug "${slug}": ` +
        `slug must be 1–30 lowercase alphanumeric characters (a-z, 0-9, hyphen), ` +
        `must not start or end with a hyphen. ` +
        `Refusing to build a database name from this value.`,
    )
  }
  // <prefix>control is the catalog database. A tenant with the slug `control`
  // would be handed the catalog as its own database (board's B2b).
  if (RESERVED_SLUGS.has(slug)) {
    throw new InvalidTenantSlugError(
      `[tenant-store] invalid tenant slug "${slug}": reserved (<prefix>${slug} is the catalog database).`,
    )
  }
}

/** Slugs whose <prefix><slug> is not a tenant database. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set(['control'])

/** Databases every cluster has, whatever the admin url names: never a tenant's. */
const CLUSTER_DATABASES: ReadonlySet<string> = new Set(['postgres', 'template0', 'template1'])

/**
 * storeFor never hands out a pool on the maintenance database named by the admin
 * url (its own path), nor on postgres or a template database (board's B2d). With
 * an empty prefix a slug such as `postgres` would otherwise name one of them.
 */
function assertNotMaintenanceDb(adminUrl: string, dbName: string): void {
  const maintenance = decodeURIComponent(new URL(adminUrl).pathname.slice(1))
  if (dbName === maintenance || CLUSTER_DATABASES.has(dbName)) {
    throw new Error(
      `[tenant-store] refusing to serve the maintenance database "${dbName}" of the admin url as a tenant database`,
    )
  }
}

/**
 * The database name of a customer: the prefix plus the slug, never the maintenance database.
 * The one place the name is derived, so the request path (storeFor) and the attach path
 * (storeForExisting) cannot disagree about which database a customer owns.
 */
function tenantDbName(dbPrefix: string, tenant: TenantRef, pgUrl: string): string {
  const dbName = dbPrefix + tenant.slug
  assertNotMaintenanceDb(pgUrl, dbName)
  return dbName
}

/**
 * The registered pool of a customer, or undefined. A warm hit is refused unless the caller's
 * slug is the one the entry is bound to, so the identity binding holds on the warm path of
 * both storeFor and storeForExisting.
 */
function warmEntry(tenant: TenantRef): PoolEntry | undefined {
  const existing = getEntry(tenant.id)
  if (existing) {
    if (existing.slug !== tenant.slug) {
      throw new TenantIdentityMismatchError(tenant, { id: tenant.id, slug: existing.slug })
    }
  }
  return existing
}

/**
 * A tenant id as Postgres renders a uuid (canonical, lowercase). The catalog
 * comparison is on tenant_id::text, so this is the store's own floor: any other
 * spelling is refused before a catalog row or a database is touched.
 */
const TENANT_ID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// ── control DB state ──────────────────────────────────────────────────────────

let _controlSql: Sql | null = null
let _controlInitialized = false
/** In-flight init Promise so concurrent first callers await the same work. */
let _controlInitPromise: Promise<Sql> | null = null

// ── migration manifest cache ──────────────────────────────────────────────────

let _manifestCache: Record<string, string> | null = null

async function loadManifest(override?: Record<string, string>): Promise<Record<string, string>> {
  if (override !== undefined) return override
  if (_manifestCache !== null) return _manifestCache
  let raw: string
  try {
    raw = await readFile(MANIFEST_FILE, 'utf-8')
  } catch (err) {
    throw new Error(
      `[tenant-store] failed to read migration manifest at ${MANIFEST_FILE}: ${String(err)}`,
    )
  }
  _manifestCache = JSON.parse(raw) as Record<string, string>
  return _manifestCache
}

// ── internal helpers ──────────────────────────────────────────────────────────

/** Build a postgres URL pointing at a specific database on the same server. */
function dbUrlFor(adminUrl: string, dbName: string): string {
  const u = new URL(adminUrl)
  u.pathname = '/' + dbName
  return u.toString()
}

/** Hash a Buffer with SHA-256 and return the lowercase hex string. */
function sha256hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

// ── first contact: serialise creation and migration ───────────────────────────
//
// First contact of a customer creates its database and runs the leaf migrations. Two requests (or
// two processes: an old and a new colour, two replicas) that meet a customer the leaf has never
// seen must not both run CREATE DATABASE: the loser dies with 23505 on pg_database_datname_index
// (or 42P04) and its caller used to get a 500. Three layers, each covering what the one before
// cannot see:
//   1. in this process, every cold open of one customer shares ONE flight (_openFlights): a first
//      request, a second one, and a background attach (storeForExisting) alike;
//   2. across processes, CREATE DATABASE runs under a session advisory lock held on the maintenance
//      database, and the migrations run under one held on the customer database. The lock names
//      differ from the one --migrate-only holds (migrate-only.ts), which opens the store while it
//      holds its own lock: sharing the name would deadlock the CD step against itself;
//   3. a duplicate-database error that still arrives (a creator that takes no lock: an older
//      colour) means the database exists, which is what the caller wanted: it is not a failure.

/** Hashed to a bigint in SQL (hashtextextended). One lock for every CREATE DATABASE on the server:
 *  concurrent creations of DIFFERENT databases also fight over the template (55006). */
const CREATE_DB_LOCK = 'gremion.leaf.create-database'
/** The lock the first-contact migrations (and the catalog table) of one database run under. */
const FIRST_CONTACT_LOCK = 'gremion.leaf.first-contact'
/** Bound of every wait for those locks (lock_timeout): a stuck holder ends the wait with 55P03. */
const FIRST_CONTACT_LOCK_TIMEOUT_MS = 30_000
/** Pause between the retries of a CREATE DATABASE that found the template busy. */
const TEMPLATE_BUSY_RETRY_MS = 250
const TEMPLATE_BUSY_MAX_ATTEMPTS = 4

/**
 * Run `fn` while holding a session advisory lock on a database of its own connection. The lock goes
 * with the connection, so a failing `fn` can never leave it held. `url` names the database the lock
 * lives in (advisory locks are per database): processes serialise only when they use the same one.
 */
async function withAdvisoryLock<T>(url: string, lockName: string, fn: (conn: Sql) => Promise<T>): Promise<T> {
  const conn = postgres(url, {
    max: 1,
    prepare: false,
    connect_timeout: 10,
    onnotice: () => {},
    connection: { lock_timeout: FIRST_CONTACT_LOCK_TIMEOUT_MS },
  })
  try {
    await conn`SELECT pg_advisory_lock(hashtextextended(${lockName}, 0))`
    return await fn(conn)
  } finally {
    await conn.end({ timeout: 5 }).catch(() => {})
  }
}

function sqlstateOf(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const code = (err as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

/** CREATE DATABASE lost a race to another creator of the same name. */
function isDuplicateDatabase(err: unknown): boolean {
  const code = sqlstateOf(err)
  if (code === '42P04') return true // duplicate_database
  if (code !== '23505') return false
  const constraint = (err as { constraint_name?: unknown }).constraint_name
  return constraint === 'pg_database_datname_index'
}

/** CREATE DATABASE found template1 in use by another creator (55006, object_in_use): retry. */
function isTemplateBusy(err: unknown): boolean {
  return sqlstateOf(err) === '55006'
}

/**
 * Make sure database `dbName` exists. Safe to call concurrently, from this process and from others:
 * exactly one caller creates it, the rest find it there.
 */
async function createDatabaseIfMissing(adminUrl: string, dbName: string): Promise<void> {
  const admin = postgres(adminUrl, {
    max: 1,
    prepare: false,
    connect_timeout: 10,
    onnotice: () => {},
    connection: { lock_timeout: FIRST_CONTACT_LOCK_TIMEOUT_MS },
  })
  const exists = async (): Promise<boolean> => {
    const rows = await admin<{ count: string }[]>`
      SELECT count(*) AS count FROM pg_database WHERE datname = ${dbName}
    `
    return Number(rows[0].count) > 0
  }
  try {
    // The ordinary case, every pool re-open after an eviction: the database is there. No lock, so
    // nothing here ever queues behind somebody else's slow CREATE DATABASE.
    if (await exists()) return
    // Missing: create it under the server-wide lock (held on this connection, released with it) and
    // look again, because the holder before us may just have created it.
    await admin`SELECT pg_advisory_lock(hashtextextended(${CREATE_DB_LOCK}, 0))`
    if (await exists()) return
    for (let attempt = 1; ; attempt++) {
      try {
        await admin.unsafe(`CREATE DATABASE "${dbName}"`)
        return
      } catch (err) {
        if (isDuplicateDatabase(err)) return
        if (isTemplateBusy(err) && attempt < TEMPLATE_BUSY_MAX_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, TEMPLATE_BUSY_RETRY_MS * attempt))
          continue
        }
        throw err
      }
    }
  } finally {
    await admin.end({ timeout: 5 }).catch(() => {})
  }
}

/** Two sessions creating the same object (CREATE ... IF NOT EXISTS is not atomic across sessions). */
const MIGRATION_RACE_CODES: ReadonlySet<string> = new Set([
  '42710', // duplicate_object
  '42P07', // duplicate_table
  '40P01', // deadlock_detected
  '40001', // serialization_failure
])
const MIGRATION_MAX_ATTEMPTS = 3
const MIGRATION_RETRY_MS = 200

function isMigrationRace(err: unknown): boolean {
  const code = sqlstateOf(err)
  if (code === undefined) return false
  if (MIGRATION_RACE_CODES.has(code)) return true
  // Two sessions replacing one function: the loser fails with this internal-error code and no other.
  if (code === 'XX000') return err instanceof Error && err.message.includes('tuple concurrently updated')
  // A unique violation of a pg_ catalogue index is two sessions creating one object; of a user table, a defect.
  if (code === '23505') {
    const constraint = (err as { constraint_name?: unknown }).constraint_name
    return typeof constraint === 'string' && constraint.startsWith('pg_')
  }
  return false
}

/**
 * The first-contact lock serialises the processes that take it; a creator that takes none (an older
 * colour still serving) can still collide with a migration file. The files are idempotent, so a
 * collision with a catalogue race is retried a bounded number of times; every other error is final.
 */
async function migrateWithRetry(run: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (err) {
      if (!isMigrationRace(err) || attempt >= MIGRATION_MAX_ATTEMPTS) throw err
      await new Promise((resolve) => setTimeout(resolve, MIGRATION_RETRY_MS * attempt))
    }
  }
}

/**
 * Cold opens in flight, keyed by everything that decides the outcome (customer id and slug, the
 * server, the prefix, a test manifest). Concurrent callers with the same key share the one flight,
 * so the work and the pool it registers exist once; a caller with another slug for the same id gets
 * its own flight and meets the catalog binding (TenantIdentityMismatchError), not a borrowed pool.
 *
 * `creating` tells which door opened it: storeFor (a first contact: may claim the row and create the
 * database) or storeForExisting (an attach: never does). Either kind is joined by every later caller;
 * only a storeFor that finds an ATTACH in flight and sees it refuse goes on to open its own.
 */
interface OpenFlight {
  creating: boolean
  promise: Promise<Sql>
}
const _openFlights = new Map<string, OpenFlight>()

/** Register `open` as the flight of `key`; it leaves the map when it settles. */
function startFlight(key: string, creating: boolean, open: () => Promise<Sql>): Promise<Sql> {
  const promise: Promise<Sql> = open().finally(() => {
    if (_openFlights.get(key)?.promise === promise) _openFlights.delete(key)
  })
  _openFlights.set(key, { creating, promise })
  return promise
}

function firstContactKey(tenant: TenantRef, pgUrl: string, dbPrefix: string, manifest?: Record<string, string>): string {
  return JSON.stringify([tenant.id, tenant.slug, pgUrl, dbPrefix, manifest ?? null])
}

/**
 * Ensure the control DB (`content_control` / `content_control_test`)
 * exists and the `tenant_catalog` table is present. Idempotent.
 *
 * Promise-guard: if two concurrent callers arrive before initialization
 * completes, both await the same in-flight Promise so initialization runs
 * exactly once and no admin connection is leaked.
 */
async function ensureControlDb(adminUrl: string, dbPrefix: string): Promise<Sql> {
  // The control pool re-opens itself on demand, so without this the shutdown
  // drain ends it and the very next listTenants() opens a replacement that
  // nothing will ever close.
  if (_closing) throw new ShuttingDownError('ensureControlDb()')

  // Fast path: already initialized.
  if (_controlSql !== null && _controlInitialized) return _controlSql

  // Concurrent-call guard: if init is already in flight, await it.
  if (_controlInitPromise !== null) return _controlInitPromise

  // First caller: create and store the in-flight Promise immediately so any
  // concurrent second caller finds it and awaits rather than starting a second init.
  const attempt = (async (): Promise<Sql> => {
    const controlDbName = dbPrefix + 'control'
    const controlUrl = dbUrlFor(adminUrl, controlDbName)

    // 1. CREATE the control DB if it doesn't exist. Must connect to the admin
    //    maintenance DB (the URL as-is) because CREATE DATABASE cannot run
    //    inside a transaction and must be issued from a different database.
    //    Two processes starting together race here; createDatabaseIfMissing serialises them.
    await createDatabaseIfMissing(adminUrl, controlDbName)

    // 2. Connect to the control DB and ensure the catalog table.
    const ctrl = postgres(controlUrl, { max: 2, prepare: true })
    try {
      // Concurrent CREATE TABLE IF NOT EXISTS from two processes can still collide on the catalogue
      // (42P07, 23505 on pg_type): run it under a transaction-level first-contact lock, on the pool
      // itself (no extra connection, and the lock cannot outlive the statement).
      await ctrl.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${FIRST_CONTACT_LOCK}, 0))`
        await tx.unsafe(`
          CREATE TABLE IF NOT EXISTS tenant_catalog (
            tenant_id  UUID PRIMARY KEY,
            slug       TEXT NOT NULL UNIQUE,
            db_name    TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
          )
        `)
      })
    } catch (err) {
      // Retry is now possible (see below), so a failed attempt MUST NOT leak
      // its pool — otherwise every retry would strand another connection pool.
      await ctrl.end().catch(() => {})
      throw err
    }
    _controlSql = ctrl
    _controlInitialized = true
    return ctrl
  })()

  // Cache the IN-FLIGHT promise so concurrent callers share a single init
  // (no thundering herd), but DROP it the moment it rejects so the next caller
  // starts a fresh attempt.
  //
  // Caching a rejected promise here is what took the FINANCE leaf — which
  // carries this same seam — down on 2026-07-28: one lost boot race against its
  // Postgres (PostgresError 57P03, "the database system is starting up") was
  // replayed to every subsequent request for ~13 hours while /healthz still
  // answered ok. See services/finance/test/tenant-store.init-retry.test.ts.
  _controlInitPromise = attempt
  attempt.catch(() => {
    if (_controlInitPromise === attempt) _controlInitPromise = null
  })

  return attempt
}

/**
 * Refuse unless every catalog row naming this tenant's id OR its slug is
 * exactly (id, slug). Returns how many rows matched (0 or 1).
 */
async function assertCatalogBinding(ctrl: Sql, tenant: TenantRef): Promise<number> {
  const rows = await ctrl.unsafe<{ tenant_id: string; slug: string }[]>(
    `SELECT tenant_id::text AS tenant_id, slug FROM tenant_catalog WHERE tenant_id = $1 OR slug = $2`,
    [tenant.id, tenant.slug],
  )
  for (const row of rows) {
    if (row.tenant_id !== tenant.id || row.slug !== tenant.slug) {
      throw new TenantIdentityMismatchError(tenant, { id: row.tenant_id, slug: row.slug })
    }
  }
  return rows.length
}

/**
 * Bind (id, slug) in the catalog BEFORE any database is created. Replaces the
 * blind upsert, which followed a changed slug and so rebound a renamed tenant to
 * a new, empty database.
 *   - a row for the id with another slug, or for the slug with another id:
 *     TenantIdentityMismatchError, nothing written;
 *   - no row: INSERT … ON CONFLICT DO NOTHING (a concurrent claim of the same
 *     id or slug by another pair loses here), then re-check, so the pair that
 *     proceeds is the one the catalog holds.
 */
async function claimCatalog(ctrl: Sql, tenant: TenantRef, dbName: string): Promise<void> {
  if ((await assertCatalogBinding(ctrl, tenant)) === 1) return
  await ctrl.unsafe(
    `INSERT INTO tenant_catalog (tenant_id, slug, db_name)
     VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING`,
    [tenant.id, tenant.slug, dbName],
  )
  if ((await assertCatalogBinding(ctrl, tenant)) !== 1) {
    throw new Error(`[tenant-store] catalog claim for (${tenant.id}, ${tenant.slug}) did not land - refusing`)
  }
}


/**
 * Ensure a per-tenant DB exists, creating it via the admin connection if absent.
 */
async function ensureTenantDb(adminUrl: string, dbName: string): Promise<void> {
  await createDatabaseIfMissing(adminUrl, dbName)
}

/**
 * Run the leaf migrations against a per-tenant DB pool.
 *
 * Manifest-hash pattern (G-012): for each *.sql file in migration order,
 * compute SHA-256 of the on-disk bytes and compare to manifest.json. If any
 * hash mismatches, throw BEFORE running any SQL — fail-closed. This prevents
 * a stale or tampered migration from being silently applied.
 *
 * Migrations use CREATE … IF NOT EXISTS / DO $$ … IF NOT EXISTS guards so
 * running them against a DB that already has the tables is a safe no-op.
 */
async function runMigrations(sql: Sql, overrideManifest?: Record<string, string>): Promise<void> {
  // 1. Load manifest.
  const manifest = await loadManifest(overrideManifest)

  // 2. Read migration files in sorted order.
  let entries: string[]
  try {
    entries = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort()
  } catch (err) {
    throw new Error(`[tenant-store] failed to read migrations dir: ${String(err)}`)
  }

  // 3. Verify hashes BEFORE running anything (fail-closed).
  for (const file of entries) {
    const expected = manifest[file]
    if (expected === undefined) {
      throw new Error(
        `[tenant-store] migration file "${file}" has no entry in manifest.json — ` +
          `run scripts/build-migration-manifest.mjs to regenerate the manifest.`,
      )
    }
    const buf = await readFile(path.join(MIGRATIONS_DIR, file))
    const actual = sha256hex(buf)
    if (actual !== expected) {
      throw new Error(
        `[tenant-store] manifest hash mismatch for ${file} — ` +
          `manifest says ${expected}, on-disk hash is ${actual}. ` +
          `Migration aborted (fail-closed). ` +
          `If you edited a migration file, run scripts/build-migration-manifest.mjs.`,
      )
    }
  }

  // 4. Run each migration in order. The DDL uses IF NOT EXISTS guards so
  //    re-running on an existing DB with the tables already present is a no-op.
  //    Use sql.begin() so that migrations containing BEGIN/COMMIT blocks are
  //    executed on a single dedicated connection (avoids UNSAFE_TRANSACTION
  //    from postgres-js when the pool has max > 1).
  for (const file of entries) {
    const sqlText = await readFile(path.join(MIGRATIONS_DIR, file), 'utf-8')
    // Strip any explicit BEGIN/COMMIT wrappers — sql.begin() manages the
    // transaction boundary itself, so a redundant BEGIN inside the block would
    // trigger UNSAFE_TRANSACTION on the reserved connection.
    const stripped = sqlText
      .replace(/^\s*BEGIN\s*;?\s*/im, '')
      .replace(/\s*COMMIT\s*;?\s*$/im, '')
    await sql.begin(async (tx) => {
      await tx.unsafe(stripped)
    })
  }
}

// ── public API ────────────────────────────────────────────────────────────────

/**
 * Return a ready postgres-js Sql instance for the given tenant, creating the
 * database and running migrations if this is the first contact.
 *
 * Identity guarantee: calling storeFor() twice with the same tenant.id returns
 * the SAME Sql instance (until the registry is reset or the pool is evicted
 * at the POOL_REGISTRY_MAX boundary).
 *
 * Identity BINDING: on every call the (id, slug) pair must be the one the
 * catalog holds — checked on the warm path against the registry entry's slug and
 * on a cold miss against the catalog — else TenantIdentityMismatchError, with no
 * database created and nothing upserted. The database name is derived from the
 * slug alone, so a pair the catalog does not bind must never reach it.
 *
 * @param tenant   Minimal tenant identity (id + slug).
 * @param options  Runtime config. In production the defaults (env vars) apply;
 *                 in tests, pass pgUrl / dbPrefix / _overrideManifest.
 */
export async function storeFor(tenant: TenantRef, options: StoreForOptions = {}): Promise<Sql> {
  // Checked BEFORE the cache lookup: after closeAllPools() the registry is empty, so
  // every call would otherwise fall through to opening a fresh pool behind the drain.
  if (_closing) throw new ShuttingDownError(`storeFor(${tenant.slug})`)

  // 1. Check the in-process pool cache first (hot path — DB already set up).
  //    The entry keeps the catalog slug: a warm hit is refused unless the
  //    request's slug is the bound one — without this the binding would be
  //    checked on a cold cache only.
  const existing = warmEntry(tenant)
  if (existing) {
    return existing.sql
  }

  const pgUrl = requireRuntimePgUrl(options.pgUrl, 'CONTENT_PG_URL')
  const dbPrefix = options.dbPrefix ?? 'content_'

  // The catalog comparison is on tenant_id::text (canonical lowercase): refuse
  // any other spelling before a catalog row or a database is touched.
  if (!TENANT_ID_TEXT.test(tenant.id)) throw new InvalidTenantIdError()

  // Validate slug BEFORE building any DB identifier (F2 — prevents identifier injection).
  assertValidSlug(tenant.slug)

  const dbName = tenantDbName(dbPrefix, tenant, pgUrl)

  // Concurrent first requests for one customer (and the other processes, below) must not each
  // create the database: one flight per (customer, server), everyone else awaits it.
  const key = firstContactKey(tenant, pgUrl, dbPrefix, options._overrideManifest)
  for (;;) {
    const running = _openFlights.get(key)
    if (running === undefined) break
    if (running.creating) return running.promise
    // A background attach is opening this customer. It never creates, so wait for it: a pool it hands
    // out is the one pool; a refusal (no row yet, no database yet) means this first contact goes on to
    // create. Whatever else it failed with, this request meets on its own flight.
    try {
      return await running.promise
    } catch {
      const warm = warmEntry(tenant)
      if (warm) return warm.sql
    }
  }
  return startFlight(key, true, () => openFirstContact(tenant, pgUrl, dbPrefix, dbName, options))
}

/** The cold path of storeFor: bind the catalog, create the database, migrate, register the pool. */
async function openFirstContact(
  tenant: TenantRef,
  pgUrl: string,
  dbPrefix: string,
  dbName: string,
  options: StoreForOptions,
): Promise<Sql> {
  // 2. Ensure the control DB + tenant_catalog table (idempotent).
  const ctrl = await ensureControlDb(pgUrl, dbPrefix)

  // 3. Bind (id, slug) in the catalog BEFORE any database is created.
  await claimCatalog(ctrl, tenant, dbName)

  // 4. Ensure the per-tenant DB exists.
  await ensureTenantDb(pgUrl, dbName)

  return openAndMigrate(tenant, pgUrl, dbName, options)
}

/** Open a pool to an existing tenant database, run the migrations, register the pool. */
async function openAndMigrate(
  tenant: TenantRef,
  pgUrl: string,
  dbName: string,
  options: StoreForOptions,
): Promise<Sql> {
  // 5. Open a pool to the tenant DB.
  const tenantUrl = dbUrlFor(pgUrl, dbName)
  const sql = postgres(tenantUrl, { max: 4, prepare: true, idle_timeout: 20, connect_timeout: 10 })

  // 6. Run migrations (verifies hashes; idempotent DDL). If hash verification
  //    fails, close the pool before rethrowing — no half-open pool left behind.
  try {
    await withAdvisoryLock(tenantUrl, FIRST_CONTACT_LOCK, () =>
      migrateWithRetry(() => runMigrations(sql, options._overrideManifest)),
    )
  } catch (err) {
    // bounded: a pool whose socket is already dead must not hold the open (and its flight) for ever
    await sql.end({ timeout: 5 }).catch(() => {})
    throw err
  }

  // 7. Register the pool with its bound slug (evicts LRU slot if at capacity).
  setPool(tenant.id, sql, tenant.slug)

  return sql
}

/**
 * `work` with a deadline: rejects with TenantProbeTimeoutError when it has not settled within
 * PROBE_TIMEOUT_MS. The timer is always cleared; a late settle of `work` is ignored.
 */
async function withDeadline<R>(work: PromiseLike<R>, what: string): Promise<R> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TenantProbeTimeoutError(what)), PROBE_TIMEOUT_MS)
  })
  try {
    return await Promise.race([work, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * End and unregister the pool `sql` of a customer, but only while the registry still holds THAT pool.
 * A request that re-created the pool while a background check was running owns the new one; ending it
 * would break the request that is using it.
 */
async function evictPoolIfRegistered(tenantId: string, sql: Sql): Promise<void> {
  if (_poolMap.get(tenantId)?.sql !== sql) return
  await evictTenantPools({ id: tenantId })
}

/** Whether the server holds a database of this name (read-only; nothing is created). */
async function databaseExists(adminUrl: string, dbName: string): Promise<boolean> {
  const admin = postgres(adminUrl, { max: 1, prepare: false, connect_timeout: 10, onnotice: () => {} })
  try {
    const rows = await withDeadline(
      admin<{ count: string }[]>`
        SELECT count(*) AS count FROM pg_database WHERE datname = ${dbName}
      `,
      'the database existence check',
    )
    return Number(rows[0].count) > 0
  } finally {
    await admin.end({ timeout: 5 }).catch(() => {})
  }
}

/**
 * The store of a customer that already exists, for the code that walks the leaf's own catalog
 * (the scheduler, the relay tick, the healthz probe). Same pool, same identity binding as
 * storeFor, but it only ATTACHES: it never inserts a catalog row and never creates a database.
 * Only the request path (storeFor) does that, because only a request proves a customer is there.
 *
 *   - no catalog row for the pair:   TenantNotProvisionedError (a row removed since the caller
 *                                    listed it, or a customer this leaf has never served);
 *   - row, but no database:          TenantDatabaseMissingError;
 *   - a pair the catalog binds otherwise: TenantIdentityMismatchError, as in storeFor.
 *
 * A pool already in the registry is checked on every call: the catalog row must still be there
 * and the database must still answer. When either is gone the pool is ended and removed, and
 * the refusal above is thrown. A probe that fails while the database exists is rethrown with
 * the pool kept.
 */
export async function storeForExisting(tenant: TenantRef, options: StoreForOptions = {}): Promise<Sql> {
  if (_closing) throw new ShuttingDownError(`storeForExisting(${tenant.slug})`)

  const pgUrl = requireRuntimePgUrl(options.pgUrl, 'CONTENT_PG_URL')
  const dbPrefix = options.dbPrefix ?? 'content_'
  if (!TENANT_ID_TEXT.test(tenant.id)) throw new InvalidTenantIdError()
  assertValidSlug(tenant.slug)
  const dbName = tenantDbName(dbPrefix, tenant, pgUrl)

  const ctrl = await ensureControlDb(pgUrl, dbPrefix)
  const existing = warmEntry(tenant)
  if (existing) {
    if ((await assertCatalogBinding(ctrl, tenant)) !== 1) {
      await evictPoolIfRegistered(tenant.id, existing.sql)
      throw new TenantNotProvisionedError(tenant)
    }
    try {
      await withDeadline(existing.sql`SELECT 1`, `the connection probe of tenant ${tenant.id}`)
    } catch (err) {
      if (err instanceof TenantProbeTimeoutError) {
        // A connection that died with the probe in flight: skipped for this pass. Whether the database
        // is gone is answered by the existence check below, never inferred from the silence.
        console.warn(`[tenant-store] ${err.message} - treated as a lost connection, the customer is skipped for this pass`)
      }
      if (await databaseExists(pgUrl, dbName)) throw err
      await evictPoolIfRegistered(tenant.id, existing.sql)
      throw new TenantDatabaseMissingError(tenant)
    }
    return existing.sql
  }

  // One flight per customer, shared with storeFor: a first request that is already creating it is
  // joined (this call creates nothing itself); otherwise this attach is the flight.
  const key = firstContactKey(tenant, pgUrl, dbPrefix, options._overrideManifest)
  const running = _openFlights.get(key)
  if (running !== undefined) return running.promise
  return startFlight(key, false, async () => {
    if ((await assertCatalogBinding(ctrl, tenant)) !== 1) throw new TenantNotProvisionedError(tenant)
    if (!(await databaseExists(pgUrl, dbName))) throw new TenantDatabaseMissingError(tenant)
    return openAndMigrate(tenant, pgUrl, dbName, options)
  })
}

// ── public: list tenants from the control catalog ─────────────────────────────

/**
 * List all tenants registered in the control DB catalog.
 *
 * Used by the scheduler (listTenants DI) and the /healthz/tenants handler.
 * Calls ensureControlDb() first (idempotent) so the control DB is initialized
 * on demand — safe to call at any point after boot.
 *
 * Returns an empty array (not an error) if the catalog exists but has no rows.
 */
export async function listTenants(options: StoreForOptions = {}): Promise<TenantRef[]> {
  const pgUrl = requireRuntimePgUrl(options.pgUrl, 'CONTENT_PG_URL')
  const dbPrefix = options.dbPrefix ?? 'content_'
  const ctrl = await ensureControlDb(pgUrl, dbPrefix)
  const rows = await ctrl<{ tenant_id: string; slug: string }[]>`
    SELECT tenant_id, slug FROM tenant_catalog ORDER BY created_at
  `
  // Tenancy D1 HARDENING-3: id + slug is everything the scheduler and relay
  // loops need. They used to read a `primary_host` column from here because
  // their kernel callbacks had to carry a hostname and they had no request to
  // read one from — the exact gap that made those loops fail closed until some
  // other request had taught this leaf the host. The callbacks carry the id now.
  return rows.map((r) => ({ id: r.tenant_id, slug: r.slug }))
}

// ── test helpers ──────────────────────────────────────────────────────────────

/**
 * Drain every pool, clear the registry, and reset the control DB connection.
 *
 * TEST-ONLY. Mirrors _resetPoolRegistryForTests() in pool-registry.ts.
 * Awaitable so tests can wait for drains to complete before dropping DBs.
 */
export async function _resetTenantStoreForTests(): Promise<void> {
  // Drain all tenant pools.
  const drains: Promise<void>[] = []
  for (const [, entry] of _poolMap) {
    drains.push(entry.sql.end().catch(() => {}))
  }
  _poolMap.clear()
  _nextOrder = 0
  // An explicit reset is not a capacity eviction: nothing is in flight, so the
  // deferred drains are cancelled and their pools ENDED here and now. Cancelling
  // the timer alone would orphan the handle - the evicted entry is already out
  // of _poolMap, so nothing else could ever end() it.
  drains.push(drainPendingNow().then(() => {}))
  _lastEvictionWarnAt.clear()
  _evictionCount = 0
  await Promise.all(drains)

  // Drain + reset the control DB connection.
  if (_controlSql !== null) {
    await _controlSql.end().catch(() => {})
    _controlSql = null
    _controlInitialized = false
  }
  _controlInitPromise = null
  // An integration test that exercised the shutdown path must not leave the
  // store latched shut for the next test in the file.
  _closing = false
  _lastOverflowWarnAt = null
  _overflowCount = 0

  // Clear the manifest cache so a fresh load happens on next call.
  _manifestCache = null
}
