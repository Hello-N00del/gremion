// What the job of a poll with an action writes for people: the one message it leaves in the room and the
// description of the event. Both are German whoever reads them: one text serves everybody, and the job has no
// reader's language. Neither names a person or a count.
import { m } from '$lib/i18n/paraglide/messages.js'
import type { PollActionPlan } from './rule'

/** How a row ended. The last three say nothing to the room. */
export type PollOutcome =
  | 'entered'
  | 'too_few'
  | 'past'
  | 'creator_gone'
  | 'module_off'
  | 'failed'
  | 'poll_gone'
  | 'room_gone'
  | 'no_result'

type MeetingPlan = Extract<PollActionPlan, { kind: 'meeting' }>

const GERMAN = { locale: 'de' } as const
const ZONE = 'Europe/Berlin'
const DAY = new Intl.DateTimeFormat('de-DE', { timeZone: ZONE, weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })
const TIME = new Intl.DateTimeFormat('de-DE', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' })

export const eventDescription = (): string => m['messaging.pollAction.eventDescription']({}, GERMAN)

/** The date of one answer as German council time, with the end of the meeting. It is also the text of that
 *  answer in the poll. */
export function when(plan: MeetingPlan, answerId: string): string {
  const from = Date.parse(plan.starts[answerId]!)
  const to = from + plan.minutes * 60_000
  const day = DAY.format(from)
  const until = DAY.format(to) === day ? TIME.format(to) : `${DAY.format(to)}, ${TIME.format(to)}`
  return m['messaging.pollAction.when']({ day, from: TIME.format(from), to: until }, GERMAN)
}

function sentence(outcome: PollOutcome, plan: MeetingPlan, answerId: string | null): string | null {
  if (outcome === 'too_few') return m['messaging.pollAction.tooFew']({}, GERMAN)
  if (answerId === null) return null
  const date = { when: when(plan, answerId) }
  switch (outcome) {
    // without the title once the erasure of its creator has emptied it
    case 'entered':
      return plan.title
        ? m['messaging.pollAction.entered']({ title: plan.title, ...date }, GERMAN)
        : m['messaging.pollAction.enteredUntitled'](date, GERMAN)
    case 'past': return m['messaging.pollAction.past'](date, GERMAN)
    case 'creator_gone': return m['messaging.pollAction.creatorGone'](date, GERMAN)
    case 'module_off': return m['messaging.pollAction.moduleOff'](date, GERMAN)
    case 'failed': return m['messaging.pollAction.failed'](date, GERMAN)
    default: return null
  }
}

/** The message about a row that ended with `outcome`, or null where the room is told nothing. */
export function roomMessage(outcome: PollOutcome, plan: MeetingPlan, answerId: string | null): string | null {
  const text = sentence(outcome, plan, answerId)
  return text === null ? null : `${text} ${m['messaging.pollAction.note']({}, GERMAN)}`
}
