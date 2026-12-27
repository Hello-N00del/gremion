import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'

// calendar-automations.ts now routes through getCalendarBackend() (Task 6). With
// CALENDAR_BACKEND unset (default 'inprocess'), that resolves to an
// InprocessCalendarClient which delegates to calendar-db — mocking calendar-db
// still pins the same behavior transitively.
vi.mock('./calendar-db', () => ({
  createEvent: vi.fn().mockResolvedValue({ id: 'new-evt' }),
  deleteEventsByExternalId: vi.fn().mockResolvedValue(0),
  // A2: the holiday dedup now reads through the port's findEventByExternalId
  // (which the inprocess client delegates here) — NOT getDb. Default: no
  // existing row, so createEvent runs.
  findEventByExternalId: vi.fn().mockResolvedValue(null),
  listEventTypes: vi.fn().mockResolvedValue([
    { id: 'type-treffen', name: 'Treffen', color: '#3b82f6', isSystem: true, createdAt: new Date() },
    { id: 'type-frist', name: 'Frist', color: '#ef4444', isSystem: true, createdAt: new Date() },
    { id: 'type-wahl', name: 'Wahl', color: '#8b5cf6', isSystem: true, createdAt: new Date() },
    { id: 'type-feiertag', name: 'Feiertag', color: '#f59e0b', isSystem: true, createdAt: new Date() },
  ]),
}))

// getDb is a hoisted spy so a test can assert the holiday dedup NEVER touches
// it (A2: dedup must go through the port, not the kernel DB directly).
const { mockGetDb } = vi.hoisted(() => ({
  mockGetDb: vi.fn(() =>
    Object.assign((strings: TemplateStringsArray) => {
      void strings
      return Promise.resolve([] as unknown[])
    }, {}),
  ),
}))

vi.mock('../db', () => ({
  getDb: mockGetDb,
}))

import {
  createHeliosCalendarEvents,
  extractEventsFromMinutes,
  minutesCandidates,
  minutesHtmlToText,
  syncPublicHolidays,
} from './calendar-automations'
import { createEvent, deleteEventsByExternalId, findEventByExternalId } from './calendar-db'

describe('createHeliosCalendarEvents', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // Everybody signed in sees a date of this source (event-visibility.ts); the public mark would also put it into the shared CalDAV calendar.
  it('names the election as the source of every date of a committee and marks none as public', async () => {
    await createHeliosCalendarEvents({
      electionId: '11111111-1111-1111-1111-111111111111',
      name: 'Vorstandswahl',
      committeeId: '22222222-2222-2222-2222-222222222222',
      nominationDeadline: new Date('2026-06-01T00:00:00Z'),
      votingStartsAt: new Date('2026-06-10T00:00:00Z'),
      votingEndsAt: new Date('2026-06-17T00:00:00Z'),
      resultsAt: new Date('2026-06-18T00:00:00Z'),
      createdBy: 'user-1',
    })
    const made = vi.mocked(createEvent).mock.calls.map(([event]) => event)
    expect(made).toHaveLength(4)
    for (const event of made) {
      expect(event).toMatchObject({ source: 'helios', committeeIds: ['22222222-2222-2222-2222-222222222222'] })
      expect(event.isPublic ?? false).toBe(false)
    }
  })

  it('creates one event per provided date and clears any previous entries', async () => {
    await createHeliosCalendarEvents({
      electionId: '11111111-1111-1111-1111-111111111111',
      name: 'Vorstandswahl',
      committeeId: null,
      nominationDeadline: new Date('2026-06-01T00:00:00Z'),
      votingStartsAt: new Date('2026-06-10T00:00:00Z'),
      votingEndsAt: new Date('2026-06-17T00:00:00Z'),
      resultsAt: new Date('2026-06-18T00:00:00Z'),
      createdBy: 'user-1',
    })

    expect(deleteEventsByExternalId).toHaveBeenCalledWith(
      'helios',
      '11111111-1111-1111-1111-111111111111',
    )
    expect(createEvent).toHaveBeenCalledTimes(4)
    const firstCall = vi.mocked(createEvent).mock.calls[0][0]
    expect(firstCall.source).toBe('helios')
    expect(firstCall.externalId).toBe('11111111-1111-1111-1111-111111111111')
    expect(firstCall.eventTypeId).toBe('type-frist')
  })

  it('skips dates that are null', async () => {
    await createHeliosCalendarEvents({
      electionId: '22222222-2222-2222-2222-222222222222',
      name: 'Wahl',
      committeeId: null,
      nominationDeadline: null,
      votingStartsAt: new Date('2026-06-10T00:00:00Z'),
      votingEndsAt: null,
      resultsAt: null,
      createdBy: 'user-1',
    })
    expect(createEvent).toHaveBeenCalledTimes(1)
  })
})

describe('extractEventsFromMinutes', () => {
  it('extracts a template field with date + time + location', () => {
    const text = 'Protokoll...\nNächstes Treffen: 15.06.2026 14:00 Raum 101\n'
    const result = extractEventsFromMinutes(text)
    expect(result).toHaveLength(1)
    expect(result[0].source).toBe('template')
    expect(result[0].title).toBe('Nächstes Treffen')
    expect(result[0].date.getUTCFullYear()).toBe(2026)
    expect(result[0].date.getUTCMonth()).toBe(5) // June = 5
    expect(result[0].location).toContain('Raum 101')
  })

  it('falls back to body-scanned numeric dates', () => {
    const text = 'Notizen — siehe 03.07.2026 für das nächste Event.'
    const result = extractEventsFromMinutes(text)
    expect(result.length).toBeGreaterThan(0)
    expect(result[0].source).toBe('body')
  })

  it('dedupes body matches that are within 5 minutes of a template match', () => {
    const text =
      'Nächstes Treffen: 15.06.2026 14:00 Raum 101\n' +
      'Erinnerung: siehe 15.06.2026 14:00\n'
    const result = extractEventsFromMinutes(text)
    // Both detect the same moment — only one should remain.
    expect(result).toHaveLength(1)
    expect(result[0].source).toBe('template')
  })

  it('returns an empty list when no dates are present', () => {
    expect(extractEventsFromMinutes('No dates here at all.')).toEqual([])
  })
})

// Minutes name Europe/Berlin wall-clock times. The expected values are instants,
// so these tests pass (and can fail) under any server time zone.
describe('extractEventsFromMinutes — Europe/Berlin wall time', () => {
  const only = (text: string) => {
    const result = extractEventsFromMinutes(text)
    expect(result).toHaveLength(1)
    return result[0]!
  }

  it('reads a summer time as UTC+2 and a winter time as UTC+1', () => {
    expect(only('Nächstes Treffen: 15.06.2026 14:00').date.toISOString()).toBe('2026-06-15T12:00:00.000Z')
    expect(only('Nächstes Treffen: 15.01.2027 14:00').date.toISOString()).toBe('2027-01-15T13:00:00.000Z')
    expect(only('Abgabe bis 03.07.2026 09:30.').date.toISOString()).toBe('2026-07-03T07:30:00.000Z')
  })

  it('stores a date without a time as an all-day date (UTC midnight of that day)', () => {
    for (const text of ['Nächstes Treffen: 15.06.2026', 'Abgabe bis 15.06.2026.']) {
      const event = only(text)
      expect(event.allDay).toBe(true)
      expect(event.date.toISOString()).toBe('2026-06-15T00:00:00.000Z')
    }
    expect(only('Nächstes Treffen: 15.06.2026 14:00').allDay).toBe(false)
  })

  it('accepts ", um 14:00 Uhr" and leaves only the place as the location', () => {
    const event = only('Nächstes Treffen: 15.06.2026, um 14:00 Uhr, Raum 101')
    expect(event.date.toISOString()).toBe('2026-06-15T12:00:00.000Z')
    expect(event.location).toBe('Raum 101')
    expect(only('Sitzung am 15.06.2026 um 14:00 Uhr').date.toISOString()).toBe('2026-06-15T12:00:00.000Z')
  })

  it('rejects days that do not exist', () => {
    for (const text of [
      'Nächstes Treffen: 31.02.2026',
      'Frist 31.02.2026',
      'Frist 15.13.2026',
      'Fassung 1.2.202',
    ]) {
      expect(extractEventsFromMinutes(text), text).toEqual([])
    }
  })

  it('drops an all-day body date when another candidate already falls on that day', () => {
    const result = extractEventsFromMinutes(
      'Am 15.06.2026 wird getagt.\nNächstes Treffen: 15.06.2026 14:00\nBis 15.06.2026 melden.\nBis 16.06.2026 zahlen.',
    )
    expect(result.map((r) => r.date.toISOString())).toEqual([
      '2026-06-15T12:00:00.000Z',
      '2026-06-16T00:00:00.000Z',
    ])
  })

  it('does not take a time from the next line', () => {
    const event = only('Nächstes Treffen: 15.06.2026\n14:00 Begrüßung')
    expect(event.allDay).toBe(true)
  })
})

// The ways German minutes write a time after a date. 16 June 2027 is in summer time (UTC+2).
describe('extractEventsFromMinutes — times after a date', () => {
  const read = (text: string) => {
    const result = extractEventsFromMinutes(text)
    return result.map((e) => [e.date.toISOString(), e.endDate?.toISOString() ?? null, e.allDay, e.doubt, e.location])
  }
  const at18 = '2027-06-16T16:00:00.000Z'
  const at20 = '2027-06-16T18:00:00.000Z'
  const day = '2027-06-16T00:00:00.000Z'

  it.each([
    ['18:00', null],
    ['18:00 Uhr', null],
    ['18.00 Uhr', null],
    ['18 Uhr', null],
    ['um 18 Uhr', null],
    ['um 18:00', null],
    ['ab 18 Uhr', null],
    ['(18:00)', null],
    ['(18 Uhr)', null],
    ['18:00h', null],
    ['18:00 h', null],
    ['18:00h s.t.', null],
    ['18:00h - 20:00h', at20],
    ['18:00 Uhr s.t.', null],
    ['18:00 Uhr (s.t.)', null],
    ['18 Uhr (s. t.)', null],
    ['18:00 s.t', null],
    ['at 18:00', null],
    ['von 18:00 bis 20:00 Uhr', at20],
    ['18-20 Uhr', at20],
    ['18:00 - 20:00 Uhr', at20],
    ['18:00–20:00', at20],
    ['18.00 bis 20.00 Uhr', at20],
    ['18 Uhr bis 20 Uhr', at20],
    ['(18:00 - 20:00 Uhr)', at20],
    ['from 18:00 to 20:00', at20],
    ['18:00-20', at20],
    ['18:00-20h', at20],
    ['18:00-20 h', at20],
    ['18:00h-20h', at20],
    ['18:00-20 Uhr', at20],
    ['(18:00-20)', at20],
    ['18:00 until 20:00', at20],
    ['18 till 20 Uhr', at20],
  ])('reads "%s" and leaves only the place', (spelling, end) => {
    expect(read(`Nächstes Treffen: 16.06.2027 ${spelling}, Raum 2`)).toEqual([[at18, end, false, null, 'Raum 2']])
    expect(read(`Nächstes Treffen: 16.06.2027, ${spelling}`)).toEqual([[at18, end, false, null, null]])
    expect(read(`Sitzung am 16.06.2027 ${spelling}.`)).toEqual([[at18, end, false, null, null]])
  })

  it('reads dates written with slashes or dashes, as English minutes do', () => {
    expect(read('Next meeting 16/06/2027 18:00, then 16-06-2027 at 20:00.').map((e) => e[0])).toEqual([at18, at20])
    expect(read('Nächstes Treffen: 16-06-2027, um 18 Uhr, Raum 2')).toEqual([[at18, null, false, null, 'Raum 2']])
  })

  it('takes a short date in the next-meeting field as a date', () => {
    expect(read('Nächstes Treffen: 1.6.27').map((e) => [e[0], e[3]])).toEqual([['2027-06-01T00:00:00.000Z', null]])
  })

  it('reads a time after a dash', () => {
    expect(read('Nächstes Treffen: 16.06.2027 – 18 Uhr, Raum 2')).toEqual([[at18, null, false, null, 'Raum 2']])
  })

  it('reads a date written with blanks after the dots', () => {
    expect(read('Nächstes Treffen: 16. 06. 2027 18 Uhr, Raum 2')).toEqual([[at18, null, false, null, 'Raum 2']])
    expect(read('Abgabe bis 16. 6.2027.')).toEqual([[day, null, true, null, null]])
    // Blanks need a four-digit year, so a numbered list is not a date.
    expect(read('TOP 1. 2. 27 Anträge')).toEqual([])
  })

  it('offers a number that may be no date only as doubtful, and never part of a longer number', () => {
    expect(read('Umstellung auf Version 1.2.27.').map((e) => e[3])).toEqual(['date'])
    expect(read('Frist 01.02.27.').map((e) => e[3])).toEqual([null])
    expect(read('Frist 1.2.2027.').map((e) => e[3])).toEqual([null])
    expect(read('Am 1.2.27 18:00 tagen wir.').map((e) => e[3])).toEqual([null])
    expect(read('Version 1.2.2027.3 und Abschnitt 127.1.2.2027')).toEqual([])
  })

  it.each([
    '18.00',
    '(Mittwoch), 18 Uhr',
    'Beginn: 18 Uhr',
    'um 18',
    '18 Uhr c.t.',
    '18 Uhr 30',
    '6:00 pm',
    '6 pm',
    '6:00 a.m.',
    '18:00 oder 19:00 Uhr',
    '18:00 - 19:00 oder 19:30 Uhr',
    '18:00 bis ca. 20:00 Uhr',
    'um ca. 18 Uhr',
    'sieben Uhr',
    '25:00',
    '14:60',
    '20:00 - 18:00 Uhr',
    '22 bis 24 Uhr',
    '18-20',
    '18h00',
    '18 c.t.',
    '18 s.t.',
    '18.30',
    '18.00-20.00',
    '18.30-20.30',
    '9-12.30',
    '9.30-11.30',
    '18:00 bis etwa 20:00 Uhr',
    '18:00 bis voraussichtlich 20h',
    '18:00 Uhr (bis 20:00 Uhr)',
    '18:00 Uhr (Ende gegen 20 Uhr)',
    '18:00 Uhr, Ende: 20 Uhr',
    '18:00 Uhr – ca 20:00 Uhr',
    '18:00, 19:00',
    '18 Uhr bis 20',
    '18:00 - 20',
    '6 Uhr abends',
    '3 Uhr nachmittags',
    '8:00 abends',
    '1 Uhr nachts',
    '6:00 in the evening',
    '3:00 in the afternoon',
    'um halb 7',
    '18:00 ct',
    '18 Uhr c.t',
    '18:00 Uhr (c.t.)',
    '18 c.t',
    '9 Uhr morgens bis 8 Uhr abends',
    '18:00-20 Personen',
    '18:00-20. Etage 3',
    '18:00 bis halb 8',
    '18:00 Uhr bis Mitternacht',
    '18:00 to midnight',
    '18:00 & 19:00',
    '18:00 bzw. 19:00',
    '18:00 sowie 19.30 Uhr',
    '18:00 -- 20:00',
    '18:00 until ca. 20:00',
    '18:00:00',
  ])('says it did not understand "%s" and offers the day without a time', (spelling) => {
    expect(read(`Nächstes Treffen: 16.06.2027 ${spelling}, Raum 2`)).toEqual([[day, null, true, 'time', null]])
    expect(read(`Sitzung am 16.06.2027 ${spelling}.`)).toEqual([[day, null, true, 'time', null]])
  })

  // "6 Uhr abends" is 18:00. A part of the day is not read, wherever it stands beside the time.
  it.each([
    'abends',
    'spätabends',
    'nachmittags',
    'spätnachmittags',
    'mittags',
    'nachts',
    'am Abend',
    'am späten Abend',
    'am Nachmittag',
    'am Mittag',
    'am Mittwochabend',
    'Mittwoch Abend',
    'am Mi. Abend',
    'abds.',
    'nachm.',
    'nm.',
    'morgen Abend',
    'zu Mittag',
    'in den Abendstunden',
    'in den späten Nachmittagsstunden',
    'heute Abend',
    'gegen Abend',
    'in der Nacht',
    'pm',
    'p.m',
    'p. m.',
    'in the evening',
    'in the late afternoon',
    'this evening',
    'on Wednesday evening',
    'at night',
    'tonight',
    'noon',
    'at noon',
  ])('asks the person to check a time with "%s"', (part) => {
    for (const time of ['6 Uhr', '6:00', 'von 6 bis 8 Uhr', '6:00 - 8:00', '6:00 to 8', 'from 6:00 to 8', '6:00 bis 8', '6:00, 8']) {
      expect(read(`Nächstes Treffen: 16.06.2027 ${time} ${part}, Raum 2`), time).toEqual([[day, null, true, 'time', null]])
      expect(read(`Sitzung am 16.06.2027 ${time} ${part} in Raum 2.`), time).toEqual([[day, null, true, 'time', null]])
    }
    expect(read(`Nächstes Treffen: 16.06.2027 (6:00 ${part}), Raum 2`)).toEqual([[day, null, true, 'time', null]])
  })

  it.each(['6:00-8pm', '6:00 - 8pm', '6:00 to 8pm', '6 abends', '6 p.m, Raum 2', '6:00 Uhr, abends', '14 Uhr bis abends', '9 Uhr und am Abend'])(
    'asks the person to check "%s"',
    (spelling) => {
      expect(read(`Nächstes Treffen: 16.06.2027 ${spelling}`)).toEqual([[day, null, true, 'time', null]])
      expect(read(`Sitzung am 16.06.2027 ${spelling}.`)).toEqual([[day, null, true, 'time', null]])
    },
  )

  it.each([
    'Treffen am Mittwochabend, 16.06.2027 um 6 Uhr.',
    'Treffen am Mittwoch Abend, 16.06.2027 um 6 Uhr.',
    'Treffen Mi. abends, 16.06.2027 um 6 Uhr.',
    'Treffen Mi. Abend, 16.06.2027 um 6 Uhr.',
    'Treffen am Abend des 16.06.2027 um 6 Uhr.',
    'Treffen abends am 16.06.2027 um 6:00.',
    'Meeting on Wednesday evening, 16/06/2027 at 6:00.',
  ])('asks the person to check an early hour after "%s"', (text) => {
    expect(read(text)).toEqual([[day, null, true, 'time', null]])
  })

  it('reads an hour of the afternoon when the part of the day stands before the date', () => {
    expect(read('Treffen am Mittwochabend, 16.06.2027 um 18 Uhr.')).toEqual([[at18, null, false, null, null]])
    // Another line says nothing about this date.
    expect(read('Grillen am Abend\n16.06.2027 9 Uhr')).toEqual([['2027-06-16T07:00:00.000Z', null, false, null, null]])
  })

  it.each([
    'Abendmensa',
    'Abend-Café',
    'am Mittagstisch',
    'Nachtcafé',
    'am Abendberg 3',
    'am alten Markt',
    'am Sonnabend',
    'Spieleabend',
    'Abend der offenen Tür',
    'Night Café',
    'Nachmittagsbetreuung',
    'am Mittwoch im Abendraum',
  ])('takes "%s" after an understood time as the place', (place) => {
    expect(read(`Nächstes Treffen: 16.06.2027 18:00 ${place}`)).toEqual([[at18, null, false, null, place]])
  })

  it.each([
    [', Raum 2', 'Raum 2'],
    [' 3 Personen', '3 Personen'],
    [' Raum 2.14', 'Raum 2.14'],
    [' 3. OG', '3. OG'],
    [' Beitrag 12.50 Euro', 'Beitrag 12.50 Euro'],
    [' Abstimmung 5:2', 'Abstimmung 5:2'],
    [' Abstimmung 12:10:3', 'Abstimmung 12:10:3'],
    [' - 18.06.2027', null],
  ])('sees no time in "%s"', (tail, location) => {
    expect(read(`Nächstes Treffen: 16.06.2027${tail}`)[0]).toEqual([day, null, true, null, location])
  })

  it.each(['(3h)', '3 h', '8 h', '2.30 h', '18h', '18 h'])('does not read "%s" as a clock time', (spelling) => {
    expect(read(`Workshop am 16.06.2027 ${spelling} in Raum 2.`)).toEqual([[day, null, true, 'time', null]])
  })

  it('takes only a lower-case h for "Uhr"', () => {
    expect(read('Nächstes Treffen: 16.06.2027 18:00H 3')).toEqual([[at18, null, false, null, 'H 3']])
  })

  it.each(['H 3', 'H 1.12', 'H-Gebäude, Raum 2', 'h 3'])('keeps every word of the place "%s" after a time', (place) => {
    expect(read(`Nächstes Treffen: 16.06.2027 18:00 ${place}`)).toEqual([[at18, null, false, null, place]])
  })

  it('makes no date out of the digits of a time range', () => {
    expect(read('Nächstes Treffen: 16.06.2027 9-12.30 Uhr, Raum 2')).toEqual([
      ['2027-06-16T07:00:00.000Z', '2027-06-16T10:30:00.000Z', false, null, 'Raum 2'],
    ])
    expect(read('Frist 16.06-2027.')).toEqual([])
  })

  it.each([
    [' 2 Gäste', '2 Gäste'],
    [' - 3. OG', '3. OG'],
    [' – Raum 2', 'Raum 2'],
    [', bis auf Weiteres Raum 2', 'bis auf Weiteres Raum 2'],
    [' und Raum 2.30', 'und Raum 2.30'],
    [' St. Georgen', 'St. Georgen'],
    [' CT-Raum', 'CT-Raum'],
    [' S.T.-Raum', 'S.T.-Raum'],
    [' s.t.-Raum', 's.t.-Raum'],
    [' & Raum 2.30', '& Raum 2.30'],
    [' until further notice', 'until further notice'],
  ])('takes "%s" after an understood time as the place', (tail, location) => {
    expect(read(`Nächstes Treffen: 16.06.2027 18:00 Uhr${tail}`)).toEqual([[at18, null, false, null, location]])
  })

  it.each(['9 Uhr morgens', '9:00 vormittags', '9 Uhr am Vormittag', 'um 9 Uhr am Morgen', '9:00 in the morning'])(
    'reads "%s", which says no more than the hour',
    (spelling) => {
      const at9 = '2027-06-16T07:00:00.000Z'
      expect(read(`Nächstes Treffen: 16.06.2027 ${spelling}, Raum 2`)).toEqual([[at9, null, false, null, 'Raum 2']])
      expect(read(`Sitzung am 16.06.2027 ${spelling}.`)).toEqual([[at9, null, false, null, null]])
    },
  )

  it('drops only the bracket that belongs to the time', () => {
    const place = (tail: string) => read(`Nächstes Treffen: 16.06.2027 ${tail}`).map((e) => [e[0], e[3], e[4]])
    expect(place('(18:00 Uhr in Raum 2), danach Essen')).toEqual([[at18, null, 'in Raum 2, danach Essen']])
    expect(place('(18:00 Uhr, Raum 2 (EG)), danach Essen')).toEqual([[at18, null, 'Raum 2 (EG), danach Essen']])
    expect(place('(18:00 Uhr) Raum 2 (EG)')).toEqual([[at18, null, 'Raum 2 (EG)']])
    expect(place('(18:00 Uhr, Raum 2)')).toEqual([[at18, null, 'Raum 2']])
  })

  it.each(['bis Sonntag, 20.06.2027 16 Uhr', 'bis So., den 20.06.2027 16 Uhr', 'until Sunday, 20/06/2027 16:00'])(
    'takes "%s" as an end it cannot read',
    (end) => {
      expect(read(`Klausur 16.06.2027 10:00 ${end}.`).map((e) => [e[0], e[3]])).toEqual([
        [day, 'time'],
        ['2027-06-20T14:00:00.000Z', null],
      ])
    },
  )

  it.each([
    ['16.06.2027, 23.06.2027 und 30.06.2027 um 18 Uhr', ['time', 'time', null]],
    ['16.06.2027 & 23.06.2027 18:00', ['time', null]],
    ['Mi, 16.06.2027 und Mi, 23.06.2027 um 18 Uhr', ['time', null]],
    ['16.06.2027 und 23.06.2027, jeweils 18 Uhr', ['time', 'time']],
    ['16.06.2027 und 23.06.2027', [null, null]],
    ['16.06.2027 und 23.06.2027 in Raum 2', [null, null]],
    ['16.06.2027 9 Uhr und 23.06.2027 18 Uhr', [null, null]],
  ])('marks the dates that share the time of a later one: "%s"', (dates, doubts) => {
    expect(read(`Sitzungen: ${dates}.`).map((e) => e[3])).toEqual(doubts)
    expect(read(`Nächstes Treffen: ${dates}`).map((e) => e[3])).toEqual(doubts)
  })

  it('takes a later date as an end it cannot read', () => {
    expect(read('Nächstes Treffen: 16.06.2027 18:00 - 17.06.2027 12:00').map((e) => e.slice(0, 4))).toEqual([
      [day, null, true, 'time'],
      ['2027-06-17T10:00:00.000Z', null, false, null],
    ])
  })

  it('leaves the place empty when the line names another date', () => {
    expect(read('Nächstes Treffen: 16.06.2027 18 Uhr und 23.06.2027 19 Uhr, Raum 2')).toEqual([
      [at18, null, false, null, null],
      ['2027-06-23T17:00:00.000Z', null, false, null, null],
    ])
  })

  it('keeps a room number after an understood time', () => {
    expect(read('Nächstes Treffen: 16.06.2027 18:00, 2.15')).toEqual([[at18, null, false, null, '2.15']])
    expect(read('Nächstes Treffen: 16.06.2027 18 Uhr Raum 2.30')).toEqual([[at18, null, false, null, 'Raum 2.30']])
  })

  it('does not read the German word "am" as a time of day', () => {
    expect(read('Nächstes Treffen: 16.06.2027 18:00 am Campus')).toEqual([[at18, null, false, null, 'am Campus']])
  })

  it('gives a time only to the date it follows', () => {
    expect(read('Abgabe bis 12.06.2027, Sitzung 16.06.2027 um 18 Uhr').map((e) => [e[0], e[3]])).toEqual([
      ['2027-06-12T00:00:00.000Z', null],
      [at18, null],
    ])
  })

  it.each(['18:00 Uhr c.t.', '18:00 oder 19:00 Uhr', '22:00 - 02:00 Uhr'])(
    'keeps the row in doubt "%s" beside a timed one on the same day',
    (spelling) => {
      const text = `Vorstand am 16.06.2027 10:00 Uhr.\nVollversammlung am 16.06.2027 ${spelling} im Audimax.`
      expect(read(text).map((e) => [e[0], e[3]])).toEqual([
        ['2027-06-16T08:00:00.000Z', null],
        [day, 'time'],
      ])
    },
  )

  it('keeps a doubt when the same day is also named plainly', () => {
    expect(read('Abgabe bis 16.06.2027.\nTreffen 16.06.2027 (Beginn 18 Uhr).').map((e) => e[3])).toEqual(['time'])
  })

  // Berlin skips 02:00-03:00 on 28 March 2027 and runs it twice on 31 October 2027.
  it.each([
    ['28.03.2027 02:30', '2027-03-28'],
    ['31.10.2027 02:30', '2027-10-31'],
    ['28.03.2027 01:00 - 02:30', '2027-03-28'],
    ['31.10.2027 01:00 - 02:30', '2027-10-31'],
  ])('takes no instant for %s', (written, date) => {
    expect(read(`Nächstes Treffen: ${written}`)).toEqual([[`${date}T00:00:00.000Z`, null, true, 'time', null]])
  })

  it('reads the hours next to the switch', () => {
    expect(read('Nächstes Treffen: 28.03.2027 03:30')[0]![0]).toBe('2027-03-28T01:30:00.000Z')
    expect(read('Nächstes Treffen: 31.10.2027 03:30')[0]![0]).toBe('2027-10-31T02:30:00.000Z')
    expect(read('Nächstes Treffen: 31.10.2027 01:00 - 03:30')[0]!.slice(0, 2)).toEqual([
      '2027-10-30T23:00:00.000Z',
      '2027-10-31T02:30:00.000Z',
    ])
  })
})

describe('minutesHtmlToText', () => {
  it('keeps blocks on their own lines, so a location ends with its paragraph', () => {
    const text = minutesHtmlToText(
      '<p><strong>Nächstes Treffen:</strong>\n  15.06.2026 14:00 Raum 101</p><p>Die Kasse wird geprüft.</p>' +
        '<ul><li>Punkt 1</li><li>Punkt 2<br>weiter</li></ul><table><tr><td>A</td><td>B</td></tr><tr><td>C</td></tr></table>',
    )
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
    expect(lines).toEqual([
      'Nächstes Treffen: 15.06.2026 14:00 Raum 101',
      'Die Kasse wird geprüft.',
      'Punkt 1',
      'Punkt 2',
      'weiter',
      'A B',
      'C',
    ])
    expect(extractEventsFromMinutes(text)[0]!.location).toBe('Raum 101')
  })
})

describe('minutesCandidates — what a published protocol offers', () => {
  const now = new Date('2026-06-10T10:00:00Z')
  const item = (id: string, due: string | Date | null, completed = false, text = `Aufgabe ${id}`) =>
    ({ id, text, due_date: due, completed })
  const whole = (over: Partial<Parameters<typeof minutesCandidates>[0]> = {}) =>
    minutesCandidates({ bodyHtml: null, meetingDate: '2026-06-09', actionItems: [], now, ...over })
  const offer = (over: Partial<Parameters<typeof minutesCandidates>[0]> = {}) => whole(over).candidates

  it('offers the next meeting, other dates and open task due dates, sorted', () => {
    const result = offer({
      bodyHtml: '<p>Nächstes Treffen: 16.06.2026 18:00 Raum 2</p><p>Abgabe bis 12.06.2026.</p>',
      actionItems: [item('i1', '2026-06-14', false, 'Kasse prüfen'), item('i2', '2026-06-15', true), item('i3', null)],
    })
    expect(result.map((c) => [c.kind, c.startAt.toISOString(), c.allDay, c.location])).toEqual([
      ['date', '2026-06-12T00:00:00.000Z', true, null],
      ['deadline', '2026-06-14T00:00:00.000Z', true, null],
      ['meeting', '2026-06-16T16:00:00.000Z', false, 'Raum 2'],
    ])
    expect(result.map((c) => c.key)).toEqual([
      `t${Date.parse('2026-06-12T00:00:00Z')}`,
      'ai1',
      `t${Date.parse('2026-06-16T16:00:00Z')}`,
    ])
    expect(result[1]!.context).toBe('Kasse prüfen')
    expect(result[0]!.context).toContain('Abgabe bis 12.06.2026')
  })

  it('accepts DATE columns handed over as Date objects', () => {
    const result = offer({
      meetingDate: new Date('2026-06-09T00:00:00Z'),
      actionItems: [item('i1', new Date('2026-06-14T00:00:00Z'))],
    })
    expect(result.map((c) => c.startAt.toISOString())).toEqual(['2026-06-14T00:00:00.000Z'])
  })

  it('offers only days after the meeting day and not before today (Europe/Berlin)', () => {
    const bodyHtml = '<p>Am 09.06.2026, 10.06.2026 und 11.06.2026.</p>'
    // 22:30Z on the 10th is already the 11th in Berlin.
    expect(offer({ bodyHtml, now: new Date('2026-06-10T22:30:00Z') }).map((c) => c.startAt.toISOString())).toEqual([
      '2026-06-11T00:00:00.000Z',
    ])
    expect(offer({ bodyHtml }).map((c) => c.startAt.toISOString())).toEqual([
      '2026-06-10T00:00:00.000Z',
      '2026-06-11T00:00:00.000Z',
    ])
    // The meeting day itself is not a follow-up date, also when the meeting is today.
    expect(offer({ bodyHtml, meetingDate: '2026-06-11' })).toEqual([])
  })

  it('cuts a long location to 500 characters and offers at most 50 dates, and says when there are more', () => {
    const long = offer({ bodyHtml: `<p>Nächstes Treffen: 16.06.2026 18:00 ${'x'.repeat(900)}</p>` })
    expect(long[0]!.location).toHaveLength(500)
    const days = (n: number) =>
      whole({
        actionItems: Array.from({ length: n }, (_, i) =>
          item(`i${i}`, new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10)),
        ),
      })
    expect(days(60).candidates).toHaveLength(50)
    expect(days(60).candidates[0]!.startAt.toISOString()).toBe('2026-07-01T00:00:00.000Z')
    expect([days(50).more, days(51).more]).toEqual([false, true])
  })
})

describe('syncPublicHolidays', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterAll(() => {
    globalThis.fetch = originalFetch
  })

  function mockFetchOk(payload: unknown): void {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve(payload),
    }) as unknown as typeof fetch
  }

  it('throws on non-2xx API response', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.resolve([]),
    }) as unknown as typeof fetch

    await expect(
      syncPublicHolidays({ countryCode: 'DE', subdivisionCode: 'DE', year: 2026 }),
    ).rejects.toThrow(/500/)
  })

  it('inserts each returned holiday once', async () => {
    mockFetchOk([
      {
        id: 'holiday-1',
        name: [{ language: 'DE', text: 'Tag der Arbeit' }],
        startDate: '2026-05-01',
        endDate: '2026-05-01',
      },
      {
        id: 'holiday-2',
        name: [{ language: 'DE', text: 'Tag der Deutschen Einheit' }],
        startDate: '2026-10-03',
        endDate: '2026-10-03',
      },
    ])

    await syncPublicHolidays({ countryCode: 'DE', subdivisionCode: 'DE', year: 2026 })

    expect(createEvent).toHaveBeenCalledTimes(2)
    const firstCall = vi.mocked(createEvent).mock.calls[0][0]
    expect(firstCall.source).toBe('holiday')
    expect(firstCall.allDay).toBe(true)
    expect(firstCall.title).toBe('Tag der Arbeit')
  })

  // ── A2: dedup goes through CalendarBackendPort.findEventByExternalId ──────────

  it('skips a holiday that already exists (dedup via the port, not getDb)', async () => {
    mockFetchOk([
      {
        id: 'holiday-1',
        name: [{ language: 'DE', text: 'Tag der Arbeit' }],
        startDate: '2026-05-01',
        endDate: '2026-05-01',
      },
    ])
    // The port reports the holiday already exists on the WRITE backend.
    vi.mocked(findEventByExternalId).mockResolvedValue({
      id: 'existing-evt',
      source: 'holiday',
      externalId: 'holiday-1',
    } as never)

    await syncPublicHolidays({ countryCode: 'DE', subdivisionCode: 'DE', year: 2026 })

    expect(findEventByExternalId).toHaveBeenCalledWith('holiday', 'holiday-1')
    expect(createEvent).not.toHaveBeenCalled()
  })

  it('reads the port for dedup — never getDb — so it is backend-correct in service mode', async () => {
    mockFetchOk([
      {
        id: 'holiday-9',
        name: [{ language: 'DE', text: 'Testtag' }],
        startDate: '2026-12-24',
        endDate: '2026-12-24',
      },
    ])
    // Port says "not present" → createEvent must run, and getDb is never consulted
    // (the old cross-DB dead-read is gone).
    vi.mocked(findEventByExternalId).mockResolvedValue(null)

    await syncPublicHolidays({ countryCode: 'DE', subdivisionCode: 'DE', year: 2026 })

    expect(createEvent).toHaveBeenCalledTimes(1)
    expect(mockGetDb).not.toHaveBeenCalled()
  })
})

