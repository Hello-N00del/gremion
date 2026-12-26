/**
 * Who a publish is recorded for: the header x-actor-sub goes into the outbox payload of a channel publish, as
 * `actor`, the name the app's audit intake reads. It grants nothing and never stops a publish.
 *
 * PG-free: the real server, route and publishChannel, with the store and the outbox insert replaced.
 */
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { createServer } from '../src/http/server.ts'
import { buildApiRoutes, type PublishDeps } from '../src/http/routes.ts'
import { enqueueOutbox } from '../src/outbox.ts'
import type { Sql } from '../src/tenant-store.ts'

const POST = '3f0c8a52-7d1e-4b8a-9c55-0a1b2c3d4e5f'
const ANNA = '11111111-2222-4333-8444-555555555555'
const BEN = '99999999-8888-4777-8666-555555555555'

vi.mock('../src/outbox.ts', () => ({ enqueueOutbox: vi.fn(async () => 'outbox-row') }))
vi.mock('../src/store/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/store/index.ts')>()),
  getPost: vi.fn(async () => ({ id: '3f0c8a52-7d1e-4b8a-9c55-0a1b2c3d4e5f', title: 'T', body_html: '' })),
  getChannelRow: vi.fn(async () => ({ enabled: true })),
  getPublication: vi.fn(async () => null),
  createPublication: vi.fn(async () => {}),
  createPublishOp: vi.fn(async () => {}),
  setChannelStatus: vi.fn(async () => {}),
}))

const sql = { begin: async (work: (tx: Sql) => Promise<unknown>) => work({} as Sql) } as unknown as Sql
const publishDeps = {
  dispatchDeps: () => ({
    kernel: { portalPublish: async () => ({ news_posts_id: '7' }) },
    channels: new Map([['email', {}]]),
  }),
} as unknown as PublishDeps
let server: Server
let base: string
let logged: unknown[][]

beforeAll(async () => {
  server = createServer({ secret: 'secret', routes: buildApiRoutes(async () => sql, publishDeps) })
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

async function publish(channel: string, extra: Record<string, string> = {}): Promise<number> {
  const res = await fetch(`${base}/api/v1/posts/${POST}/publish/${channel}`, {
    method: 'POST',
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

describe.each(['portal', 'instagram'])('publishing to %s', (channel) => {
  it('records the named person in the outbox payload', async () => {
    expect(await publish(channel, { 'x-actor-sub': ANNA })).toBe(200)
    expect(payloads()).toEqual([expect.objectContaining({ postId: POST, actor: ANNA })])
    expect(JSON.stringify(logged)).not.toContain(ANNA)
  })

  it.each([
    ['no header', {}],
    ['a value that is no id', { 'x-actor-sub': 'anna@example.org' }],
  ])('publishes with %s, and names nobody', async (_what, extra: Record<string, string>) => {
    expect(await publish(channel, extra)).toBe(200)
    expect(payloads()).toHaveLength(1)
    expect(payloads()[0]).not.toHaveProperty('actor')
    expect(JSON.stringify(logged)).not.toContain('example.org')
  })
})

it('keeps the persons of two publishes at once apart', async () => {
  await Promise.all([publish('portal', { 'x-actor-sub': ANNA }), publish('instagram', { 'x-actor-sub': BEN })])
  const byKind = vi.mocked(enqueueOutbox).mock.calls.map((call) => [call[1], (call[2] as { actor?: string }).actor])
  expect(Object.fromEntries(byKind)).toEqual({ 'channel.portal.sent': ANNA, 'channel.instagram.enqueued': BEN })
})
