// @vitest-environment node
// A leaf request that times out or is repeated leaves a line in the log: method, path and attempt.
// Before this, a timed-out GET was retried without a trace, so a slow card write could not be
// explained afterwards. The lines carry no secret, no person id and no card content.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'
import { ServiceBoardClient } from './service-client'

const TENANT = { id: 'tenant-uuid-board', slug: 'board-test' } as unknown as TenantContext
const SECRET = 'board-secret-logging'

let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  process.env.BOARD_SERVICE_URL = 'http://board-service.invalid:8080'
  process.env.INTERNAL_BOARD_SECRET = SECRET
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  warn.mockRestore()
})

const text = (arg: unknown): string => (typeof arg === 'string' ? arg : JSON.stringify(arg))
const lines = (): string[] => (warn.mock.calls as unknown[][]).map((c) => c.map(text).join(' '))

/** A fetch that never answers: it fails only when the client's own timeout aborts it. */
function hangingFetch() {
  const fn = vi.fn(
    (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      }),
  )
  return fn as unknown as typeof globalThis.fetch & ReturnType<typeof vi.fn>
}

const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('ServiceBoardClient — timeouts and retries are logged', () => {
  it('a GET that times out twice logs both timeouts and the retry, with method, path and attempt', async () => {
    const fetchImpl = hangingFetch()
    const client = new ServiceBoardClient({ fetchImpl })
    const settled = runWithTenant(TENANT, () => client.deckFor('board-1')).then(
      () => 'resolved',
      (e: unknown) => e,
    )
    await vi.advanceTimersByTimeAsync(5000)
    await vi.advanceTimersByTimeAsync(5000)
    await settled
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const out = lines()
    expect(out.some((l) => /timed out/.test(l) && /method=GET/.test(l) && /path=\/api\/v1\/boards\/board-1\/deck/.test(l) && /attempt=1/.test(l))).toBe(true)
    expect(out.some((l) => /retried/.test(l) && /method=GET/.test(l) && /attempt=1/.test(l))).toBe(true)
    expect(out.some((l) => /timed out/.test(l) && /attempt=2/.test(l))).toBe(true)
  })

  it('a PATCH that times out is logged once and not retried', async () => {
    const fetchImpl = hangingFetch()
    const client = new ServiceBoardClient({ fetchImpl })
    const settled = runWithTenant(TENANT, () => client.updateCard('card-1', { title: 'Geheimer Titel' })).then(
      () => 'resolved',
      (e: unknown) => e,
    )
    await vi.advanceTimersByTimeAsync(5000)
    await settled
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const out = lines()
    expect(out.filter((l) => /timed out/.test(l))).toHaveLength(1)
    expect(out.some((l) => /method=PATCH/.test(l) && /path=\/api\/v1\/cards\/card-1/.test(l) && /attempt=1/.test(l))).toBe(true)
    expect(out.some((l) => /retried/.test(l))).toBe(false)
  })

  it('a GET answered 503 and then 200 logs the retry and its reason', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json(503, { error: 'unavailable' }))
      .mockResolvedValueOnce(json(200, { data: [] })) as unknown as typeof globalThis.fetch
    const client = new ServiceBoardClient({ fetchImpl })
    await runWithTenant(TENANT, () => client.listBoardsForOrgUnits(['ou-1']))
    const out = lines()
    expect(out.some((l) => /retried/.test(l) && /method=GET/.test(l) && /503/.test(l))).toBe(true)
  })

  it('logs nothing for a request that succeeds at once', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json(200, { data: [] })) as unknown as typeof globalThis.fetch
    const client = new ServiceBoardClient({ fetchImpl })
    await runWithTenant(TENANT, () => client.listBoardsForOrgUnits(['ou-1']))
    expect(warn).not.toHaveBeenCalled()
  })

  it('keeps the secret, the query string and the request body out of the line', async () => {
    const fetchImpl = hangingFetch()
    const client = new ServiceBoardClient({ fetchImpl })
    const settled = runWithTenant(TENANT, () => client.listBoardsForOrgUnits(['ou-private'])).then(
      () => 'resolved',
      (e: unknown) => e,
    )
    await vi.advanceTimersByTimeAsync(5000)
    await vi.advanceTimersByTimeAsync(5000)
    await settled
    const joined = lines().join('\n')
    expect(joined).not.toContain(SECRET)
    expect(joined).not.toContain('ou-private')
    expect(joined).not.toContain('x-internal-auth')
  })
})
