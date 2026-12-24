// Calendar automations — Stream B1.
//
// Three source integrations keep `calendar_events` in sync with the rest of
// the platform. All automations call `createEvent` via the CalendarBackendPort
// (getCalendarBackend()), which enqueues a CalDAV push per side-effect, so no
// dedicated sync step is needed here.
//
//   1. Helios → calendar  (source: 'helios')   — deadlines + voting windows
//   2. Meeting minutes   (source: 'minutes')   — extract next-meeting dates
//   3. German holidays   (source: 'holiday')   — federal/Bundesland calendar
//
// The Helios and minutes paths are exposed as shared HTTP endpoints for
// Stream B2 (Helios-Voting) and Stream B4 (Meeting Minutes) respectively.
// See `docs/design-specs/2026-04-15-calendar-improvements-design.md`.

import { bodyHtmlToText } from '$lib/governance/protocol-body-text'
import { getCalendarBackend } from './backend'
import type { EventSource } from './backend'
import { berlinWallHms, civilDayOf, civilFromYmd, fromWall, recurrenceDateDay } from './recurrence-expand'

// ─── 1. Helios → Calendar ─────────────────────────────────────────────────────

export interface HeliosCalendarInput {
  /** Helios election UUID — stored on events as `external_id`. */
  electionId: string
  /** Human-readable election name — used as event title prefix. */
  name: string
  /** Optional committee to tag events with (enables dual-tone colour). */
  committeeId: string | null
  /** When nominations close (a deadline event; null = skip). */
  nominationDeadline: Date | null
  /** When voting opens (a Wahl event; null = skip). */
  votingStartsAt: Date | null
  /** When voting closes (a Wahl event; null = skip). */
  votingEndsAt: Date | null
  /** When results publish (a Wahl event; null = skip). */
  resultsAt: Date | null
  /** Keycloak user id attributed as creator. */
  createdBy: string
}

/**
 * Creates up to four read-only calendar events for an election.
 *
 * Re-running with the same `electionId` first deletes any events still tagged
 * with that external id, so callers can safely invoke on update as well as
 * create.
 */
export async function createHeliosCalendarEvents(
  input: HeliosCalendarInput,
): Promise<void> {
  const backend = getCalendarBackend()

  // Idempotent: drop any previous events for this election before re-creating.
  await backend.deleteEventsByExternalId('helios', input.electionId)

  const types = await backend.listEventTypes()
  const deadlineTypeId = types.find((t) => t.name === 'Frist')?.id ?? null
  const electionTypeId = types.find((t) => t.name === 'Wahl')?.id ?? null

  const committeeIds = input.committeeId ? [input.committeeId] : []
  const entries: Array<{ title: string; date: Date | null; typeId: string | null }> = [
    {
      title: `${input.name} — Nominierungsfrist`,
      date: input.nominationDeadline,
      typeId: deadlineTypeId,
    },
    {
      title: `${input.name} — Abstimmung beginnt`,
      date: input.votingStartsAt,
      typeId: electionTypeId,
    },
    {
      title: `${input.name} — Abstimmung endet`,
      date: input.votingEndsAt,
      typeId: electionTypeId,
    },
    {
      title: `${input.name} — Ergebnisse`,
      date: input.resultsAt,
      typeId: electionTypeId,
    },
  ]

  for (const entry of entries) {
    if (!entry.date) continue
    await backend.createEvent({
      title: entry.title,
      description: null,
      location: null,
      startAt: entry.date,
      endAt: new Date(entry.date.getTime() + 60 * 60 * 1000),
      allDay: false,
      eventTypeId: entry.typeId,
      isMultiCommittee: false,
      createdBy: input.createdBy,
      source: 'helios',
      externalId: input.electionId,
      committeeIds,
      recurrence: null,
    })
  }
}

// ─── 2. Meeting minutes → Calendar ────────────────────────────────────────────

/**
 * A candidate event produced by {@link extractEventsFromMinutes}. Never auto-
 * committed — callers must render a confirmation UI first.
 */
export interface ExtractedEvent {
  title: string
  /** The instant. For an all-day date: UTC midnight of that day. */
  date: Date
  /** The end the minutes name, else null. */
  endDate: Date | null
  /** True when there is no time: none named, or none understood. */
  allDay: boolean
  /** Why a person should look first: a time was not understood, or it may be no date. */
  doubt: 'time' | 'date' | null
  location: string | null
  /** The text around the date, to show the person what was found. */
  snippet: string
  /** `template` = structured `Nächstes Treffen:` field; `body` = free-text. */
  source: 'template' | 'body'
}

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

// The patterns are regex literals joined by `.source`: a string holding the
// field name would count as interface text.

// A date in digits: day, separator, month, separator, year. Blanks may follow a
// dot. The year ends the number: "1.2.2027.3" is no date.
const DATE = /(\d{1,2})(\.[^\S\r\n]*|[-/])(\d{1,2})(\.[^\S\r\n]*|[-/])(\d{2,4})(?!\d|\.\d)/.source

// Template field matches e.g.
//   Nächstes Treffen: 15.06.2026 14:00 Raum 101
//   Nächstes Treffen: 15. 06. 2026, um 14 Uhr
const TEMPLATE_FIELD_RE = new RegExp(/N(?:ä|ae)chstes\s+Treffen\s*:\s*/.source + DATE, 'gi')

// Body date scanner (fallback): a date anywhere in the document. chrono-node is
// listed in the spec but not yet wired — a deterministic regex keeps the
// automation self-contained and testable.
const BODY_DATE_RE = new RegExp(/\b(?<!\d\.)/.source + DATE, 'g')

// The time directly after a date, on the same line: "14:00", ", um 14 Uhr",
// "(18.00 - 20:00 Uhr)".
const TIME_HEAD = /^[^\S\r\n]*(?:[,;–—-][^\S\r\n]*)?(?<bracket>\([^\S\r\n]*)?(?:(?:um|ab|von|from|at)[^\S\r\n]+)?(?<h>\d{1,2})(?:(?<sep>[:.])(?<mi>\d{2}))?(?![.:]?\d)/.source
const TIME_END = /(?:[^\S\r\n]*Uhr)?(?<join>[^\S\r\n]*(?:[-–—]|(?:bis|to|until|till)\b)[^\S\r\n]*)(?<eh>\d{1,2})(?:(?<esep>[:.])(?<emi>\d{2}))?(?![.:]?\d)/.source
const TIME_UNIT = /(?:[^\S\r\n]*(?<unit>Uhr)(?![a-zäöü\d]))?(?:[^\S\r\n]*(?:s\.[^\S\r\n]?t(?:\.(?!-[a-zäöü])|(?!\.|-?[a-zäöü]))|\([^\S\r\n]*s\.[^\S\r\n]?t\.?[^\S\r\n]*\)))?(?:[^\S\r\n]+(?:morgens|vormittags|am[^\S\r\n]+(?:Morgen|Vormittag)|in the morning)(?!-?[a-zäöü]))?/.source
const TIME_RES = [new RegExp(TIME_HEAD + TIME_END + TIME_UNIT, 'i'), new RegExp(TIME_HEAD + TIME_UNIT, 'i')]

// "18:00h", "18:00 h" and "18:00-20h" mean "Uhr". Lower case and on a colon time
// only: "H 3" is a hall, "3h" a duration.
const CLOCK_H_RE = /(?<=\d:\d{2}(?:h?[-–—]\d{1,2})?)(?:h(?![A-Za-zÄÖÜäöü\d])|[^\S\r\n]h(?=[^\S\r\n]*(?:$|[,;.)])))/g

// A part of the day beside a time: "6 Uhr abends" is 18:00. It is not worked out
// but left to the person. A bare "Abend" is none ("Abend der offenen Tür"), and
// "Sonnabend" is a day.
const DAY_PART = `(?:${[
  /(?:spät|früh)?(?:abends|(?:nach)?mittags)|abds\.?|nachm\.|nm\.|nachts|in der Nacht/,
  /in den[^\S\r\n]+(?:[a-zäöüß]+[^\S\r\n]+)?(?:abend|(?:nach)?mittags|nacht)stunden/,
  /(?:(?:am|zu|zum|gegen|heute|morgen|diesen)[^\S\r\n]+(?:[a-zäöüß]+\.?[^\S\r\n]+)?(?:[a-zäöüß]*(?:tag|woch)|spät|früh)?|[a-zäöüß]*(?:tag|woch)[^\S\r\n]?|(?:mo|di|mi|do|fr|sa|so)\.?[^\S\r\n])(?:abend|(?:nach)?mittag)/,
  /(?:in the|this|on|[a-z]+day)[^\S\r\n]+(?:[a-z]+[^\S\r\n]+)?(?:evening|afternoon|night)|at night|tonight|(?:at[^\S\r\n]+)?noon/,
]
  .map((r) => r.source)
  .join('|')})` + /(?!-?[a-zäöüß])/.source
// "pm", "p.m.", "p. m".
const PM = /(?:pm\b|p\.[^\S\r\n]?m(?![a-zäöü]))/.source
// "am Mittwochabend, 16.06.2027": the part of the day directly before a date.
const DAY_PART_BEFORE_RE = new RegExp(
  /(?<![a-zäöüß])/.source + DAY_PART + /[^\S\r\n]*[,(]?[^\S\r\n]*(?:(?:am|vom|des|dem|den|on|of|the)[^\S\r\n]+)*$/.source,
  'i',
)
const BEFORE_REACH = 60

// What follows an understood time and changes it: an end or a second time,
// "c.t.", "pm", a part of the day. It counts only at the start of what follows, so that a room
// further on stays a room. "am" is also a German word, so it counts only where
// nothing follows it.
const LEAD = /^[^\S\r\n]*(?:[,;][^\S\r\n]*)?(?:\([^\S\r\n]*)?/.source
// A dash or a word that joins two times, with words such as "ca." behind it.
const JOIN =
  /(?:[-–—]{1,2}|[/+&]|(?:bis|to|until|till|oder|or|bzw|und|and|sowie|Ende)(?![a-zäöü])[.:]?)[^\S\r\n]*(?:(?:ca|circa|gegen|etwa|ungefähr|um|zum|max|spätestens|voraussichtlich)(?![a-zäöü])\.?[^\S\r\n]*)*/.source
const MORE_TIME_RE = new RegExp(
  [
    // A time written as one, with or without a joining word.
    LEAD + `(?:${JOIN})?` + /(?:\d{1,2}:\d{2}(?![.:]?\d)|\d{1,2}[^\S\r\n]*(?:Uhr|h)(?![a-zäöü]))/.source,
    LEAD + `(?:${JOIN})?` + /\d{1,2}[^\S\r\n]*/.source + `(?:${PM}|${DAY_PART})`,
    // After a joining word also "19.30", or a bare hour that ends the phrase.
    LEAD + JOIN + /\d{1,2}(?:\.\d{2}(?![.:]?\d)|(?=\.?[^\S\r\n]*(?:$|[,;)])))/.source,
    LEAD + /(?:(?:c\.[^\S\r\n]?t\.?|ct)(?![a-zäöü\d-])|a\.m\.|am(?=[^\S\r\n]*(?:$|[,.;)])))/.source,
    LEAD + JOIN + /(?:halb[^\S\r\n]+\d|(?:Mitternacht|midnight)(?![a-zäöü]))/.source,
    // "18:00-20 Raum 2": the end of the range, or part of what follows it.
    /^[-–—]\d{1,2}(?![.:]?\d)/.source,
    // "14 Uhr bis abends" as well as "6 Uhr abends".
    LEAD + `(?:${JOIN})?(?:${PM}|${DAY_PART})`,
  ].join('|'),
  'i',
)
// A date with its weekday: "Mi., den 23.06.2027".
const DAY_AND_DATE =
  /(?:(?:am|zum)[^\S\r\n]+)?(?:(?:[a-zäöüß]*(?:tag|woch|abend|day)|mo|di|mi|do|fr|sa|so)\.?,?[^\S\r\n]+)?(?:den[^\S\r\n]+)?/.source +
  DATE
// "18:00 - 17.06.2027": the end is on another day, which is not read.
const UNTIL_DATE_RE = new RegExp(/^[^\S\r\n]*(?:[-–—]|(?:bis|to|until|till)\b)[^\S\r\n]*/.source + DAY_AND_DATE, 'i')
// ", 23.06.2027 und 30.06.2027": more dates, which may share the time behind the last.
const MORE_DATES_RE = new RegExp(
  `^(?:${/(?:[^\S\r\n]*(?:[,;&/+]|(?:und|and|sowie|oder|or|bzw)(?![a-zäöü])\.?))+[^\S\r\n]*/.source}${DAY_AND_DATE})+`,
  'i',
)
// The end of a phrase, where a bare hour is not the number of something.
const PHRASE_END_RE = /^(?:[^\S\r\n]*[,;)]|\.?[^\S\r\n]*$)/
// "18 Uhr 30".
const LOOSE_MINUTES_RE = /^[^\S\r\n]*(?:00|15|30|45)(?!\d|\.\d)/

// Text that still looks like a time where none was understood. A price is none,
// and a dotted number without "Uhr" counts only on a quarter hour: rooms are
// written "2.14".
const TIME_LIKE_RE = new RegExp(
  [
    /(?<![\d.,:])\d{1,2}:\d{2}(?::\d{2})?(?![.:]?\d)/,
    /(?<![\d.,:])(?:[01]?\d|2[0-3])\.(?:00|15|30|45)(?![.:]?\d)(?![^\S\r\n]*(?:€|%|EUR|Prozent))/,
    /(?<![\d.,:])\d{1,2}[^\S\r\n]*(?:Uhr|h|pm|p\.[^\S\r\n]?m|a\.m\.)(?![a-zäöü])/,
    /(?<![\d.,:])\d{1,2}[^\S\r\n]*[cs]\.[^\S\r\n]?t(?![a-zäöü])/,
    /\bhalb[^\S\r\n]+\d{1,2}(?![\d:]|\.\d)/,
    /\b(?:um|at)[^\S\r\n]+\d{1,2}(?![\d:]|\.\d)/,
    /\bvon[^\S\r\n]+\d{1,2}[^\S\r\n]+bis[^\S\r\n]+\d/,
    /^[^\S\r\n]*(?:[,;][^\S\r\n]*)?\d{1,2}[-–—]\d{1,2}(?![\d:]|\.\d)/,
    /\bUhr\b/,
    new RegExp(LEAD + /\d{1,2}[^\S\r\n]+/.source + DAY_PART),
  ]
    .map((r) => r.source)
    .join('|'),
  'i',
)
// How far into the rest of a line a date in running text is searched for a time.
const BODY_REACH = 60
const MAX_TAIL = 1000

/** The civil day of a matched date, or null when there is no such day. */
function readDate(match: RegExpMatchArray): number | null {
  const [, day, sep1, month, sep2, year] = match as unknown as string[]
  if (year!.length !== 2 && year!.length !== 4) return null
  // Both separators are the same: "9-12.30" and the "00-20.00" in "18.00-20.00"
  // are time ranges.
  if (sep1![0] !== sep2![0]) return null
  // With blanks only a four-digit year: "TOP 1. 2. 27" is a list, not a date.
  if (year!.length !== 4 && /\s/.test(sep1! + sep2!)) return null
  const m = Number(month)
  if (m < 1 || m > 12) return null
  return civilFromYmd(Number(year!.length === 2 ? `20${year}` : year), m, Number(day))
}

/** The first real date in `line`. */
const dateIn = (line: string) => [...line.matchAll(BODY_DATE_RE)].find((found) => readDate(found) !== null)

/** The instant of a Berlin wall time; null when that day has no such time, or has it twice. */
function berlinInstant(civilDay: number, hour: string, minute: string): Date | null {
  const h = Number(hour)
  const mi = Number(minute)
  if (h > 23 || mi > 59) return null
  const at = fromWall(civilDay, { h, mi, s: 0, ms: 0 })
  const wall = `${String(h).padStart(2, '0')}${String(mi).padStart(2, '0')}00`
  const reads = (t: number) => civilDayOf(new Date(t)) === civilDay && berlinWallHms(new Date(t)) === wall
  return reads(at.getTime()) && !reads(at.getTime() - HOUR_MS) && !reads(at.getTime() + HOUR_MS) ? at : null
}

interface TimeAfter {
  start: Date | null
  end: Date | null
  /** Something there looks like a time and was not understood. */
  unclear: boolean
  /** The line after the time. */
  rest: string
}

/** Reads the time in `line`, the text that follows a date of the day `civilDay`; `before` is the text before the date. */
function readTime(civilDay: number, before: string, line: string, reach: number): TimeAfter {
  // "18:00" stands alone; "18.00" and "18" need "Uhr".
  const written = (sep: string | undefined, unit: string | undefined) => sep === ':' || unit !== undefined
  const clock = line.replace(CLOCK_H_RE, ' Uhr')
  const match = TIME_RES.map((re) => re.exec(clock)).find((found) => {
    const g = found?.groups
    if (!g || !written(g.sep, g.unit)) return false
    if (g.eh === undefined || written(g.esep, g.unit)) return true
    // "18:00-20" is a range too: the dash stands tight against a colon time.
    return g.sep === ':' && /^[-–—]$/.test(g.join!) && PHRASE_END_RE.test(clock.slice(found[0].length))
  })

  if (!match) {
    const own = line.replace(MORE_DATES_RE, '')
    const near = own.slice(0, dateIn(own)?.index).slice(0, reach)
    return { start: null, end: null, unclear: TIME_LIKE_RE.test(near), rest: line }
  }

  const { bracket, h, mi, eh, emi, unit } = match.groups!
  let rest = clock.slice(match[0].length)
  // The bracket closes at the first ")" that has no "(" of its own.
  if (bracket) rest = rest.replace(/^([^()]*(?:\([^()]*\)[^()]*)*)\)/, '$1')
  const until = UNTIL_DATE_RE.exec(rest)
  const start = berlinInstant(civilDay, h!, mi ?? '0')
  const end = eh === undefined ? null : berlinInstant(civilDay, eh, emi ?? '0')
  const unclear =
    start === null ||
    (eh !== undefined && (end === null || end <= start)) ||
    MORE_TIME_RE.test(rest) ||
    (Number(h) < 12 && DAY_PART_BEFORE_RE.test(before)) ||
    (until !== null && readDate(until) !== null) ||
    (mi === undefined && unit !== undefined && LOOSE_MINUTES_RE.test(rest))
  return unclear ? { start: null, end: null, unclear, rest } : { start, end, unclear, rest }
}

/** What one date match and the text after it say. */
function readMoment(text: string, match: RegExpMatchArray, reach: number) {
  const civilDay = readDate(match)
  if (civilDay === null) return null
  const from = match.index! + match[0].length
  const line = text.slice(from, from + MAX_TAIL).split(/[\r\n]/, 1)[0]!
  const before = text.slice(Math.max(0, match.index! - BEFORE_REACH), match.index)
  const time = readTime(civilDay, before, line, reach)
  const [, day, , month, , year] = match as unknown as string[]
  // "1.2.27" may as well be a version number.
  const maybeNoDate = year!.length === 2 && (day!.length < 2 || month!.length < 2) && time.start === null
  const doubt: ExtractedEvent['doubt'] = time.unclear ? 'time' : maybeNoDate ? 'date' : null
  return {
    date: time.start ?? new Date(civilDay * DAY_MS),
    endDate: time.end,
    allDay: time.start === null,
    doubt,
    line,
    rest: time.rest,
  }
}

/**
 * Extracts candidate events from free-text meeting minutes.
 *
 * Priority order (per design spec §2):
 *   1. Structured `Nächstes Treffen:` template field — title = "Nächstes Treffen"
 *   2. Free-text German numeric dates (DD.MM.YYYY)
 *
 * Deduplication: if a body date falls within 5 minutes of a template date it
 * is dropped so the UI shows each moment once. A body date without a time is
 * also dropped when another candidate already falls on that day, unless it is
 * in doubt because of its time.
 */
export function extractEventsFromMinutes(text: string): ExtractedEvent[] {
  const results: ExtractedEvent[] = []

  // 1. Template fields
  for (const match of text.matchAll(TEMPLATE_FIELD_RE)) {
    const moment = readMoment(text, match, MAX_TAIL)
    if (!moment) continue
    const { line, rest, ...when } = moment
    if (results.some((r) => r.date.getTime() === when.date.getTime())) continue
    // After a time that was not understood, place and time cannot be told apart,
    // and before another date the place cannot be told from what that date is for.
    const location = when.doubt === 'time' || dateIn(rest) ? '' : rest.replace(/^[\s,;:.|–—-]+/, '').trim()
    results.push({
      title: 'Nächstes Treffen',
      ...when,
      // The field says it is a date, however short it is written.
      doubt: when.doubt === 'date' ? null : when.doubt,
      location: location || null,
      snippet: (match[0] + line).replace(/\s+/g, ' ').trim(),
      source: 'template',
    })
  }

  // 2. Body numeric dates (deduped against templates within 5 min window)
  for (const match of text.matchAll(BODY_DATE_RE)) {
    const moment = readMoment(text, match, BODY_REACH)
    if (!moment) continue
    const { line, rest, ...when } = moment
    const ts = when.date.getTime()
    const dupe = results.find((r) => Math.abs(r.date.getTime() - ts) < 5 * 60 * 1000)
    if (dupe) {
      if (when.doubt === 'time') dupe.doubt = 'time'
      continue
    }
    // Slice surrounding context as a human-friendly title (≤ 100 chars).
    const start = Math.max(0, match.index - 40)
    const stop = match.index + match[0].length + (line.length - rest.length) + 40
    const snippet = text.slice(start, stop).replace(/\s+/g, ' ').trim()
    results.push({
      title: snippet.slice(0, 100) || 'Termin',
      ...when,
      location: null,
      snippet,
      source: 'body',
    })
  }

  // A row in doubt stays: it may be a second meeting on that day.
  const bareBodyDay = (e: ExtractedEvent) => e.allDay && e.source === 'body' && e.doubt !== 'time'
  const taken = new Set(results.filter((e) => !bareBodyDay(e)).map((e) => civilDayOf(e.date)))
  return results.filter((e) => !(bareBodyDay(e) && taken.has(civilDayOf(e.date))))
}

/** Plain text of a stored protocol body, with every block on its own line. */
export function minutesHtmlToText(html: string): string {
  return bodyHtmlToText(
    html
      .replace(/\s+/g, ' ')
      .replace(/<\/(?:p|div|li|h[1-6]|tr|blockquote|pre)>/gi, '$&\n')
      .replace(/<(?:ul|ol)\b/gi, '\n$&')
      .replace(/<\/t[dh]>/gi, '$& '),
  )
}

/** `meeting` = the next-meeting field, `date` = any other date, `deadline` = a task's due date. */
type MinutesDateKind = 'meeting' | 'date' | 'deadline'

/** One date a published protocol offers for the calendar. */
export interface MinutesCandidate {
  /** Stable for one protocol: the same text or task yields the same key again. */
  key: string
  kind: MinutesDateKind
  startAt: Date
  /** The end the minutes name, else null. */
  endAt: Date | null
  allDay: boolean
  /** Why a person should look before taking it over. */
  doubt: ExtractedEvent['doubt']
  location: string | null
  /** Text from the minutes, shown to the person and never written by itself. */
  context: string
}

export interface MinutesCandidateInput {
  bodyHtml: string | null
  meetingDate: Date | string
  actionItems: ReadonlyArray<{
    id: string
    text: string
    due_date: Date | string | null
    completed: boolean
  }>
  now: Date
}

const MAX_OFFERED = 50
const MAX_TEXT = 500

/**
 * The dates a protocol offers: those named in its text and the due dates of its
 * open tasks, each after the meeting day and not before today (Europe/Berlin).
 * The earliest MAX_OFFERED of them; `more` says that some are left out.
 */
export function minutesCandidates(input: MinutesCandidateInput): { candidates: MinutesCandidate[]; more: boolean } {
  const meetingDay = recurrenceDateDay(input.meetingDate)
  const today = civilDayOf(input.now)

  const named: MinutesCandidate[] = extractEventsFromMinutes(
    minutesHtmlToText(input.bodyHtml ?? ''),
  ).map((e) => ({
    key: `t${e.date.getTime()}`,
    kind: e.source === 'template' ? 'meeting' : 'date',
    startAt: e.date,
    endAt: e.endDate,
    allDay: e.allDay,
    doubt: e.doubt,
    location: e.location?.slice(0, MAX_TEXT) ?? null,
    context: e.snippet.slice(0, MAX_TEXT),
  }))

  const due: MinutesCandidate[] = input.actionItems.flatMap((item) =>
    item.completed || !item.due_date
      ? []
      : [
          {
            key: `a${item.id}`,
            kind: 'deadline' as const,
            startAt: new Date(recurrenceDateDay(item.due_date) * DAY_MS),
            endAt: null,
            allDay: true,
            doubt: null,
            location: null,
            context: item.text.slice(0, MAX_TEXT),
          },
        ],
  )

  const all = [...named, ...due]
    .filter((c) => {
      const day = civilDayOf(c.startAt)
      return day > meetingDay && day >= today
    })
    .toSorted((a, b) => a.startAt.getTime() - b.startAt.getTime() || a.key.localeCompare(b.key))
  return { candidates: all.slice(0, MAX_OFFERED), more: all.length > MAX_OFFERED }
}

// ─── 3. German public holidays ────────────────────────────────────────────────

export interface HolidaySyncOptions {
  /** ISO 3166-1 alpha-2, always 'DE' for this integration. */
  countryCode: string
  /** Either 'DE' (federal) or 'DE-XX' for a specific Bundesland. */
  subdivisionCode: string
  /** Four-digit year to fetch. */
  year: number
}

interface OpenHolidayEntry {
  id: string
  name: Array<{ language: string; text: string }>
  startDate: string
  endDate: string
}

/**
 * Syncs German public holidays from the OpenHolidays public API into
 * calendar_events with source='holiday'. Idempotent on (source, external_id):
 * re-running the same year won't duplicate rows.
 */
export async function syncPublicHolidays(opts: HolidaySyncOptions): Promise<void> {
  const backend = getCalendarBackend()
  const { countryCode, subdivisionCode, year } = opts
  const url =
    `https://openholidaysapi.org/PublicHolidays` +
    `?countryIsoCode=${encodeURIComponent(countryCode)}` +
    `&subdivisionCode=${encodeURIComponent(subdivisionCode)}` +
    `&languageIsoCode=DE` +
    `&validFrom=${year}-01-01&validTo=${year}-12-31`

  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`OpenHolidays API error: ${res.status}`)
  }

  const holidays = (await res.json()) as OpenHolidayEntry[]
  const types = await backend.listEventTypes()
  const holidayTypeId = types.find((t) => t.name === 'Feiertag')?.id ?? null

  for (const h of holidays) {
    const name =
      h.name.find((n) => n.language === 'DE')?.text ?? h.name[0]?.text ?? 'Feiertag'
    const startAt = new Date(h.startDate + 'T00:00:00Z')
    const endAt = new Date(h.endDate + 'T23:59:59Z')

    // Dedup against the SAME backend createEvent writes to. Under
    // CALENDAR_BACKEND=service the leaf owns the data plane, so a getDb() read
    // here would hit the WRONG database and duplicate every holiday; the port's
    // findEventByExternalId is backend-correct in both topologies.
    const existing = await backend.findEventByExternalId('holiday', h.id)
    if (existing) continue

    await backend.createEvent({
      title: name,
      description: null,
      location: null,
      startAt,
      endAt,
      allDay: true,
      eventTypeId: holidayTypeId,
      isMultiCommittee: false,
      createdBy: 'system',
      source: 'holiday' satisfies EventSource,
      externalId: h.id,
      committeeIds: [],
      recurrence: null,
    })
  }
}
