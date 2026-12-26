/**
 * Who a change is recorded for: the header x-actor-sub goes into the outbox payload of every event write, as
 * `actor`, the name the app's audit intake reads. It grants nothing and never stops a change.
 *
 * PG-free: the real server and routes, with the store and the outbox insert replaced.
 */
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { createServer } from '../src/http/server.ts'
import { buildApiRoutes } from '../src/http/routes.ts'
import { enqueueOutbox } from '../src/outbox.ts'
import type { Sql } from '../src/tenant-store.ts'

const EVENT = '3f0c8a52-7d1e-4b8a-9c55-0a1b2c3d4e5f'
const ANNA = '11111111-2222-4333-8444-555555555555'
const BEN = '99999999-8888-4777-8666-555555555555'

vi.mock('../src/outbox.ts', () => ({ enqueueOutbox: vi.fn(async () => 'outbox-row') }))
vi.mock('../src/store/index.ts', async (importOriginal) => {
  const id = '3f0c8a52-7d1e-4b8a-9c55-0a1b2c3d4e5f'
  const event = { id, source: 'manual', committeeIds: [], externalId: null, startAt: new Date(0), endAt: new Date(0) }
  return {
    ...(await importOriginal<typeof import('../src/store/index.ts')>()),
    getEvent: vi.fn(async () => event),
    createEvent: vi.fn(async () => event),
    updateEvent: vi.fn(async () => event),
    deleteEvent: vi.fn(async () => null),
    deleteEventsByExternalId: vi.fn(async () => [{ id, committeeIds: [] }]),
    lockEventCommittees: vi.fn(async () => []),
  }
})

const sql = { begin: async (work: (tx: Sql) => Promise<unknown>) => work({} as Sql) } as unknown as Sql
let server: Server
let base: string
let logged: unknown[][]

beforeAll(async () => {
  server = createServer({ secret: 'secret', routes: buildApiRoutes(async () => sql) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise((resolve) => server.close(resolve)))
beforeEach(() => {
  vi.mocked(enqueueOutbox).mockClear()
  logged = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args))
  }
})
afterEach(() => vi.restoreAllMocks())

const WRITES = [
  ['POST', '/api/v1/events', { title: 'Meeting', startAt: '2027-01-01T10:00:00Z', endAt: '2027-01-01T11:00:00Z', createdBy: 'x' }],
  ['PATCH', `/api/v1/events/${EVENT}`, { title: 'Meeting' }],
  ['DELETE', `/api/v1/events/${EVENT}`, undefined],
  ['DELETE', '/api/v1/events/by-external/helios/election-1', undefined],
] as const

async function send([method, path, body]: readonly [string, string, object | undefined], extra: Record<string, string> = {}): Promise<number> {
  const res = await fetch(base + path, {
    method,
    body: body && JSON.stringify(body),
    headers: {
      'x-internal-auth': 'secret',
      'x-tenant-id': '01920000-0000-7000-8000-0000000000a1',
      'x-tenant-slug': 'actor-a',
      ...extra,
    },
  })
  await res.arrayBuffer()
  return res.status
}

const payloads = () => vi.mocked(enqueueOutbox).mock.calls.map((call) => call[2] as Record<string, unknown>)

describe.each(WRITES)('%s %s', (...write) => {
  it('records the named person in the outbox payload', async () => {
    expect(await send(write, { 'x-actor-sub': ANNA })).toBeLessThan(300)
    expect(payloads().map((p) => p['actor'])).toEqual([ANNA])
    expect(JSON.stringify(logged)).not.toContain(ANNA)
  })

  it.each([
    ['no header', {}],
    ['a value that is no id', { 'x-actor-sub': 'anna@example.org' }],
  ])('makes the change with %s, and names nobody', async (_what, extra: Record<string, string>) => {
    expect(await send(write, extra)).toBeLessThan(300)
    expect(payloads()).toHaveLength(1)
    expect(payloads()[0]).not.toHaveProperty('actor')
    expect(JSON.stringify(logged)).not.toContain('example.org')
  })
})

it('keeps the persons of two requests at once apart', async () => {
  await Promise.all([send(WRITES[1], { 'x-actor-sub': ANNA }), send(WRITES[2], { 'x-actor-sub': BEN })])
  const byKind = vi.mocked(enqueueOutbox).mock.calls.map((call) => [call[1], (call[2] as { actor?: string }).actor])
  expect(Object.fromEntries(byKind)).toEqual({ 'event.updated': ANNA, 'event.deleted': BEN })
})

it('writes nothing for a caller without the secret, whoever it names', async () => {
  expect(await send(WRITES[2], { 'x-actor-sub': ANNA, 'x-internal-auth': 'wrong' })).toBe(403)
  expect(enqueueOutbox).not.toHaveBeenCalled()
})
