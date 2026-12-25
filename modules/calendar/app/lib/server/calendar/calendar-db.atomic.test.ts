// The in-process store writes a calendar event completely or not at all: the event row, its committees, its
// recurrence and its CalDAV queue entry are one transaction. The fake below keeps the one property under test:
// a statement on the pool counts at once, a statement in a transaction only when the whole callback succeeds,
// and the pool cannot see a row that is not committed. calendar-db.atomic.integration.test.ts says the same
// against a real database.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ID = '3f0c8a52-7d1e-4b8a-9c55-0a1b2c3d4e5f'
const WITHOUT_COPY = '3f0c8a52-7d1e-4b8a-9c55-0a1b2c3d4e61'

const h = vi.hoisted(() => ({
  committed: [] as string[],
  inTransaction: [] as string[],
  onPool: [] as string[],
  failOn: null as string | null,
  /** What the SELECT by external id finds. */
  selected: [] as { id: string; caldav_uid: string | null }[],
  /** The values of every DELETE FROM calendar_events. */
  deleted: [] as unknown[][],
}))

vi.mock('$lib/server/db', () => {
  const isWrite = (text: string) => /^(INSERT|UPDATE|DELETE)/.test(text)
  const connection = (done: (text: string) => void) =>
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?').replace(/\s+/g, ' ').trim()
      if (h.failOn !== null && text.startsWith(h.failOn)) throw new Error(`refused: ${h.failOn}`)
      done(text)
      if (text.startsWith('DELETE FROM calendar_events')) h.deleted.push(values)
      if (text.startsWith('INSERT INTO calendar_events')) return [{ id: ID }]
      if (text.startsWith('SELECT caldav_uid')) return [{ caldav_uid: 'uid-1' }]
      if (text.startsWith('SELECT id, caldav_uid')) return h.selected
      if (text.startsWith('SELECT e.*')) {
        const stored = h.committed.some((s) => /^(INSERT INTO|UPDATE) calendar_events/.test(s))
        return stored ? [{ id: ID, source: 'manual' }] : []
      }
      return []
    }
  const pool = Object.assign(
    connection((text) => {
      h.onPool.push(text)
      if (isWrite(text)) h.committed.push(text)
    }),
    {
      begin: async (work: (tx: unknown) => Promise<unknown>) => {
        const staged: string[] = []
        const result = await work(
          connection((text) => {
            h.inTransaction.push(text)
            if (isWrite(text)) staged.push(text)
          }),
        )
        h.committed.push(...staged)
        return result
      },
    },
  )
  return { getDb: () => pool }
})
vi.mock('$lib/server/config', () => ({ readConfig: () => ({}) }))

import { createEvent, updateEvent, deleteEvent, deleteEventsByExternalId, type CreateEventInput } from './calendar-db'

const recurrence = { frequency: 'weekly' as const, interval: 1, until: null, count: null, byday: null, exceptions: null }
const input: CreateEventInput = {
  title: 'Sitzung',
  description: null,
  location: null,
  startAt: new Date('2026-06-10T09:00:00Z'),
  endAt: new Date('2026-06-10T10:00:00Z'),
  allDay: false,
  eventTypeId: null,
  isMultiCommittee: false,
  createdBy: 'u',
  source: 'manual',
  externalId: null,
  committeeIds: [ID],
  recurrence,
}

/** Each written table, in order: what a call that succeeds leaves behind. */
const tables = () => h.committed.map((s) => /^(INSERT INTO|UPDATE|DELETE FROM) \w+/.exec(s)![0])

const writers = [
  {
    name: 'createEvent',
    run: () => createEvent(input),
    writes: [
      'INSERT INTO calendar_events',
      'INSERT INTO event_committees',
      'INSERT INTO event_recurrence',
      'INSERT INTO caldav_sync_queue',
    ],
  },
  {
    name: 'updateEvent',
    run: () => updateEvent(ID, { title: 'Neu', committeeIds: [ID], recurrence }),
    writes: [
      'UPDATE calendar_events',
      'DELETE FROM event_committees',
      'INSERT INTO event_committees',
      'DELETE FROM event_recurrence',
      'INSERT INTO event_recurrence',
      'INSERT INTO caldav_sync_queue',
    ],
  },
  {
    name: 'deleteEvent',
    run: () => deleteEvent(ID),
    writes: ['INSERT INTO caldav_sync_queue', 'DELETE FROM calendar_events'],
  },
  {
    name: 'deleteEventsByExternalId',
    run: () => deleteEventsByExternalId('helios', 'election-1'),
    writes: ['INSERT INTO caldav_sync_queue', 'DELETE FROM calendar_events'],
  },
]

beforeEach(() => {
  h.committed.length = 0
  h.inTransaction.length = 0
  h.onPool.length = 0
  h.failOn = null
  h.selected = [{ id: ID, caldav_uid: 'uid-1' }]
  h.deleted.length = 0
})

describe.each(writers)('calendar store: $name', ({ run, writes }) => {
  it('writes the same statements in the same order', async () => {
    await run()
    expect(tables()).toEqual(writes)
  })

  it.each(writes)('keeps nothing when "%s" fails, and passes the error on', async (statement) => {
    h.failOn = statement
    await expect(run()).rejects.toThrow(`refused: ${statement}`)
    expect(h.committed).toEqual([])
  })
})

// Two deletes of one event would otherwise both hold the key lock their queue entry takes, and then
// each wait for the other one's DELETE.
describe.each([
  { name: 'deleteEvent', run: () => deleteEvent(ID) },
  { name: 'deleteEventsByExternalId', run: () => deleteEventsByExternalId('helios', 'election-1') },
])('calendar store: $name', ({ run }) => {
  it('locks the event rows before it writes anything', async () => {
    await run()
    expect(h.inTransaction[0]).toMatch(/^SELECT .* FROM calendar_events .* FOR UPDATE$/)
    expect(h.onPool).toEqual([])
  })
})

describe('calendar store: deleteEventsByExternalId', () => {
  const OTHER = '9b1d2e73-4c5a-4f10-8a6b-1f2e3d4c5b6a'

  it('locks the rows it selects in id order, so two calls take them alike', async () => {
    await deleteEventsByExternalId('helios', 'election-1')

    expect(h.inTransaction[0]).toBe('SELECT id, caldav_uid FROM calendar_events WHERE source = ? AND external_id = ? ORDER BY id FOR UPDATE')
  })

  it('removes exactly the rows it selected, by their ids, and queues each one that has a CalDAV copy', async () => {
    h.selected = [
      { id: ID, caldav_uid: 'uid-1' },
      { id: OTHER, caldav_uid: 'uid-2' },
      { id: WITHOUT_COPY, caldav_uid: null },
    ]

    await expect(deleteEventsByExternalId('helios', 'election-1')).resolves.toBe(3)

    expect(h.committed.at(-1)).toBe('DELETE FROM calendar_events WHERE id = ANY(?::uuid[])')
    expect(h.deleted).toEqual([[[ID, OTHER, WITHOUT_COPY]]])
    expect(h.committed.filter((text) => text.startsWith('INSERT INTO caldav_sync_queue'))).toHaveLength(2)
  })

  it('writes nothing when it selects no row', async () => {
    h.selected = []

    await expect(deleteEventsByExternalId('helios', 'election-1')).resolves.toBe(0)

    expect(h.committed).toEqual([])
  })
})
