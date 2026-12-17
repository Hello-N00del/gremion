// Per-customer rollout flags (user management, U3). The table is `rollout_flag` (migration 0068):
//
//   roster.source        'app' (default) | 'kernel'   where the roster is read and written
//   rights.mode.<module> 'shadow' (default) | 'decide'  whether the new rights check only runs beside
//                                                       the old one or decides, per module
//
// TWO READS, ONE RULE.
//   getRollout(key)            for READERS only. A per-request memo (withRolloutMemo, so one request
//                              never sees a flag flip half way) in front of a 5 s process cache.
//   getRolloutFresh(key, tx)   for every roster WRITE. No cache: the writer reads it inside the shared
//                              roster lock (roster/cutover-lock.ts), so a cutover that committed a
//                              moment ago is seen at once. The database trigger legacy_roster_freeze
//                              (0068) is the fence behind it, so a stale cache can make a write fail
//                              loudly, never lose it.
//
// A read that fails THROWS. It never answers the default: `app` would point a customer whose roster
// moved at the frozen legacy tables.
import { AsyncLocalStorage } from 'node:async_hooks'
import { getDb } from '$lib/server/db'
import type { SqlRunner } from '$lib/server/db/tx'
import { requireTenant } from '$lib/server/tenant/context'

export type RosterSource = 'app' | 'kernel'
export type RightsMode = 'shadow' | 'decide'
export type RosterSourceKey = 'roster.source'
export type RightsModeKey = `rights.mode.${string}`
export type RolloutKey = RosterSourceKey | RightsModeKey
export type RolloutValue<K extends RolloutKey> = K extends RosterSourceKey ? RosterSource : RightsMode

/** How long a process may keep a flag it has read. */
export const ROLLOUT_CACHE_MS = 5_000

const MODULE_ID = /^[a-z][a-z0-9_-]{0,39}$/
const ROSTER_VALUES: readonly string[] = ['app', 'kernel']
const RIGHTS_VALUES: readonly string[] = ['shadow', 'decide']

/** The values a key may hold, or null when the key is not a rollout key. */
function allowedValues(key: string): readonly string[] | null {
  if (key === 'roster.source') return ROSTER_VALUES
  if (key.startsWith('rights.mode.') && MODULE_ID.test(key.slice('rights.mode.'.length))) return RIGHTS_VALUES
  return null
}

function defaultOf(key: RolloutKey): string {
  return key === 'roster.source' ? 'app' : 'shadow'
}

function assertKey(key: string): readonly string[] {
  const allowed = allowedValues(key)
  if (allowed === null) throw new RangeError(`not a rollout key: ${JSON.stringify(key)} (roster.source or rights.mode.<module>)`)
  return allowed
}

function checked(key: RolloutKey, value: unknown): string {
  const allowed = assertKey(key)
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new RangeError(`${key} does not take ${JSON.stringify(value)} (${allowed.join(' | ')})`)
  }
  return value
}

async function readRow(sql: SqlRunner, key: RolloutKey): Promise<string> {
  const rows = (await sql`SELECT value FROM rollout_flag WHERE key = ${key}`) as { value: string }[]
  const stored = rows[0]?.value
  if (stored === undefined) return defaultOf(key)
  return checked(key, stored)
}

// ---- readers -----------------------------------------------------------------------------

const processCache = new Map<string, { value: string; at: number }>()
// the memo holds the PROMISE of the first read, stored before it is awaited: two loads of one request that
// run in parallel share one read and so one answer
const requestMemo = new AsyncLocalStorage<Map<string, Promise<string>>>()

const cacheKey = (tenantId: string, key: string) => `${tenantId}\u0000${key}`

/**
 * Runs `fn` with a per-request memo: inside it every getRollout(key) answers what it answered first.
 * The request handler wraps its work in this (U5 opens it from hooks.server.ts).
 */
export function withRolloutMemo<T>(fn: () => Promise<T>): Promise<T> {
  return requestMemo.run(new Map(), fn)
}

export async function getRollout(key: RosterSourceKey): Promise<RosterSource>
export async function getRollout(key: RightsModeKey): Promise<RightsMode>
export async function getRollout(key: RolloutKey): Promise<RosterSource | RightsMode> {
  assertKey(key)
  const tenantId = requireTenant().id
  const ck = cacheKey(tenantId, key)
  const memo = requestMemo.getStore()
  const memoed = memo?.get(ck)
  if (memoed !== undefined) return (await memoed) as RosterSource | RightsMode
  const pending = readCached(ck, key)
  memo?.set(ck, pending)
  try {
    return (await pending) as RosterSource | RightsMode
  } catch (err) {
    // a failed read is not an answer: the next read of this request asks again
    if (memo?.get(ck) === pending) memo.delete(ck)
    throw err
  }
}

async function readCached(ck: string, key: RolloutKey): Promise<string> {
  const hit = processCache.get(ck)
  if (hit && Date.now() - hit.at < ROLLOUT_CACHE_MS) return hit.value
  const value = await readRow(getDb() as unknown as SqlRunner, key)
  processCache.set(ck, { value, at: Date.now() })
  return value
}

/**
 * The flag as the database holds it NOW, on the caller's transaction or connection. For every
 * roster write, inside the shared roster lock. Never reads or fills the cache.
 */
export async function getRolloutFresh(key: RosterSourceKey, tx: SqlRunner): Promise<RosterSource>
export async function getRolloutFresh(key: RightsModeKey, tx: SqlRunner): Promise<RightsMode>
export async function getRolloutFresh(key: RolloutKey, tx: SqlRunner): Promise<RosterSource | RightsMode> {
  assertKey(key)
  return (await readRow(tx, key)) as RosterSource | RightsMode
}

// ---- writer ------------------------------------------------------------------------------

/**
 * Sets a flag. Written only by the roster cutover route (roster.source) and by the rights-mode route
 * (rights.mode.<module>); the caller audits it. `tx` is the caller's transaction (the cutover flips
 * the flag inside its exclusive lock); without one the write is its own statement.
 */
export async function setRollout<K extends RolloutKey>(key: K, value: RolloutValue<K>, actor: string, tx?: SqlRunner): Promise<void> {
  const v = checked(key, value)
  if (typeof actor !== 'string' || actor.trim() === '') throw new RangeError('setRollout needs an actor (who set the flag)')
  const sql = tx ?? (getDb() as unknown as SqlRunner)
  await sql`
    INSERT INTO rollout_flag (key, value, set_by, set_at) VALUES (${key}, ${v}, ${actor}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, set_by = EXCLUDED.set_by, set_at = now()`
  // the entry is dropped, never set: inside a caller's transaction that may still roll back, the value
  // is not known to be committed. A cached read in this process (getRollout asks the database outside
  // the caller's transaction) can therefore still answer the old value for up to ROLLOUT_CACHE_MS
  // after the commit; code that must act on the new value reads it with getRolloutFresh, and the
  // database fence (legacy_roster_freeze) does not depend on this cache at all.
  const ck = cacheKey(requireTenant().id, key)
  processCache.delete(ck)
  requestMemo.getStore()?.delete(ck)
}

/**
 * Forgets one cached flag of the current tenant, in the process cache and the request memo. A writer calls it when the database fence
 * (legacy_roster_freeze) stopped a write: the flag moved and this process still believes the old value.
 */
export function invalidateRolloutCache(key: RolloutKey): void {
  assertKey(key)
  const ck = cacheKey(requireTenant().id, key)
  processCache.delete(ck)
  requestMemo.getStore()?.delete(ck)
}

/** Test-only: forgets every cached flag. */
export function resetRolloutCacheForTest(): void {
  processCache.clear()
}
