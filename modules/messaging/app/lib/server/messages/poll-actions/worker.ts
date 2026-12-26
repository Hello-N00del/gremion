// The job that carries out the polls with an action. Each run takes the due rows of one customer one at a
// time and, once the poll of a row has ended, enters the winning date into the calendar and tells the room.
// Every step can be repeated after a crash: the winning answer is kept before anything is written, the event
// is looked up before it is created, the message is sent under the id of the row, and every write names the
// claim of the run.
import { writeAuditEntry } from '$lib/server/audit-db'
import { getCalendarBackend } from '$lib/server/calendar/backend'
import { getDb } from '$lib/server/db'
import { isMemberOf } from '$lib/server/governance/org-units-db'
import { getResource } from '$lib/server/governance/provisioning/ledger'
import { getKeycloakAdminClientForCurrentTenant } from '$lib/server/keycloak-admin'
import { moduleStateForCurrentTenant } from '$lib/server/module-gate'
import { tlog } from '$lib/server/observability/tenant-log'
import { withBotAdminRetry } from '../admin/archive-power-levels'
import { getMatrixClient } from '../matrix-client'
import { POLL_START } from '../polls/poll-events'
import { tallyPoll } from '../polls/poll-tally'
import { eventDescription, roomMessage, type PollOutcome } from './message'
import { decidePoll, type PollActionPlan } from './rule'
import { claim, close, decide, recordOutcome, renew, renewToWrite, type ClaimedPollAction } from './store'

const ROWS_PER_RUN = 20
/** A request to the chat server has no time limit of its own; after this the run goes on to the next row. */
const ROW_LIMIT_MS = 2 * 60_000
const RETRY_MINUTES = 5
const AUDIT_ACTOR = 'poll-service'

type MeetingPlan = Extract<PollActionPlan, { kind: 'meeting' }>

interface Result {
  outcome: PollOutcome
  targetId?: string
  targetDay?: string
}

/** YYYY-MM-DD of the German day, which the calendar opens at. */
const germanDay = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(at)
const reason = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** Keep what happened together with its audit entry. false: the claim is no longer ours. */
async function settle(row: ClaimedPollAction, result: Result): Promise<boolean> {
  const kept = await getDb().begin(async (tx) => {
    if (!(await recordOutcome(row.id, row.claim, result, tx))) return false
    const ids = [row.unitId, row.roomId, row.eventId, row.plan.kind, result.outcome, ...(result.targetId ? [result.targetId] : [])]
    await writeAuditEntry({ userId: AUDIT_ACTOR, field: 'messages.poll.action', oldValue: null, newValue: ids.join(':') }, tx)
    return true
  })
  if (kept) {
    row.outcome = result.outcome
    // the store gives what is left, the message, at least an hour from here
    row.overdue = false
  }
  return kept
}

/** Close a row whose outcome is kept and whose message has been tried for as long as it is. */
async function giveUp(row: ClaimedPollAction): Promise<void> {
  tlog('error', '[poll-actions] giving up on a row: the room may not have been told', { id: row.id, outcome: row.outcome })
  await close(row.id, row.claim)
}

/** Not possible yet: look again in five minutes. A day after the first attempt the row ends with `atLast`. */
async function notYet(row: ClaimedPollAction, atLast: PollOutcome): Promise<Result | null> {
  if (row.overdue) return { outcome: atLast }
  await renew(row.id, row.claim, RETRY_MINUTES)
  return null
}

/** The creator could still make the entry by hand: a member of the committee with a working account. */
async function mayStillEnter(userId: string | null, unitId: string): Promise<boolean> {
  if (userId === null || !(await isMemberOf(unitId, userId))) return false
  try {
    return (await getKeycloakAdminClientForCurrentTenant().getUser(userId)).enabled === true
  } catch (err) {
    if (err instanceof Error && err.message === 'User not found') return false
    throw err
  }
}

/** Put the date of the winning answer into the calendar, where that can be done. */
async function enter(row: ClaimedPollAction, plan: MeetingPlan, answerId: string): Promise<Result | null> {
  const calendarModule = await moduleStateForCurrentTenant('calendar')
  if (!calendarModule.served) {
    // a switch that cannot be read is not off
    if (calendarModule.reason === 'unavailable') throw new Error('whether the calendar is switched on cannot be read')
    return { outcome: 'module_off' }
  }
  const startAt = new Date(plan.starts[answerId]!)
  const entered = (event: { id: string }): Result => ({ outcome: 'entered', targetId: event.id, targetDay: germanDay(startAt) })
  const calendar = getCalendarBackend()
  const externalId = `poll:${row.id}`
  // Before anything about the creator: an earlier attempt may have created the event and lost the answer.
  const made = await calendar.findEventByExternalId('manual', externalId)
  if (made) return entered(made)
  if (startAt.getTime() <= Date.now()) return { outcome: 'past' }
  if (!(await mayStillEnter(row.createdBy, row.unitId))) return { outcome: 'creator_gone' }
  // the type the calendar is seeded with, found by its stored name; an event without one where it was removed
  const type = (await calendar.listEventTypes()).find((candidate) => candidate.name === 'Treffen')
  // Directly before the write: the claim is still ours, and the creator has not been erased meanwhile.
  const held = await renewToWrite(row.id, row.claim)
  if (!held) return null
  if (held.createdBy === null) return { outcome: 'creator_gone' }
  return entered(
    await calendar.createEvent({
      title: plan.title,
      description: eventDescription(),
      location: plan.place || null,
      startAt,
      endAt: new Date(startAt.getTime() + plan.minutes * 60_000),
      allDay: false,
      isPublic: false,
      eventTypeId: type?.id ?? null,
      isMultiCommittee: false,
      createdBy: held.createdBy,
      source: 'manual',
      externalId,
      committeeIds: [row.unitId],
      recurrence: null,
    }),
  )
}

/** What became of the poll of a row; null: not known yet, or the row is no longer ours. */
async function outcomeOf(row: ClaimedPollAction, plan: MeetingPlan): Promise<Result | null> {
  const chat = getMatrixClient()
  // The start event first: it tells a deleted poll from one the chat does not find, getPoll does not.
  const start = await withBotAdminRetry(row.roomId, () => chat.getEventAsAdmin(row.roomId, row.eventId))
  if (!start) return notYet(row, 'poll_gone')
  if (start.deleted || start.type !== POLL_START) return { outcome: 'poll_gone' }
  if (row.decision === null) {
    const poll = await withBotAdminRetry(row.roomId, () => chat.getPollAsAdmin(row.roomId, row.eventId))
    // endedAt is what pollEndedAt says; the date of the row only said when to look
    if (!poll || poll.endedAt === null) return notYet(row, 'no_result')
    const verdict = decidePoll(plan, tallyPoll(poll, '', false), new Date())
    if (verdict.result !== 'answer' && verdict.result !== 'past') return { outcome: 'too_few' }
    row.decision = await decide(row.id, row.claim, verdict.answerId)
    if (row.decision === null) return null
    // Nothing can have been written for a date that was past when it was chosen.
    if (verdict.result === 'past') return { outcome: 'past' }
  }
  return enter(row, plan, row.decision)
}

async function carryOut(row: ClaimedPollAction): Promise<void> {
  const plan = row.plan
  // A task comes with a later version. The claim runs out, and a version that knows the kind takes the row.
  if (plan.kind !== 'meeting') return
  // Before any use of the service account: it can reach rooms of other customers.
  if ((await getResource(row.unitId, 'matrix'))?.external_id !== row.roomId) {
    // archived, deleted or moved: it may come back within the day
    if (!row.overdue) await renew(row.id, row.claim, RETRY_MINUTES)
    else if (row.outcome !== null) await giveUp(row)
    else if (await settle(row, { outcome: 'room_gone' })) await close(row.id, row.claim)
    return
  }
  if (row.outcome === null) {
    const result = await outcomeOf(row, plan)
    if (!result || !(await settle(row, result))) return
  }
  const body = roomMessage(row.outcome as PollOutcome, plan, row.decision)
  if (body !== null) {
    // the empty m.mentions: a title that reads @room mentions nobody
    const content = { msgtype: 'm.text', body, 'm.mentions': {} }
    await withBotAdminRetry(row.roomId, () => getMatrixClient().sendMessageAsAdmin(row.roomId, content, row.id))
  }
  await close(row.id, row.claim)
}

/** After a failed attempt: again in five minutes, for a day from the first one, and for the message at least
 *  an hour from when the outcome was kept. */
async function retryOrGiveUp(row: ClaimedPollAction): Promise<void> {
  if (!row.overdue) await renew(row.id, row.claim, RETRY_MINUTES)
  // only the message was left to do
  else if (row.outcome !== null) await giveUp(row)
  else {
    // The next run tells the room, where there is a date to tell, and closes the row.
    await settle(row, { outcome: row.decision === null ? 'no_result' : 'failed' })
    await renew(row.id, row.claim, RETRY_MINUTES)
  }
}

async function withinLimit(work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('the attempt took too long')), ROW_LIMIT_MS)
  })
  try {
    await Promise.race([work, limit])
  } finally {
    clearTimeout(timer)
  }
}

/** One run for the customer of the current scope. Without a due row it is the one query of claim(). */
export async function runPollActions(): Promise<void> {
  for (let taken = 0; taken < ROWS_PER_RUN; taken++) {
    const row = await claim()
    if (!row) return
    try {
      await withinLimit(carryOut(row))
    } catch (err) {
      console.warn('[poll-actions] an attempt failed', { id: row.id, error: reason(err) })
      // A store that does not answer either: the claim runs out and the row is taken again.
      await retryOrGiveUp(row).catch((again: unknown) => console.error('[poll-actions] the failure could not be kept', { id: row.id, error: reason(again) }))
    }
  }
}
