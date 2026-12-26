/**
 * Which committees the outbox row of an event change names. The app's audit intake files the entry under the
 * event's committee when `committeeIds` holds exactly one, so every write names all of them: a new event the
 * ones it was given, a change and a removal the ones the event had BEFORE, read while the row is locked.
 *
 * PG-free: the real server, routes and store, with a stand-in for the driver's tagged template that keeps the
 * committees of each event and records the statements in order.
 */
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { createServer } from '../src/http/server.ts'
import { buildApiRoutes } from '../src/http/routes.ts'
import type { Sql } from '../src/tenant-store.ts'

const EVENT = '3f0c8a52-7d1e-4b8a-9c55-0a1b2c3d4e5f'
const OTHER = '9b1d2e73-4c5a-4f10-8a6b-1f2e3d4c5b6a'
const FIRST = 'c0000000-0000-4000-8000-000000000001'
const SECOND = 'c0000000-0000-4000-8000-000000000002'
const THIRD = 'c0000000-0000-4000-8000-000000000003'

let committees: Map<string, string[]>
let statements: string[]
let queued: Record<string, unknown>[]

const eventRow = (id: string) => ({
  id,
  title: 'Meeting',
  source: 'manual',
  external_id: null,
  caldav_uid: 'uid',
  start_at: new Date('2027-01-01T10:00:00Z'),
  end_at: new Date('2027-01-01T11:00:00Z'),
})

function answer(text: string, values: unknown[]): unknown[] {
  const id = String(values[0])
  if (text.startsWith('INSERT INTO outbox')) {
    queued.push(values[1] as Record<string, unknown>)
    return [{ id: 'outbox-row' }]
  }
  if (text.startsWith('SELECT committee_id FROM event_committees')) {
    return (committees.get(id) ?? []).map((committee_id) => ({ committee_id }))
  }
  if (text.startsWith('SELECT event_id, committee_id FROM event_committees')) {
    return (values[0] as string[]).flatMap((event_id) =>
      (committees.get(event_id) ?? []).map((committee_id) => ({ event_id, committee_id })),
    )
  }
  if (text.startsWith('DELETE FROM event_committees')) committees.delete(id)
  if (text.startsWith('INSERT INTO event_committees')) committees.set(id, values[1] as string[])
  if (text.startsWith('DELETE FROM calendar_events')) {
    for (const gone of [values[0]].flat()) committees.delete(String(gone))
  }
  if (text.startsWith('INSERT INTO calendar_events')) return [eventRow(EVENT)]
  if (text.startsWith('UPDATE calendar_events')) return [{ id: EVENT }]
  if (text.startsWith('SELECT id, caldav_uid FROM calendar_events')) {
    return [EVENT, OTHER].map((each) => ({ id: each, caldav_uid: 'uid' }))
  }
  if (text.startsWith('SELECT caldav_uid')) return [{ caldav_uid: 'uid' }]
  if (text.startsWith('SELECT e.*')) return [eventRow(id)]
  return []
}

const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  statements.push(text)
  return Promise.resolve(answer(text, values))
}
const sql = Object.assign(tag, {
  json: (value: unknown) => value,
  begin: async (work: (tx: unknown) => Promise<unknown>) => {
    statements.push('BEGIN')
    const result = await work(sql)
    statements.push('COMMIT')
    return result
  },
}) as unknown as Sql

let server: Server
let base: string

beforeAll(async () => {
  server = createServer({ secret: 'secret', routes: buildApiRoutes(async () => sql) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise((resolve) => server.close(resolve)))
beforeEach(() => {
  committees = new Map([
    [EVENT, [FIRST, SECOND]],
    [OTHER, [THIRD]],
  ])
  statements = []
  queued = []
})

async function send(method: string, path: string, body?: object): Promise<number> {
  const res = await fetch(base + path, {
    method,
    body: body && JSON.stringify(body),
    headers: {
      'x-internal-auth': 'secret',
      'x-tenant-id': '01920000-0000-7000-8000-0000000000a1',
      'x-tenant-slug': 'committees-a',
    },
  })
  await res.arrayBuffer()
  return res.status
}

/**
 * The row is locked, then its committees are read, and both happen in the change's transaction before it writes
 * the event or its committee links.
 */
function readUnderLock(): void {
  const inside = statements.slice(statements.indexOf('BEGIN') + 1)
  const lock = inside.findIndex((s) => /FROM calendar_events .*FOR UPDATE$/.test(s))
  const read = inside.findIndex((s) => /^SELECT .*FROM event_committees/.test(s))
  const write = inside.findIndex((s) => /^(INSERT INTO|UPDATE|DELETE FROM) (calendar_events|event_committees)/.test(s))
  expect(lock).toBeGreaterThanOrEqual(0)
  expect(read).toBeGreaterThan(lock)
  expect(write).toBeGreaterThan(read)
}

describe('the committees an event change names', () => {
  it('a new event names every committee it was given', async () => {
    committees.clear()
    const body = {
      title: 'Meeting',
      startAt: '2027-01-01T10:00:00Z',
      endAt: '2027-01-01T11:00:00Z',
      createdBy: 'x',
      committeeIds: [FIRST, SECOND],
    }

    expect(await send('POST', '/api/v1/events', body)).toBe(201)

    expect(queued.map((p) => p['committeeIds'])).toEqual([[FIRST, SECOND]])
  })

  it('a change names the committees from before it, also when it replaces them', async () => {
    expect(await send('PATCH', `/api/v1/events/${EVENT}`, { committeeIds: [THIRD] })).toBe(200)

    expect(committees.get(EVENT)).toEqual([THIRD])
    expect(queued.map((p) => p['committeeIds'])).toEqual([[FIRST, SECOND]])
    readUnderLock()
  })

  it('a change of something else names them too', async () => {
    expect(await send('PATCH', `/api/v1/events/${OTHER}`, { title: 'Moved' })).toBe(200)

    expect(queued.map((p) => p['committeeIds'])).toEqual([[THIRD]])
  })

  it('a removal names the committees the event had', async () => {
    expect(await send('DELETE', `/api/v1/events/${EVENT}`)).toBe(200)

    expect(queued.map((p) => p['committeeIds'])).toEqual([[FIRST, SECOND]])
    readUnderLock()
  })

  it('a removal by external id names each event’s own committees', async () => {
    expect(await send('DELETE', '/api/v1/events/by-external/helios/election-1')).toBe(200)

    expect(queued.map((p) => [p['eventDbId'], p['committeeIds']])).toEqual([
      [EVENT, [FIRST, SECOND]],
      [OTHER, [THIRD]],
    ])
    readUnderLock()
  })
})
