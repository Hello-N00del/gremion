// The write fence of the roster port (user management, U10a; Review Focus 6).
//
// EVERY roster write function (governance/org-units-db.ts, governance/governance-db.ts, roster/unit-writer.ts) runs through `rosterWrite`:
//
//   1. a transaction takes the SHARED roster lock (cutover-lock.ts) and reads `roster.source` FRESH inside it. A flip or a rollback holds the
//      exclusive lock, so the source cannot change between this read and the end of the write, and a cutover waits for a write in flight.
//   2. `app`: today's SQL runs on that transaction, after a running cutover was refused (`cutover_running`, retryable).
//      `kernel`: the write goes to the kernel API as the signed-in person (kernel-writes.ts). A caller whose cached flag still said `app`
//      lands here as well: the fresh read decides, never the cache. The transaction holds nothing but the advisory lock (no row of idt, no row
//      of the roster tables), so the kernel's own transaction never waits for it; the HTTP timeout bounds how long it is held.
//   3. a `roster_frozen` from the database (the trigger behind the lock) clears the flag cache and answers 503, retryable: nothing is lost.
//
// Lookups and Keycloak reads of the kernel branch run BEFORE the lock (`prepare`, only when the cached flag already says `kernel`), so the
// transaction is not idle while a slow directory answers and never asks the pool for a second connection while it holds one (a pool full of such
// transactions would wait for itself). When the cache was stale and the fence owns the transaction, the stale flag is forgotten, the transaction is
// given up and the whole write starts again with the lookups before the lock. A caller's own transaction (`tx`) already holds a connection, so the
// fence takes no second one for it: no cached flag read, `prepare` runs inside the lock and is handed `tx` to read on.
//
// What happens AFTER a kernel write (the realm projection, the audit entries) is the caller's, outside the transaction: a failure there never
// makes a write that was done look failed.
import { getDb } from '$lib/server/db'
import type { PgTransaction } from '$lib/server/db/tx'
import { getRequestStore } from '$lib/rights/request-store'
import { getRollout, invalidateRolloutCache } from '$lib/server/rollout'
import { isRosterFrozenError, RosterLockError, withRosterWriteLock } from './cutover-lock'
import { KernelWriteError, kernelWriteErrorBody, kernelWrites, type KernelWrites } from './kernel-writes'

// ---- errors -----------------------------------------------------------------------------------------------------------

export type RosterPortCode =
  | 'roster_frozen'
  | 'cutover_running'
  | 'unit_not_in_kernel'
  | 'office_unknown'
  | 'office_retired'
  | 'person_unknown'
  | 'account_disabled'
  | 'roster_not_cut_over'
  | 'use_create_committee'
  | 'use_delete_committee'
  | 'membership_type_change_unsupported'
  | 'outcome_unknown'
  // the committee API (U10b)
  | 'committee_id_unknown'
  | 'committee_exists'
  | 'committee_mismatch'
  | 'org_unit_cycle'
  | 'parent_other_body'
  | 'parent_root_not_supported'
  | 'mirror_write_failed'
  | 'holder_not_replaceable'
  | 'voting_required'
  | 'term_end_past'
  | 'self_grant'
  // office titles (governance/office-title.ts)
  | 'office_title_reserved'

const PORT_STATUS: Record<RosterPortCode, number> = {
  roster_frozen: 503,
  cutover_running: 503,
  unit_not_in_kernel: 409,
  office_unknown: 404,
  office_retired: 409,
  person_unknown: 422,
  account_disabled: 422,
  roster_not_cut_over: 409,
  use_create_committee: 409,
  use_delete_committee: 409,
  membership_type_change_unsupported: 409,
  outcome_unknown: 502,
  committee_id_unknown: 409,
  committee_exists: 409,
  committee_mismatch: 409,
  org_unit_cycle: 409,
  parent_other_body: 409,
  parent_root_not_supported: 409,
  mirror_write_failed: 502,
  holder_not_replaceable: 409,
  voting_required: 422,
  term_end_past: 422,
  self_grant: 403,
  office_title_reserved: 422,
}

/** A refusal of the roster port itself (not of the kernel): a stable code, a status, and for the retryable ones `retryable`. */
export class RosterPortError extends Error {
  override name = 'RosterPortError'
  readonly status: number
  constructor(
    readonly code: RosterPortCode,
    readonly extra: Readonly<Record<string, string>> = {},
  ) {
    super(code)
    this.status = PORT_STATUS[code]
  }
  get retryable(): boolean {
    return this.code === 'roster_frozen' || this.code === 'cutover_running' || this.code === 'outcome_unknown' || this.code === 'mirror_write_failed'
  }
}

/** What an answer for a failed roster write says: a status and a JSON body. A page action (which cannot return a Response) uses this directly. */
export interface RosterWriteFailure {
  status: number
  body: Record<string, unknown>
}

/**
 * The status and the body of any failure of a roster write the port knows (the kernel's, the fence's, the port's), or null for an error that is
 * none of them. `outcomeUnknown: true` is present exactly when the write may have been done (a page then tells the person to look before they
 * repeat); every other field is the one the port always had. `outcome_unknown` of a create carries `committeeId`.
 */
export function rosterWriteFailure(err: unknown): RosterWriteFailure | null {
  if (err instanceof KernelWriteError) return { status: err.status, body: kernelWriteErrorBody(err) }
  if (err instanceof RosterLockError) err = new RosterPortError('cutover_running')
  if (err instanceof RosterPortError) {
    return {
      status: err.status,
      body: { success: false, code: err.code, error: err.code, retryable: err.retryable, ...(err.code === 'outcome_unknown' ? { outcomeUnknown: true } : {}), ...err.extra },
    }
  }
  return null
}

/**
 * A Response for any failure of a roster write the port knows (the kernel's, the fence's, the port's), or null for an error that is none of
 * them. The routes of U10b answer with this; a thrown error that nobody maps would be a 500.
 */
export function rosterWriteErrorResponse(err: unknown): Response | null {
  const f = rosterWriteFailure(err)
  return f === null ? null : new Response(JSON.stringify(f.body), { status: f.status, headers: { 'content-type': 'application/json' } })
}

// ---- the actor ---------------------------------------------------------------------------------------------------------

/** The `sub` of the signed-in person from the access token of the request, or null. The token came from this app's own session. */
export function actorSubject(): string | null {
  const token = getRequestStore()?.accessToken
  if (typeof token !== 'string') return null
  const part = token.split('.')[1]
  if (part === undefined) return null
  try {
    const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { sub?: unknown }
    return typeof claims.sub === 'string' && claims.sub.length > 0 && claims.sub.length <= 255 ? claims.sub : null
  } catch {
    return null
  }
}

// ---- what a write that WAS done has to say -------------------------------------------------------------------------------

export interface RosterWarning {
  /**
   * `projection_failed`: the roster write stands, the realm roles of the person could not be brought in line; the next call retries.
   * `term_end_kept`: a placement of a person whose stored term has an end was asked with no end: the kernel keeps the stored end (an omitted end is
   * "no end given", not "remove the end"); `detail` is `membership`.
   * `audit_failed`: the act was done and its audit entry could not be written.
   * `group_move_failed`: a committee was moved and its sign-in group was not moved under the new parent's group.
   */
  code: 'projection_failed' | 'term_end_kept' | 'audit_failed' | 'group_move_failed'
  /** projection_failed: keycloak_failed | realm_role_missing | sessions_not_ended | projection_error; term_end_kept: membership; audit_failed: the field of the
   *  entry; group_move_failed: parent_without_group, held_by_another_unit, platform_group, or the class of the error */
  detail: string
  /** the person the warning is about; an `audit_failed` warning names no person */
  personId?: string
}

const warnings = new WeakMap<object, RosterWarning[]>()

/** Records a warning for the current request (a write that was done, with something left to retry). Outside a request it is only logged. */
export function reportRosterWarning(w: RosterWarning): void {
  console.error(`[roster] a roster write stands, but ${w.code} (${w.detail})`)
  const store = getRequestStore()
  if (!store) return
  const list = warnings.get(store) ?? []
  list.push(w)
  warnings.set(store, list)
}

/** The warnings of the current request so far, and clears them: a route that answers 2xx adds them to its answer. */
export function takeRosterWarnings(): RosterWarning[] {
  const store = getRequestStore()
  if (!store) return []
  const list = warnings.get(store) ?? []
  warnings.delete(store)
  return list
}

// ---- the fence -------------------------------------------------------------------------------------------------------------

export interface RosterWriteHandlers<T, P> {
  /** `app`: today's SQL, on the transaction that holds the shared lock */
  app(tx: PgTransaction): Promise<T>
  /** the kernel branch makes no kernel call (it only notes that the source is `kernel`): no signed-in request is needed for it */
  noKernelCall?: boolean
  /** `kernel`: lookups and directory reads; run before the lock when the cached flag says `kernel`, inside it otherwise. With a caller's transaction it
   *  gets that `tx` and reads on it, never through the pool */
  prepare?(tx?: PgTransaction): Promise<P>
  /** `kernel`: the writes, as the signed-in person. `tx` holds the shared lock and nothing else: read nothing through it */
  kernel(kw: KernelWrites, prepared: P): Promise<T>
}

type Prepared<P> = { ok: true; value: P } | { ok: false; error: unknown }

/** Thrown inside the fence's own transaction when the cached flag said `app` and the lock says `kernel`: start again with a fresh flag. */
class StaleSource extends Error {}
const MAX_STALE_RESTARTS = 2

/**
 * Runs one roster write behind the fence. `tx` is the caller's transaction when it has one (the lock then lasts until the caller's transaction
 * ends); without one the fence opens its own. A kernel write needs a signed-in request: with none, `no_request_context`, before any kernel call.
 */
export async function rosterWrite<T, P = undefined>(tx: PgTransaction | undefined, h: RosterWriteHandlers<T, P>): Promise<T> {
  for (let restarts = 0; ; restarts++) {
    let prepared: Prepared<P> | undefined
    if (!tx && h.prepare && (await getRollout('roster.source')) === 'kernel') {
      // an error here counts only if the lock then confirms `kernel`: a customer that was rolled back to `app` in between never needed the lookup
      prepared = await h.prepare().then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }))
    }
    const run = (t: PgTransaction): Promise<T> =>
      withRosterWriteLock(t, async (source) => {
        if (source === 'app') return h.app(t)
        const kw = h.noKernelCall ? (undefined as never) : kernelWrites()
        if (prepared === undefined && h.prepare && !tx && restarts < MAX_STALE_RESTARTS) {
          // the cache was stale: the lookups belong before the lock, not on a second connection while this one holds the lock
          invalidateRolloutCache('roster.source')
          throw new StaleSource()
        }
        if (prepared === undefined) prepared = h.prepare ? await h.prepare(tx).then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error })) : { ok: true as const, value: undefined as P }
        if (!prepared.ok) throw prepared.error
        return h.kernel(kw, prepared.value)
      })
    try {
      return tx ? await run(tx) : ((await getDb().begin(run)) as T)
    } catch (err) {
      if (err instanceof StaleSource) continue
      if (isRosterFrozenError(err)) {
        // the database fence stopped a write: the cached flag is stale. Forget it; the caller may retry at once
        invalidateRolloutCache('roster.source')
        throw new RosterPortError('roster_frozen')
      }
      if (err instanceof RosterLockError) throw new RosterPortError('cutover_running')
      throw err
    }
  }
}
