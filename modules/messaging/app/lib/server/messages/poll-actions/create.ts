// Creating a date poll whose result does something. Everything is checked before the poll is sent; the answer
// texts are written here from the dates, so that people vote on exactly what will be entered; and the row is
// written after the poll stands in the room, so that a process that dies in between leaves an ordinary poll,
// whose card promises nothing.
import type { SessionUser } from '$lib/auth/types'
import { writeAuditEntry } from '$lib/server/audit-db'
import { getDb } from '$lib/server/db'
import { refuse } from '../polls/poll-request'
import { when } from './message'
import { END_BEFORE_START_MS, type PollActionPlan } from './rule'
import { insert, stateOf } from './store'
import { meetingTarget } from './target'

type MeetingPlan = Extract<PollActionPlan, { kind: 'meeting' }>

/** The last instant of 31.12.9999 in German time: the event form types a year with four digits. */
const LAST_END = Date.parse('9999-12-31T22:59:59.999Z')

export interface MeetingChoice {
  title: string
  place: string
  minutes: number
  /** Instants with an offset or Z. */
  starts: string[]
}

export interface PlannedMeeting {
  /** The texts of the answers, the earliest date first: the poll numbers its answers in this order. */
  answers: string[]
  /** What the row will hold. The title and the place stand nowhere else, so the key of a send covers it. */
  plan: MeetingPlan
  /** Write the row of the poll that now stands in the room. null: the poll has its row. Else the answer to send,
   *  and a poll that is seen to have no row is taken back. */
  keep(eventId: string, takeBack: () => Promise<void>): Promise<Response | null>
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err))

export async function planMeeting(user: SessionUser, roomId: string, choice: MeetingChoice, endsAt: number | undefined): Promise<PlannedMeeting | Response> {
  const starts = choice.starts.map((start) => new Date(start)).toSorted((a, b) => a.getTime() - b.getTime())
  const plan: MeetingPlan = {
    kind: 'meeting',
    title: choice.title,
    place: choice.place,
    minutes: choice.minutes,
    starts: Object.fromEntries(starts.map((at, i) => [String(i + 1), at.toISOString()])),
  }
  const answers = Object.keys(plan.starts).map((id) => when(plan, id))
  if (starts.at(-1)!.getTime() + choice.minutes * 60_000 > LAST_END) return refuse(400, 'invalid_request')
  // also two instants that read the same, as two within one minute
  if (new Set(answers).size !== answers.length) return refuse(400, 'invalid_request')
  // The poll must be over early enough before the first date it offers.
  if (endsAt === undefined) return refuse(400, 'invalid_end')
  if (endsAt > starts[0]!.getTime() - END_BEFORE_START_MS) return refuse(400, 'end_too_close')

  let target: Awaited<ReturnType<typeof meetingTarget>>
  try {
    target = await meetingTarget(user, roomId)
  } catch (err) {
    console.error('[messages] checking what a poll may do failed', reason(err))
    return refuse(503, 'unavailable')
  }
  if ('refused' in target) return refuse(403, target.refused)
  const { unitId } = target

  return {
    answers,
    plan,
    async keep(eventId, takeBack) {
      try {
        await getDb().begin(async (tx) => {
          await insert({ roomId, eventId, unitId, createdBy: user.id, plan, endsAt: new Date(endsAt) }, tx)
          const ids = `${unitId}:${roomId}:${eventId}:meeting:planned`
          await writeAuditEntry({ userId: user.id, field: 'messages.poll.action', oldValue: null, newValue: ids }, tx)
        })
        return null
      } catch (err) {
        // A send that was repeated returns the event of the first one, which has its row already.
        const { code, table_name: table } = err as { code?: unknown; table_name?: unknown }
        if (code === '23505' && table === 'poll_action') return null
        console.error('[messages] keeping the action of a poll failed', reason(err))
        // The row may be there all the same: from an earlier try of this send, or from this write where only its
        // answer was lost. Such a poll is not taken back. Where the row cannot be looked for, the poll stays too:
        // it is an ordinary one or one with its row, and a repeat finds which.
        const row = await stateOf(roomId, eventId).catch((again: unknown) => {
          console.error('[messages] looking for the row of a poll failed', reason(again))
          return undefined
        })
        if (row) return null
        if (row === null) {
          try {
            await takeBack()
            // The poll is gone: a repeat of this send finds it deleted, so this answer promises none.
            return refuse(503, 'poll_taken_back')
          } catch (again) {
            console.error('[messages] taking the poll back failed', reason(again))
          }
        }
        return refuse(503, 'action_failed')
      }
    },
  }
}
