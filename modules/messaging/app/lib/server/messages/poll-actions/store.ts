// The rows of poll_action: one per chat poll whose result does something. A run claims a row and every later
// write names its claim, so a run whose claim another one has taken over writes nothing. All times are the
// database's, because two versions of the app can run at once. The job that carries the rows out is worker.ts.
import type { JSONValue } from 'postgres'
import { getDb } from '$lib/server/db'
import { getRunner, type PgTransaction } from '$lib/server/db/tx'
import { RUN_DELAY_SECONDS, type PollActionPlan } from './rule'

/** How long a claim or a renewal keeps a row from other runs. */
const LEASE_MINUTES = 10

export interface ClaimedPollAction {
  id: string
  roomId: string
  eventId: string
  unitId: string
  /** null once the creator has been erased. */
  createdBy: string | null
  plan: PollActionPlan
  claim: string
  /** The first claim is 24 hours or more ago. */
  overdue: boolean
  decision: string | null
  outcome: string | null
  targetId: string | null
  /** YYYY-MM-DD */
  targetDay: string | null
}

/** The row of a new poll, due RUN_DELAY_SECONDS after its end. */
export async function insert(
  poll: { roomId: string; eventId: string; unitId: string; createdBy: string; plan: PollActionPlan; endsAt: Date },
  tx?: PgTransaction,
): Promise<string> {
  const sql = getRunner(tx, getDb)
  const [created] = await sql<{ id: string }[]>`
    INSERT INTO poll_action (room_id, event_id, unit_id, created_by, kind, plan, run_at)
    VALUES (${poll.roomId}, ${poll.eventId}, ${poll.unitId}, ${poll.createdBy}, ${poll.plan.kind},
            ${sql.json(poll.plan as unknown as JSONValue)}, ${poll.endsAt}::timestamptz + make_interval(secs => ${RUN_DELAY_SECONDS}))
    RETURNING id`
  return created!.id
}

/** Take the row that has been due longest, or null. A row another run is taking is skipped. */
export async function claim(): Promise<ClaimedPollAction | null> {
  const [taken] = await getDb()<ClaimedPollAction[]>`
    UPDATE poll_action
    SET claim = gen_random_uuid(),
        run_at = now() + make_interval(mins => ${LEASE_MINUTES}),
        give_up_at = COALESCE(give_up_at, now() + interval '24 hours')
    WHERE id = (SELECT id FROM poll_action WHERE run_at <= now() ORDER BY run_at FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING id, room_id AS "roomId", event_id AS "eventId", unit_id AS "unitId", created_by AS "createdBy",
              plan, claim, give_up_at <= now() AS overdue, decision, outcome, target_id AS "targetId",
              target_day::text AS "targetDay"`
  return taken ?? null
}

/** Keep the claim and look again in `minutes`. false: the claim is no longer ours. */
export async function renew(id: string, claimed: string, minutes: number = LEASE_MINUTES): Promise<boolean> {
  const done = await getDb()`
    UPDATE poll_action SET run_at = now() + make_interval(mins => ${minutes})
    WHERE id = ${id} AND claim = ${claimed}`
  return done.count === 1
}

/** The renewal directly before something is written for the creator: who that is now, null once erased. null
 *  as a whole: the claim is no longer ours, or it is already kept what happened (an attempt that was given up
 *  on can still be running). */
export async function renewToWrite(id: string, claimed: string): Promise<{ createdBy: string | null } | null> {
  const [held] = await getDb()<{ createdBy: string | null }[]>`
    UPDATE poll_action SET run_at = now() + make_interval(mins => ${LEASE_MINUTES})
    WHERE id = ${id} AND claim = ${claimed} AND outcome IS NULL
    RETURNING created_by AS "createdBy"`
  return held ?? null
}

/** Keep the winning answer before anything is written. Returns the decision that holds, which is the first
 *  one ever kept; null: the claim is no longer ours. */
export async function decide(id: string, claimed: string, answerId: string): Promise<string | null> {
  const [held] = await getDb()<{ decision: string }[]>`
    UPDATE poll_action SET decision = COALESCE(decision, ${answerId})
    WHERE id = ${id} AND claim = ${claimed}
    RETURNING decision`
  return held?.decision ?? null
}

/** Keep what happened; the row stays open until close. What is left is the message to the room: the row is
 *  given at least an hour more for it, also when its day is over. false: the claim is no longer ours, or an
 *  outcome is already kept. */
export async function recordOutcome(
  id: string,
  claimed: string,
  result: { outcome: string; targetId?: string; targetDay?: string },
  tx?: PgTransaction,
): Promise<boolean> {
  const sql = getRunner(tx, getDb)
  const done = await sql`
    UPDATE poll_action
    SET outcome = ${result.outcome}, target_id = ${result.targetId ?? null}, target_day = ${result.targetDay ?? null},
        give_up_at = GREATEST(give_up_at, now() + interval '1 hour')
    WHERE id = ${id} AND claim = ${claimed} AND outcome IS NULL`
  return done.count === 1
}

/** The last step: the row never runs again, and the creator and the choice are emptied. false: the claim is
 *  no longer ours. */
export async function close(id: string, claimed: string): Promise<boolean> {
  const done = await getDb()`
    UPDATE poll_action SET run_at = NULL, claim = NULL, created_by = NULL, plan = NULL
    WHERE id = ${id} AND claim = ${claimed}`
  return done.count === 1
}

/** A poll ended before its end date: look now. Only a row no run has ever claimed. */
export async function wake(roomId: string, eventId: string): Promise<void> {
  await getDb()`
    UPDATE poll_action SET run_at = now()
    WHERE room_id = ${roomId} AND event_id = ${eventId} AND give_up_at IS NULL AND run_at > now()`
}

/** What the card of a poll shows of its row. title is null once the row is closed. */
export interface PollActionRow {
  kind: PollActionPlan['kind']
  title: string | null
  outcome: string | null
  decision: string | null
  /** YYYY-MM-DD */
  targetDay: string | null
}

export async function stateOf(roomId: string, eventId: string): Promise<PollActionRow | null> {
  const [row] = await getDb()<PollActionRow[]>`
    SELECT kind, plan->>'title' AS title, outcome, decision, target_day::text AS "targetDay"
    FROM poll_action WHERE room_id = ${roomId} AND event_id = ${eventId}`
  return row ?? null
}

/** The poll is deleted. */
export async function remove(roomId: string, eventId: string): Promise<void> {
  await getDb()`DELETE FROM poll_action WHERE room_id = ${roomId} AND event_id = ${eventId}`
}
