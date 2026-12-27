/**
 * How the calendar service removes events: the rows are locked first, and what is removed, queued for the
 * shared calendar and told to other services is exactly what was locked. And how it answers a change of an
 * event that a removal took first.
 *
 * PG-free: a recording stand-in for the driver's tagged template. api.integration.test.ts says the same
 * against a real database.
 */
import type { AddressInfo } from 'node:net'
import { describe, it, expect } from 'vitest'
import { createServer } from '../src/http/server.ts'
import { buildApiRoutes } from '../src/http/routes.ts'
import { deleteEvent, deleteEventsByExternalId, updateEvent } from '../src/store/events.ts'
import type { Sql } from '../src/tenant-store.ts'

const ID = '3f0c8a52-7d1e-4b8a-9c55-0a1b2c3d4e5f'
const OTHER = '9b1d2e73-4c5a-4f10-8a6b-1f2e3d4c5b6a'

interface Statement {
  text: string
  values: unknown[]
}

/**
 * A connection that records each statement; a SELECT of caldav_uid finds `found`, and an UPDATE or a read
 * of an event finds `event`.
 */
function recorder(found: object[], event: object[] = []) {
  const statements: Statement[] = []
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim()
    statements.push({ text, values })
    if (text.startsWith('INSERT INTO outbox')) return Promise.resolve([{ id: 'outbox-row' }])
    if (/^(UPDATE calendar_events |SELECT e\.\*)/.test(text)) return Promise.resolve(event)
    return Promise.resolve(/^SELECT (id, )?caldav_uid /.test(text) ? found : [])
  }
  // The outbox row passes its payload through the driver's json().
  const sql = Object.assign(tag, { json: (value: unknown) => value }) as unknown as Sql
  return { sql, tag, statements }
}

const writes = (statements: Statement[]) => statements.filter((s) => /^(INSERT|UPDATE|DELETE)/.test(s.text))

describe('deleteEventsByExternalId', () => {
  const two = [
    { id: ID, caldav_uid: 'uid-1' },
    { id: OTHER, caldav_uid: 'uid-2' },
  ]

  it('locks the rows it selects in id order before it writes anything', async () => {
    const { sql, statements } = recorder(two)

    await deleteEventsByExternalId(sql, 'helios', 'election-1')

    expect(statements[0]!.text).toMatch(/^SELECT id, caldav_uid FROM calendar_events .* ORDER BY id FOR UPDATE$/)
  })

  it('removes exactly the rows it selected, by their ids, and returns those ids', async () => {
    const { sql, statements } = recorder(two)

    await expect(deleteEventsByExternalId(sql, 'helios', 'election-1')).resolves.toEqual([
      { id: ID, committeeIds: [] },
      { id: OTHER, committeeIds: [] },
    ])

    const removal = statements.at(-1)!
    expect(removal.text).toBe('DELETE FROM calendar_events WHERE id = ANY(?::uuid[])')
    expect(removal.values).toEqual([[ID, OTHER]])
  })

  it('queues one removal from the shared calendar per selected row with a CalDAV uid, none without', async () => {
    const third = '5a7e0c19-2b4d-4e6f-8a90-b1c2d3e4f5a6'
    const { sql, statements } = recorder([two[0]!, { id: third, caldav_uid: null }, two[1]!])

    await deleteEventsByExternalId(sql, 'helios', 'election-1')

    const queued = statements.filter((s) => s.text.startsWith('INSERT INTO caldav_sync_queue'))
    const insert = "INSERT INTO caldav_sync_queue (event_id, caldav_uid, operation) VALUES (?, ?, 'delete')"
    expect(queued).toEqual([
      { text: insert, values: [ID, 'uid-1'] },
      { text: insert, values: [OTHER, 'uid-2'] },
    ])
    // The row without a uid is removed all the same.
    expect(statements.at(-1)!.values).toEqual([[ID, third, OTHER]])
  })

  it('writes nothing when it selects no row', async () => {
    const { sql, statements } = recorder([])

    await expect(deleteEventsByExternalId(sql, 'helios', 'election-1')).resolves.toEqual([])

    expect(writes(statements)).toEqual([])
  })
})

describe('deleteEvent', () => {
  it('locks the event row before it writes anything', async () => {
    const { sql, statements } = recorder([{ caldav_uid: 'uid-1' }])

    await expect(deleteEvent(sql, ID)).resolves.toBe('uid-1')

    expect(statements[0]!.text).toMatch(/^SELECT caldav_uid FROM calendar_events WHERE id = \? FOR UPDATE$/)
  })

  it('writes nothing and returns undefined when the row is not there', async () => {
    const { sql, statements } = recorder([])

    await expect(deleteEvent(sql, ID)).resolves.toBeUndefined()

    expect(writes(statements)).toEqual([])
  })
})

/**
 * One request against the routes: the pool knows the event, the transaction finds `locked` and, for an
 * update, `event`.
 */
async function request(
  path: string,
  locked: object[],
  {
    method = 'DELETE',
    body,
    event = [],
    stored = { id: ID, source: 'manual' },
  }: { method?: string; body?: object; event?: object[]; stored?: object } = {},
) {
  const pool = recorder([])
  const transaction = recorder(locked, event)
  const sql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      const rows = pool.tag(strings, ...values)
      // The read the route makes before its transaction.
      return pool.statements.at(-1)!.text.startsWith('SELECT e.*') ? Promise.resolve([stored]) : rows
    },
    { begin: async (work: (tx: Sql) => Promise<unknown>) => work(transaction.sql) },
  ) as unknown as Sql
  const server = createServer({ secret: 'secret', routes: buildApiRoutes(async () => sql) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      body: body && JSON.stringify(body),
      headers: {
        'x-internal-auth': 'secret',
        'x-tenant-id': '01920000-0000-7000-8000-0000000000a1',
        'x-tenant-slug': 'delete-a',
      },
    })
    return { status: res.status, answer: await res.json(), pool: pool.statements, transaction: transaction.statements }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe.each([
  { route: `/api/v1/events/${ID}`, locked: [{ caldav_uid: 'uid-1' }] },
  { route: '/api/v1/events/by-external/helios/election-1', locked: [{ id: ID, caldav_uid: 'uid-1' }] },
])('DELETE $route', ({ route, locked }) => {
  it('locks, removes and announces in one transaction', async () => {
    const { status, pool, transaction } = await request(route, locked)

    expect(status).toBe(200)
    expect(transaction[0]!.text).toMatch(/FOR UPDATE$/)
    expect(writes(transaction).map((s) => s.text.split(' ').slice(0, 3).join(' '))).toEqual([
      'INSERT INTO caldav_sync_queue',
      'DELETE FROM calendar_events',
      'INSERT INTO outbox',
    ])
    expect(writes(pool)).toEqual([])
  })
})

describe('DELETE /api/v1/events/:id, when another call removed the event meanwhile', () => {
  it('answers 404 and announces nothing', async () => {
    const { status, answer, transaction } = await request(`/api/v1/events/${ID}`, [])

    expect(status).toBe(404)
    // The app's client reads this text, and only this one, as a missing event.
    expect(answer).toEqual({ success: false, error: 'not found' })
    expect(writes(transaction)).toEqual([])
  })
})

describe('GET /api/v1/events/:id', () => {
  // The app decides from the source too: an election's date is everybody's to see.
  it('carries the source as the row says', async () => {
    for (const source of ['manual', 'helios']) {
      const { answer } = await request(`/api/v1/events/${ID}`, [], { method: 'GET', stored: { id: ID, source } })
      expect(answer).toHaveProperty('source', source)
    }
  })

  // The app decides from this flag who may see the date, so the answer has to carry it.
  it('carries isPublic as the row says', async () => {
    for (const is_public of [true, false]) {
      const { status, answer } = await request(`/api/v1/events/${ID}`, [], {
        method: 'GET',
        stored: { id: ID, source: 'manual', is_public },
      })
      expect(status).toBe(200)
      expect(answer).toHaveProperty('isPublic', is_public)
    }
  })
})

const CHANGE = { title: 'Neu', committeeIds: [OTHER], recurrence: { frequency: 'weekly' } } as const

describe('updateEvent, when the row is not there', () => {
  it('fails after the update statement and writes nothing else', async () => {
    const { sql, statements } = recorder([])
    const input = { title: 'Neu', committeeIds: [OTHER], recurrence: null }

    await expect(updateEvent(sql, ID, input)).rejects.toThrow(`updateEvent: event ${ID} vanished`)

    expect(statements.map((s) => s.text.split(' ').slice(0, 2).join(' '))).toEqual(['UPDATE calendar_events'])
  })
})

describe('PATCH /api/v1/events/:id', () => {
  const patch = (event: object[]) =>
    request(`/api/v1/events/${ID}`, [{ caldav_uid: 'uid-1' }], { method: 'PATCH', body: CHANGE, event })

  it('answers 404, writing and announcing nothing, when another call removed the event meanwhile', async () => {
    const { status, answer, pool, transaction } = await patch([])

    expect(status).toBe(404)
    expect(answer).toEqual({ success: false, error: 'not found' })
    // The update statement alone, which matched no row: no queue entry, no message.
    expect(writes(transaction).map((s) => s.text.split(' ').slice(0, 2).join(' '))).toEqual(['UPDATE calendar_events'])
    expect(writes(pool)).toEqual([])
  })

  it('changes no source, whatever the body says', async () => {
    const { status, transaction } = await request(`/api/v1/events/${ID}`, [{ caldav_uid: 'uid-1' }], {
      method: 'PATCH',
      body: { title: 'Neu', source: 'helios' },
      event: [{ id: ID, source: 'manual' }],
    })

    expect(status).toBe(200)
    const update = transaction.find((s) => s.text.startsWith('UPDATE calendar_events'))!
    expect(update.text).not.toMatch(/\bsource\b/)
    expect(update.values).not.toContain('helios')
  })

  it('queues and announces the change of an event that is there', async () => {
    const { status, transaction } = await patch([{ id: ID, source: 'manual' }])

    expect(status).toBe(200)
    const written = writes(transaction).map((s) => s.text.split(' ').slice(0, 3).join(' '))
    expect(written).toContain('INSERT INTO caldav_sync_queue')
    expect(written.at(-1)).toBe('INSERT INTO outbox')
  })
})
