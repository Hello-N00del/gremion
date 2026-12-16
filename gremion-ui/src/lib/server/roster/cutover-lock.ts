// The roster write fence of the app, in one place (user management, U3; used by the cutover in U7 and
// by every roster writer in U10a).
//
//   withRosterWriteLock(tx, fn)   every roster WRITE: takes the SHARED advisory lock for the
//                                 transaction, refuses while a cutover run is in progress (app mode),
//                                 reads roster.source FRESH from the database (never the 5 s cache),
//                                 and hands fn the source it must write to.
//   withCutoverLock(tx, fn)       the cutover's flip and rollback, and the START of a run (the check that no
//                                 other run is in progress and the insert of its row): the EXCLUSIVE lock. It
//                                 waits for every writer that holds the shared one and blocks every new one, so
//                                 between "verified" and "flipped" nothing writes the legacy tables.
//   takeRosterLock(tx)            the SHARED lock and the source read fresh behind it, without the check for a
//                                 running cutover: the backfill transaction of a run takes it. A flip or a rollback
//                                 and that transaction exclude each other, while a roster writer still gets the
//                                 shared lock at once and is refused by the running row instead of waiting.
//   assertNoCutoverRunning(tx)    a run that is in progress (roster_cutover_run.state = 'running')
//                                 refuses legacy writes with `cutover_running` (retryable).
//   setRosterWriter(tx, who)      names the session as one of the writers the freeze trigger lets
//                                 through (migration 0068): `erasure`, `structure`, `rollback`.
//
// The database is the last fence: legacy_roster_freeze() reads the flag uncached on every write to
// the legacy roster tables and raises `roster_frozen` (SQLSTATE 55000) once it says `kernel`. A stale
// cache can therefore make a write fail loudly (isRosterFrozenError), never lose it.
//
// All three need a TRANSACTION: an advisory transaction lock and a transaction-local setting end
// with it. One advisory key serves the whole database (one customer per database).
import { getRolloutFresh, type RosterSource } from '$lib/server/rollout'
import type { PgTransaction, SqlRunner } from '$lib/server/db/tx'

/**
 * hashtextextended of this literal is the advisory key; one value for the shared and the exclusive form.
 * legacy_roster_freeze() (migration 0068) takes the SHARED form of the same key: a test pins the two literals together.
 */
export const ROSTER_LOCK_NAME = 'gremion:roster-cutover'

/** A run still `running` after this long is taken as dead: it must not block the writers for ever. */
export const CUTOVER_RUN_STALE_MINUTES = 30

/** The writers the freeze trigger lets through (0068). */
export type RosterWriter = 'erasure' | 'structure' | 'rollback'
const ROSTER_WRITERS: readonly string[] = ['erasure', 'structure', 'rollback']

export class RosterLockError extends Error {
  override name = 'RosterLockError'
  constructor(
    readonly code: 'cutover_running',
    message: string,
  ) {
    super(message)
  }
}

/** True for the error legacy_roster_freeze() raises. */
export function isRosterFrozenError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null
  return !!e && typeof e === 'object' && e.code === '55000' && e.message === 'roster_frozen'
}

/** Names this transaction as a writer the freeze lets through. Transaction-local: it ends with `tx`. */
export async function setRosterWriter(tx: PgTransaction, writer: RosterWriter): Promise<void> {
  if (!ROSTER_WRITERS.includes(writer)) throw new RangeError(`not a roster writer: ${JSON.stringify(writer)} (${ROSTER_WRITERS.join(' | ')})`)
  await tx`SELECT set_config('gremion.roster_writer', ${writer}, true)`
}

/** Throws RosterLockError('cutover_running') while a cutover run is in progress. */
export async function assertNoCutoverRunning(tx: SqlRunner): Promise<void> {
  const rows = (await tx`
    SELECT 1 AS running FROM roster_cutover_run
     WHERE state = 'running' AND finished_at IS NULL
       AND started_at > now() - make_interval(mins => ${CUTOVER_RUN_STALE_MINUTES})
     LIMIT 1`) as unknown as unknown[]
  if (rows.length > 0) throw new RosterLockError('cutover_running', 'a roster cutover is in progress: the roster cannot be written now, retry shortly')
}

/** Takes the shared lock for the rest of the transaction and answers the source as it is behind it (read fresh: a flip that held the lock is seen). */
export async function takeRosterLock(tx: PgTransaction): Promise<RosterSource> {
  await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended(${ROSTER_LOCK_NAME}, 0))`
  return getRolloutFresh('roster.source', tx)
}

/**
 * Runs a roster write under the shared lock. `fn` gets the source read fresh inside the lock: `app`
 * writes today's tables, `kernel` writes through the kernel path. In `app` mode a running cutover
 * refuses the write; in `kernel` mode the lock alone orders it behind a flip or rollback.
 */
export async function withRosterWriteLock<T>(tx: PgTransaction, fn: (source: RosterSource) => Promise<T>): Promise<T> {
  const source = await takeRosterLock(tx)
  if (source === 'app') await assertNoCutoverRunning(tx)
  return fn(source)
}

/** Runs `fn` under the exclusive lock: the cutover's flip and rollback, and the start of a run. */
export async function withCutoverLock<T>(tx: PgTransaction, fn: () => Promise<T>): Promise<T> {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${ROSTER_LOCK_NAME}, 0))`
  return fn()
}
