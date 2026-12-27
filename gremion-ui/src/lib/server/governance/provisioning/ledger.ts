// src/lib/server/governance/provisioning/ledger.ts
import { getDb } from '../../db'
import { getRunner } from '../../db/tx'
import type { PgTransaction } from '../../db/tx'
import type { Subsystem, ResourceStatus } from './types'

/** P0.3a: a failing intent goes terminal (stops being due) after this wall-clock age,
 *  so a long-but-transient outage self-heals rather than being abandoned (count-based
 *  backoff plateaus at 1h, so count is the wrong terminal signal). Resettable on recovery. */
export const GIVE_UP_AFTER_SECONDS = 24 * 60 * 60

export interface ProvisioningResource {
  readonly id: string
  readonly org_unit_id: string
  readonly subsystem: Subsystem
  readonly external_id: string | null
  readonly status: ResourceStatus
  readonly attempts: number
  readonly next_attempt_at: Date | null
  readonly first_failed_at: Date | null
  readonly last_error: string | null
  readonly synced_at: Date | null
  readonly updated_at: Date
}

/** Create the ledger row for (unit, subsystem) if it does not exist. */
export async function ensureResourceRow(orgUnitId: string, subsystem: Subsystem): Promise<void> {
  await getDb()`
    INSERT INTO provisioning_resources (org_unit_id, subsystem)
    VALUES (${orgUnitId}, ${subsystem})
    ON CONFLICT (org_unit_id, subsystem) DO NOTHING`
}

/** Co-commit per-subsystem 'pending' rows with the org_unit insert (the atomic outbox enqueue).
 *  'pending' + next_attempt_at NULL = immediately due. Lazy getDb thunk (never call eagerly). */
export async function enqueueResources(
  tx: PgTransaction | undefined,
  orgUnitId: string,
  subsystems: readonly Subsystem[]
): Promise<void> {
  const sql = getRunner(tx, getDb)
  for (const subsystem of subsystems) {
    await sql`
      INSERT INTO provisioning_resources (org_unit_id, subsystem)
      VALUES (${orgUnitId}, ${subsystem})
      ON CONFLICT (org_unit_id, subsystem) DO NOTHING`
  }
}

/** FLOW-MSG-001 (TASK-009 lane B): removes the ledger row for (unit, subsystem).
 *  Paired with org-units-db.setSubsystemWanted(false) in one tx by releaseSubsystem —
 *  after this, listDueOrgUnitIds no longer sees the unit for this subsystem, so the
 *  worker never recreates what was just torn down. */
export async function detachResource(
  tx: PgTransaction | undefined, orgUnitId: string, subsystem: Subsystem
): Promise<void> {
  const sql = getRunner(tx, getDb)
  await sql`DELETE FROM provisioning_resources WHERE org_unit_id = ${orgUnitId} AND subsystem = ${subsystem}`
}

/** The ledger rows of a unit. `tx`: the caller's transaction, so that a caller that holds one asks the pool for no second connection. */
export async function getResources(orgUnitId: string, tx?: PgTransaction): Promise<readonly ProvisioningResource[]> {
  const sql = getRunner(tx, getDb)
  return (await sql`
    SELECT * FROM provisioning_resources WHERE org_unit_id = ${orgUnitId}`) as unknown as ProvisioningResource[]
}

export async function getResource(
  orgUnitId: string, subsystem: Subsystem
): Promise<ProvisioningResource | null> {
  const rows = await getDb()<ProvisioningResource[]>`
    SELECT * FROM provisioning_resources
    WHERE org_unit_id = ${orgUnitId} AND subsystem = ${subsystem}`
  return rows[0] ?? null
}

/** Marks the row ok with its external id. With `tx` it joins the caller's transaction (a restore that
 *  re-attaches a row must not leave a due 'pending' row without an external id if it dies half way). */
export async function markResourceOk(
  orgUnitId: string, subsystem: Subsystem, externalId: string, tx?: PgTransaction
): Promise<void> {
  const sql = getRunner(tx, getDb)
  await sql`
    UPDATE provisioning_resources SET
      status = 'ok', external_id = ${externalId}, last_error = NULL,
      next_attempt_at = NULL, synced_at = now(), updated_at = now(),
      first_failed_at = NULL, attempts = 0
    WHERE org_unit_id = ${orgUnitId} AND subsystem = ${subsystem}`
}

/** The row's mark: the value of `updated_at` as text, exact to the microsecond. A pass reads it before it calls the
 *  adapter and marks the row ok only while the mark is still the same (markResourceOkIfUnchanged). A change that
 *  re-marks the row (a rename asking for a resync, a failure, a member import) changes it. Null: no such row. */
export async function getResourceMark(orgUnitId: string, subsystem: Subsystem): Promise<string | null> {
  const rows = await getDb()<Array<{ mark: string }>>`
    SELECT updated_at::text AS mark FROM provisioning_resources
    WHERE org_unit_id = ${orgUnitId} AND subsystem = ${subsystem}`
  return rows[0]?.mark ?? null
}

/** markResourceOk, but only while the row still carries `mark` (see getResourceMark). The mark goes in as text and is
 *  cast in SQL: the driver would serialise a timestamptz parameter through a JS Date and lose the microseconds.
 *  False: the row was re-marked
 *  after the pass read it, so what the pass did may not cover the change; the row is left as it is, due again. */
export async function markResourceOkIfUnchanged(
  orgUnitId: string, subsystem: Subsystem, externalId: string, mark: string
): Promise<boolean> {
  const rows = await getDb()<Array<{ id: string }>>`
    UPDATE provisioning_resources SET
      status = 'ok', external_id = ${externalId}, last_error = NULL,
      next_attempt_at = NULL, synced_at = now(), updated_at = now(),
      first_failed_at = NULL, attempts = 0
    WHERE org_unit_id = ${orgUnitId} AND subsystem = ${subsystem} AND updated_at = (${mark}::text)::timestamptz
    RETURNING id`
  return rows.length > 0
}

/** Records an external id on the row and leaves status, retry state and mark alone. For an adapter that has
 *  made part of its resource and must not make it again if a later step fails: the row keeps the id while
 *  it is still pending or failed, the next attempt receives it as `existing`, and the removal paths
 *  (which treat any non-null external id as a live resource) reach it. Recording an id is not a change of
 *  what the row asks for, so `updated_at` stays (a pass compares it, see getResourceMark). With `tx` it joins
 *  the caller's transaction (a restore that puts back an id the row had before it was released). */
export async function recordResourceExternalId(
  orgUnitId: string, subsystem: Subsystem, externalId: string, tx?: PgTransaction
): Promise<void> {
  const sql = getRunner(tx, getDb)
  await sql`
    UPDATE provisioning_resources SET external_id = ${externalId}
    WHERE org_unit_id = ${orgUnitId} AND subsystem = ${subsystem}`
}

/** The units whose row holds this external id for this subsystem. */
export async function unitIdsHolding(subsystem: Subsystem, externalId: string): Promise<string[]> {
  const rows = await getDb()<Array<{ org_unit_id: string }>>`
    SELECT org_unit_id FROM provisioning_resources
    WHERE subsystem = ${subsystem} AND external_id = ${externalId}
    ORDER BY org_unit_id`
  return rows.map((row) => row.org_unit_id)
}

/** Whether the row of ANOTHER unit holds this external id for this subsystem, whatever that row's status. */
export async function resourceHeldByAnotherUnit(
  orgUnitId: string, subsystem: Subsystem, externalId: string, tx?: PgTransaction
): Promise<boolean> {
  const rows = await getRunner(tx, getDb)`
    SELECT 1 FROM provisioning_resources
    WHERE subsystem = ${subsystem} AND external_id = ${externalId} AND org_unit_id <> ${orgUnitId}
    LIMIT 1`
  return rows.length > 0
}

/** What the rows of OTHER units hold for this subsystem, whatever their status. A removal reads it to see whether
 *  the resource is this unit's alone; which part of an id names the resource is the adapter's matter. With `tx` it
 *  runs on the caller's transaction. */
export async function otherUnitResources(
  orgUnitId: string, subsystem: Subsystem, tx?: PgTransaction
): Promise<ReadonlyArray<{ readonly org_unit_id: string; readonly external_id: string }>> {
  return (await getRunner(tx, getDb)`
    SELECT org_unit_id, external_id FROM provisioning_resources
    WHERE subsystem = ${subsystem} AND org_unit_id <> ${orgUnitId} AND external_id IS NOT NULL
    ORDER BY org_unit_id`) as unknown as Array<{ org_unit_id: string; external_id: string }>
}

/** Records an external id on the unit's row unless another unit's row holds it (one resource, one unit). False:
 *  it is held, and nothing is written. The advisory lock on (subsystem, id), kept until the transaction ends, lets
 *  one of several units that ask at the same time have it, across processes. Like recordResourceExternalId it
 *  leaves status, retry state and mark alone. With `tx` it joins the caller's transaction. */
export async function claimResourceExternalId(
  orgUnitId: string, subsystem: Subsystem, externalId: string, tx?: PgTransaction
): Promise<boolean> {
  const claim = async (sql: PgTransaction): Promise<boolean> => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`provisioning:${subsystem}:${externalId}`}, 0))`
    if (await resourceHeldByAnotherUnit(orgUnitId, subsystem, externalId, sql)) return false
    await recordResourceExternalId(orgUnitId, subsystem, externalId, sql)
    return true
  }
  return tx ? claim(tx) : getDb().begin(claim)
}

/** Marks finished resources due again WITHOUT forgetting what they hold: status back to 'pending', retry state cleared,
 *  the external id kept, so the next pass hands it to the adapter as `existing`. For a change the adapter has to carry
 *  to an external resource that already exists (a renamed unit). Only rows that hold an external id: a row without one
 *  is not finished and is due anyway. Runs on the caller's transaction so it commits with the change that needs it. */
export async function requestResync(
  tx: PgTransaction | undefined, orgUnitId: string, subsystems: readonly Subsystem[]
): Promise<void> {
  if (subsystems.length === 0) return
  const sql = getRunner(tx, getDb)
  await sql`
    UPDATE provisioning_resources SET
      status = 'pending', last_error = NULL, attempts = 0,
      next_attempt_at = NULL, first_failed_at = NULL, updated_at = now()
    WHERE org_unit_id = ${orgUnitId} AND subsystem = ANY(${subsystems as string[]}) AND external_id IS NOT NULL`
}

/** Mark failed, increment attempts, and schedule the next retry with capped backoff. */
export async function markResourceFailed(
  orgUnitId: string, subsystem: Subsystem, error: string
): Promise<void> {
  await getDb()`
    UPDATE provisioning_resources SET
      status = 'failed', last_error = ${error.slice(0, 2000)},
      attempts = attempts + 1,
      next_attempt_at = now() + make_interval(
        secs => LEAST(3600, 30 * power(2, LEAST(attempts + 1, 12))::int)),
      first_failed_at = COALESCE(first_failed_at, now()),
      updated_at = now()
    WHERE org_unit_id = ${orgUnitId} AND subsystem = ${subsystem}`
}

/** For a change that a row which is not finished still has to get (an added member): the failure window starts again, so that a row the worker had
 *  given up (GIVE_UP_AFTER_SECONDS) is taken up once more. Status, id, reason and backoff stay; the mark changes, so a pass that is running does not
 *  mark the row finished over the change. False: there is no such row, or it is finished. */
export async function keepResourceDue(orgUnitId: string, subsystem: Subsystem): Promise<boolean> {
  const rows = await getDb()<Array<{ id: string }>>`
    UPDATE provisioning_resources SET first_failed_at = NULL, updated_at = now()
    WHERE org_unit_id = ${orgUnitId} AND subsystem = ${subsystem} AND status <> 'ok'
    RETURNING id`
  return rows.length > 0
}

/** Puts a due row off for an hour. For a row whose module is off: nothing can finish it now, and without this it
 *  would stay due and the worker would run the whole unit every minute. The row, its id and its mark stay, so a
 *  module that is switched on later gets its room or folder within the hour (or at once, with the next pass the app
 *  starts for the unit). A failed row keeps its status and attempts but its failure clock restarts (first_failed_at
 *  cleared): while the module is off nothing is failing, and a clock that kept running would make the row give up
 *  (GIVE_UP_AFTER_SECONDS) and never be retried once the module is on again. A finished row and a row that is not
 *  due yet are left alone. */
export async function postponeResource(orgUnitId: string, subsystem: Subsystem): Promise<void> {
  await getDb()`
    UPDATE provisioning_resources SET next_attempt_at = now() + interval '1 hour', first_failed_at = NULL
    WHERE org_unit_id = ${orgUnitId} AND subsystem = ${subsystem}
      AND status <> 'ok' AND (next_attempt_at IS NULL OR next_attempt_at <= now())`
}

/** Keeps a row for the time another system asks for (a 429). This is a wait and no failed attempt: status, attempts,
 *  reason and mark stay. The failure clock restarts as in postponeResource, so that the retry is not lost to
 *  GIVE_UP_AFTER_SECONDS. The wait is capped like the backoff. */
export async function deferResource(orgUnitId: string, subsystem: Subsystem, waitMs: number): Promise<void> {
  const seconds = Math.min(3600, Math.ceil(waitMs / 1000))
  await getDb()`
    UPDATE provisioning_resources SET next_attempt_at = now() + make_interval(secs => ${seconds}), first_failed_at = NULL
    WHERE org_unit_id = ${orgUnitId} AND subsystem = ${subsystem} AND status <> 'ok'`
}

/** Org-units with at least one non-ok resource whose retry time has arrived,
 *  excluding resources that have been failing longer than GIVE_UP_AFTER_SECONDS
 *  wall-clock (terminal — stops retry storms; resets on any successful recovery).
 *  In the order the units were made, so that a parent comes before the units made under it. */
export async function listDueOrgUnitIds(): Promise<readonly string[]> {
  const rows = await getDb()<Array<{ org_unit_id: string }>>`
    SELECT r.org_unit_id FROM provisioning_resources r JOIN org_units u ON u.id = r.org_unit_id
    WHERE r.status <> 'ok'
      AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= now())
      AND (r.first_failed_at IS NULL OR now() - r.first_failed_at < make_interval(secs => ${GIVE_UP_AFTER_SECONDS}))
    GROUP BY r.org_unit_id, u.created_at
    ORDER BY u.created_at, r.org_unit_id`
  return rows.map((r) => r.org_unit_id)
}
