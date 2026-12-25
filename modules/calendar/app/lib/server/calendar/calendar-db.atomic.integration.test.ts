// The in-process store writes a calendar event completely or not at all, on a real database: a later statement
// is made to fail (by a constraint, or by a trigger where no constraint can), and the earlier ones are gone too.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { getDb } from '../db'
import {
  createEvent,
  deleteEvent,
  deleteEventsByExternalId,
  getEvent,
  updateEvent,
  type CreateEventInput,
  type DbRecurrence,
} from './calendar-db'

/** No unit has this id: the committee insert breaks its foreign key. */
const NO_UNIT = '00000000-0000-4000-8000-000000000000'
const weekly: DbRecurrence = { frequency: 'weekly', interval: 1, until: null, count: null, byday: null, exceptions: null }
/** Breaks the check constraint of event_recurrence.frequency. */
const hourly: DbRecurrence = { ...weekly, frequency: 'hourly' as DbRecurrence['frequency'] }

let unit: string

const input = (over: Partial<CreateEventInput> = {}): CreateEventInput => ({
  title: 'Sitzung',
  description: null,
  location: null,
  startAt: new Date('2026-06-10T09:00:00Z'),
  endAt: new Date('2026-06-10T10:00:00Z'),
  allDay: false,
  eventTypeId: null,
  isMultiCommittee: false,
  createdBy: 'calendar-atomic',
  source: 'manual',
  externalId: null,
  committeeIds: [unit],
  recurrence: weekly,
  ...over,
})

async function stored() {
  const sql = getDb()
  const [counts] = await sql<{ events: number; committees: number; series: number }[]>`
    SELECT (SELECT count(*) FROM calendar_events)::int AS events,
           (SELECT count(*) FROM event_committees)::int AS committees,
           (SELECT count(*) FROM event_recurrence)::int AS series`
  const queue = await sql<{ operation: string }[]>`SELECT operation FROM caldav_sync_queue ORDER BY operation`
  return { ...counts!, queue: queue.map((r) => r.operation) }
}

const nothing = { events: 0, committees: 0, series: 0, queue: [] }
const oneEvent = { events: 1, committees: 1, series: 1, queue: ['create'] }

/** Runs `work` while the database refuses to delete any event. */
async function refusingDeletes(work: () => Promise<void>) {
  const sql = getDb()
  await sql.unsafe(`CREATE OR REPLACE FUNCTION calendar_atomic_refuse() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'calendar-atomic: refused'; END $$`)
  await sql.unsafe(`CREATE TRIGGER calendar_atomic_trg BEFORE DELETE ON calendar_events
    FOR EACH ROW EXECUTE FUNCTION calendar_atomic_refuse()`)
  try {
    await work()
  } finally {
    await sql.unsafe('DROP TRIGGER IF EXISTS calendar_atomic_trg ON calendar_events')
    await sql.unsafe('DROP FUNCTION IF EXISTS calendar_atomic_refuse()')
  }
}

// The store writes is_public, which the calendar service's migration 002 defines. This database is built from
// gremion-ui's migrations: where they have no such column, the suite adds it for its own run.
let addedPublicColumn = false

beforeAll(async () => {
  const sql = getDb()
  const found = await sql`
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'calendar_events' AND column_name = 'is_public'`
  if (found.length > 0) return
  await sql`ALTER TABLE calendar_events ADD COLUMN is_public BOOLEAN NOT NULL DEFAULT false`
  addedPublicColumn = true
})

afterAll(async () => {
  if (addedPublicColumn) await getDb()`ALTER TABLE calendar_events DROP COLUMN is_public`
})

beforeEach(async () => {
  const sql = getDb()
  await sql`TRUNCATE calendar_events, caldav_sync_queue CASCADE`
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO org_units (name, kind) VALUES ('Kalender-Gremium', 'committee') RETURNING id`
  unit = row!.id
})

afterEach(async () => {
  const sql = getDb()
  await sql`TRUNCATE calendar_events, caldav_sync_queue CASCADE`
  await sql`DELETE FROM org_units WHERE id = ${unit}`
})

describe('a calendar event is written completely or not at all', () => {
  it('a create that succeeds stores the event, its committee, its series and its queue entry', async () => {
    const event = await createEvent(input())

    expect(event.committeeIds).toEqual([unit])
    expect(await stored()).toEqual(oneEvent)
  })

  it('a create whose committee insert fails leaves no event', async () => {
    await expect(createEvent(input({ committeeIds: [NO_UNIT] }))).rejects.toMatchObject({ code: '23503' })

    expect(await stored()).toEqual(nothing)
  })

  it('a create whose series insert fails leaves no event and no committee', async () => {
    await expect(createEvent(input({ recurrence: hourly }))).rejects.toMatchObject({ code: '23514' })

    expect(await stored()).toEqual(nothing)
  })

  it('an update whose committee insert fails changes nothing', async () => {
    const { id } = await createEvent(input())

    await expect(updateEvent(id, { title: 'Neu', committeeIds: [NO_UNIT] })).rejects.toMatchObject({ code: '23503' })

    expect(await getEvent(id)).toMatchObject({ title: 'Sitzung', committeeIds: [unit] })
    expect(await stored()).toEqual(oneEvent)
  })

  it('an update whose series insert fails keeps the old title, committee and series', async () => {
    const { id } = await createEvent(input())

    await expect(updateEvent(id, { title: 'Neu', committeeIds: [], recurrence: hourly })).rejects.toMatchObject({
      code: '23514',
    })

    expect(await getEvent(id)).toMatchObject({ title: 'Sitzung', committeeIds: [unit], recurrence: weekly })
    expect(await stored()).toEqual(oneEvent)
  })

  it('a delete that fails queues no CalDAV removal', async () => {
    const { id } = await createEvent(input())

    await refusingDeletes(async () => {
      await expect(deleteEvent(id)).rejects.toThrow('calendar-atomic: refused')
    })

    expect(await stored()).toEqual(oneEvent)
  })

  it('a delete by external id that fails queues no CalDAV removal', async () => {
    await createEvent(input({ source: 'helios', externalId: 'calendar-atomic' }))

    await refusingDeletes(async () => {
      await expect(deleteEventsByExternalId('helios', 'calendar-atomic')).rejects.toThrow('calendar-atomic: refused')
    })

    expect(await stored()).toEqual(oneEvent)
  })

  it('two deletes of one event at the same time both finish, with one CalDAV removal', async () => {
    const { id, caldavUid } = await createEvent(input())

    const answers = await Promise.all([deleteEvent(id), deleteEvent(id)])

    expect(answers.filter((a) => a !== null)).toEqual([caldavUid])
    expect(await stored()).toEqual({ ...nothing, queue: ['create', 'delete'] })
  })

  it('two deletes by external id at the same time both finish, with one CalDAV removal', async () => {
    await createEvent(input({ source: 'helios', externalId: 'calendar-atomic' }))

    const counts = await Promise.all([
      deleteEventsByExternalId('helios', 'calendar-atomic'),
      deleteEventsByExternalId('helios', 'calendar-atomic'),
    ])

    expect(counts.toSorted()).toEqual([0, 1])
    expect(await stored()).toEqual({ ...nothing, queue: ['create', 'delete'] })
  })
})
