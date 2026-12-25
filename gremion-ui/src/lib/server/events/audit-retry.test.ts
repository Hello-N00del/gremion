// The retry queue of the audit consumers. The real error classifier is used on purpose: these tests are
// what says which errors make an event wait and which ones drop it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createAuditRetry } from './audit-retry'

interface Ev {
  eventId: string
}

const ev = (eventId: string): Ev => ({ eventId })

function dbError(code: string, message = 'database error'): Error {
  return Object.assign(new Error(message), { code })
}

/**
 * A `work` double. `fail` decides for every try whether it throws; a try that does not throw writes the
 * event. `tries` and `written` hold "<customer>:<event>" in the order it happened.
 */
function makeWork(fail: (tenantId: string, event: Ev, tryNo: number) => unknown = () => undefined) {
  const tries: string[] = []
  const written: string[] = []
  const work = async (tenantId: string, event: Ev): Promise<void> => {
    const key = `${tenantId}:${event.eventId}`
    tries.push(key)
    const err = fail(tenantId, event, tries.filter((k) => k === key).length)
    if (err !== undefined) throw err
    written.push(key)
  }
  return { work, tries, written }
}

/** Whether a promise has resolved, readable without awaiting it. */
function watch(promise: Promise<void>) {
  const state = { done: false }
  void promise.then(() => {
    state.done = true
  })
  return state
}

let warn: ReturnType<typeof vi.spyOn>
let error: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.useFakeTimers()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('createAuditRetry', () => {
  it('writes at once and leaves no timer behind', async () => {
    const { work, written } = makeWork()
    const deliver = createAuditRetry('test', work)

    await deliver('a', ev('1'))

    expect(written).toEqual(['a:1'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retries a slow database after 1, 5, 15, 60 and 60 s and writes the event once', async () => {
    const { work, tries, written } = makeWork((_t, _e, tryNo) =>
      tryNo <= 5 ? dbError('CONNECT_TIMEOUT') : undefined,
    )
    const deliver = createAuditRetry('test', work)

    await deliver('a', ev('1'))
    expect(tries).toHaveLength(1)

    for (const [index, wait] of [1_000, 5_000, 15_000, 60_000, 60_000].entries()) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(tries).toHaveLength(index + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(tries).toHaveLength(index + 2)
    }
    expect(written).toEqual(['a:1'])

    await vi.advanceTimersByTimeAsync(600_000)
    expect(tries).toHaveLength(6)
  })

  it('holds later events of the same customer back and writes them in their order', async () => {
    const { work, tries, written } = makeWork((_t, e, tryNo) =>
      e.eventId === '1' && tryNo <= 2 ? dbError('CONNECT_TIMEOUT') : undefined,
    )
    const deliver = createAuditRetry('test', work)

    await deliver('a', ev('1'))
    await deliver('a', ev('2'))
    await deliver('a', ev('3'))
    expect(tries).toEqual(['a:1'])

    await vi.advanceTimersByTimeAsync(6_000)
    expect(written).toEqual(['a:1', 'a:2', 'a:3'])

    // The queue is gone again: the next event is tried directly.
    await deliver('a', ev('4'))
    expect(written).toEqual(['a:1', 'a:2', 'a:3', 'a:4'])
  })

  it("writes another customer's event while the first customer is waiting", async () => {
    const { work, written } = makeWork((t, _e, tryNo) =>
      t === 'a' && tryNo <= 1 ? dbError('CONNECT_TIMEOUT') : undefined,
    )
    const deliver = createAuditRetry('test', work)

    await deliver('a', ev('1'))
    await deliver('b', ev('2'))
    expect(written).toEqual(['b:2'])

    await vi.advanceTimersByTimeAsync(1_000)
    expect(written).toEqual(['b:2', 'a:1'])
  })

  it('releases the caller after 5 s while the running try goes on, without a second one', async () => {
    const tries: string[] = []
    let settle!: () => void
    const hanging = new Promise<void>((resolve) => {
      settle = resolve
    })
    const deliver = createAuditRetry('test', async (tenantId: string, event: Ev) => {
      tries.push(`${tenantId}:${event.eventId}`)
      if (event.eventId === '1') await hanging
    })

    const first = watch(deliver('a', ev('1')))
    await vi.advanceTimersByTimeAsync(4_999)
    expect(first.done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(first.done).toBe(true)

    await deliver('a', ev('2'))
    await deliver('b', ev('3'))
    await vi.advanceTimersByTimeAsync(600_000)
    expect(tries).toEqual(['a:1', 'b:3'])

    settle()
    await vi.advanceTimersByTimeAsync(0)
    expect(tries).toEqual(['a:1', 'b:3', 'a:2'])
  })

  it('warns after 5 s and then every minute while one try is still running, and stops with it', async () => {
    let settle!: () => void
    const hanging = new Promise<void>((resolve) => {
      settle = resolve
    })
    const deliver = createAuditRetry('test', async (_tenantId: string, event: Ev) => {
      if (event.eventId === '1') await hanging
    })

    void deliver('a', ev('1'))
    await vi.advanceTimersByTimeAsync(4_999)
    expect(warn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]![0])).toBe(
      '[test] a write for tenant "a" is still running after 5 s, 1 event(s) queued',
    )

    await deliver('a', ev('2'))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(warn).toHaveBeenCalledTimes(3)
    expect(String(warn.mock.calls[2]![0])).toContain('still running after 125 s, 2 event(s) queued')

    settle()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(warn).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('goes on when the warning about a running try cannot be logged', async () => {
    warn.mockImplementation(() => {
      throw new Error('log sink gone')
    })
    let settle!: () => void
    const hanging = new Promise<void>((resolve) => {
      settle = resolve
    })
    const written: string[] = []
    const deliver = createAuditRetry('test', async (_tenantId: string, event: Ev) => {
      if (event.eventId === '1') await hanging
      written.push(event.eventId)
    })

    void deliver('a', ev('1'))
    await deliver('a', ev('2'))
    await vi.advanceTimersByTimeAsync(65_000)
    expect(warn).toHaveBeenCalledTimes(2)
    settle()
    await vi.advanceTimersByTimeAsync(0)
    expect(written).toEqual(['1', '2'])
  })

  it('retries a try that fails after the caller was released', async () => {
    let fail!: (err: unknown) => void
    const hanging = new Promise<void>((_resolve, reject) => {
      fail = reject
    })
    let tries = 0
    const written: string[] = []
    const deliver = createAuditRetry('test', async (_tenantId: string, event: Ev) => {
      tries += 1
      if (tries === 1) await hanging
      written.push(event.eventId)
    })

    const first = watch(deliver('a', ev('1')))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(first.done).toBe(true)

    fail(dbError('CONNECTION_CLOSED'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(tries).toBe(2)
    expect(written).toEqual(['1'])
  })

  it.each([
    'CONNECT_TIMEOUT',
    'CONNECTION_CLOSED',
    'CONNECTION_DESTROYED',
    'CONNECTION_ENDED',
    'ECONNREFUSED',
    'ECONNRESET',
    'ENOTFOUND',
    'EPIPE',
    'EHOSTUNREACH',
    'ENETUNREACH',
    '57P01',
    '57P03',
    '08006',
    '08P01',
    '55P03',
    '57014',
    '53300',
    '53100',
  ])('keeps the event and tries again on %s', async (code) => {
    const { work, written } = makeWork((_t, _e, tryNo) => (tryNo === 1 ? dbError(code) : undefined))
    const deliver = createAuditRetry('test', work)

    await deliver('a', ev('1'))
    await vi.advanceTimersByTimeAsync(1_000)

    expect(written).toEqual(['a:1'])
    expect(error).not.toHaveBeenCalled()
  })

  it('loses nothing while the database stays away for ten minutes', async () => {
    let away = true
    const { work, written } = makeWork(() => (away ? dbError('ECONNREFUSED') : undefined))
    const deliver = createAuditRetry('test', work)

    for (const id of ['1', '2', '3']) await deliver('a', ev(id))
    await vi.advanceTimersByTimeAsync(600_000)
    expect(written).toEqual([])

    away = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(written).toEqual(['a:1', 'a:2', 'a:3'])
  })

  it('logs and drops an event with a data error and writes the next one', async () => {
    const { work, tries, written } = makeWork((_t, e, tryNo) => {
      if (e.eventId !== '2') return undefined
      return tryNo === 1 ? dbError('23514') : undefined
    })
    const deliver = createAuditRetry('test', work)

    await deliver('a', ev('2'))
    await deliver('a', ev('3'))
    await vi.advanceTimersByTimeAsync(600_000)

    expect(tries).toEqual(['a:2', 'a:3'])
    expect(written).toEqual(['a:3'])
    expect(error).toHaveBeenCalledTimes(1)
    expect(String(error.mock.calls[0]![0])).toContain('[test] event 2 failed and is dropped')
  })

  it('drops a queued event with a data error and goes on with the one behind it', async () => {
    const { work, written } = makeWork((_t, e, tryNo) => {
      if (e.eventId === '1') return tryNo === 1 ? dbError('CONNECT_TIMEOUT') : undefined
      return e.eventId === '2' ? dbError('22P02') : undefined
    })
    const deliver = createAuditRetry('test', work)

    for (const id of ['1', '2', '3']) await deliver('a', ev(id))
    await vi.advanceTimersByTimeAsync(1_000)

    expect(written).toEqual(['a:1', 'a:3'])
    expect(error).toHaveBeenCalledTimes(1)
  })

  it('names customer, code and count in the warning, never the error message', async () => {
    const { work } = makeWork((_t, _e, tryNo) =>
      tryNo === 1 ? dbError('ECONNREFUSED', 'message-that-must-not-be-logged') : undefined,
    )
    const deliver = createAuditRetry('test', work)

    await deliver('a', ev('1'))
    await vi.advanceTimersByTimeAsync(1_000)

    expect(warn).toHaveBeenCalledTimes(1)
    const line = warn.mock.calls[0]!.join(' ')
    expect(line).toContain('[test]')
    expect(line).toContain('"a"')
    expect(line).toContain('ECONNREFUSED')
    expect(line).toContain('1 event(s) queued')
    expect(line).not.toContain('message-that-must-not-be-logged')
  })

  it('releases the caller and leaves no queue behind when the retry loop itself fails', async () => {
    warn.mockImplementation(() => {
      throw new Error('log sink gone')
    })
    const { work, written } = makeWork((_t, e) => (e.eventId === '1' ? dbError('CONNECT_TIMEOUT') : undefined))
    const deliver = createAuditRetry('test', work)

    const first = watch(deliver('a', ev('1')))
    await vi.advanceTimersByTimeAsync(0)
    expect(first.done).toBe(true)

    await deliver('a', ev('2'))
    expect(written).toEqual(['a:2'])
    expect(error).toHaveBeenCalledTimes(1)
    expect(String(error.mock.calls[0]![0])).toContain('retry loop')
  })
})
