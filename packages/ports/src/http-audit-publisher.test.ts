import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deliverAuditRows,
  httpAuditPublisher,
  startRelayLoop,
  type AuditAnswer,
  type AuditOutbox,
  type AuditRow,
} from './http-audit-publisher.js'

const CUSTOMER = '01920000-0000-7000-8000-0000000000a1'
const MARKER = 'marker@example.org'
const row = (id: string): AuditRow => ({
  id,
  event_type: 'send.succeeded',
  created_at: new Date('2027-01-02T03:04:05.000Z'),
  payload: { newsletterId: 3, note: MARKER },
})

let logged: string[]
beforeEach(() => {
  logged = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')))
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('httpAuditPublisher', () => {
  const publisher = (fetchImpl: typeof fetch) =>
    httpAuditPublisher({ leaf: 'newsletter', baseUrl: 'http://app.test:3000/', secret: 'secret', fetchImpl })

  it('posts the row, with its own id, to the intake of its service for its customer', async () => {
    const calls: [string, RequestInit][] = []
    const send = publisher((async (url: string, init: RequestInit) => {
      calls.push([url, init])
      return new Response('{"success":true}', { status: 200 })
    }) as typeof fetch)

    await send(CUSTOMER, row('row-1'), 5000)
    await send(CUSTOMER, row('row-1'), 5000)

    const [url, init] = calls[0]!
    expect(url).toBe('http://app.test:3000/api/internal/leaf-audit/newsletter')
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('manual')
    expect(init.headers).toEqual({
      'content-type': 'application/json',
      'x-internal-auth': 'secret',
      'x-tenant-id': CUSTOMER,
    })
    expect(JSON.parse(init.body as string)).toEqual({
      id: 'row-1',
      event_type: 'send.succeeded',
      created_at: '2027-01-02T03:04:05.000Z',
      payload: { newsletterId: 3, note: MARKER },
    })
    expect(calls[1]![1].body).toBe(init.body)
  })

  it.each([
    [200, 'delivered'],
    [204, 'delivered'],
    [413, 'refused'],
    [422, 'refused'],
    [302, 'unavailable'],
    [400, 'unavailable'],
    [401, 'unavailable'],
    [403, 'unavailable'],
    [404, 'unavailable'],
    [429, 'unavailable'],
    [500, 'unavailable'],
    [503, 'unavailable'],
  ] as const)('reads %i as %s', async (status, delivery) => {
    const send = publisher((async () => new Response(null, { status })) as typeof fetch)

    await expect(send(CUSTOMER, row('row-1'), 5000)).resolves.toEqual({ delivery, status: String(status) })
  })

  it('reads a failed connection as unavailable, and keeps its message out of the log', async () => {
    const send = publisher((async () => {
      throw new TypeError(`fetch failed for ${MARKER}`)
    }) as typeof fetch)

    await expect(send(CUSTOMER, row('row-1'), 5000)).resolves.toEqual({ delivery: 'unavailable', status: 'network' })
    expect(logged.join('\n')).not.toContain(MARKER)
  })

  it('ends a call that gets no answer within its time limit', async () => {
    const send = publisher(
      ((_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
        })) as typeof fetch,
    )

    await expect(send(CUSTOMER, row('row-1'), 30)).resolves.toEqual({ delivery: 'unavailable', status: 'timeout' })
  })

  it('logs a row that was not taken by id, type, customer and status, never by its payload', async () => {
    const send = publisher((async () => new Response(MARKER, { status: 422 })) as typeof fetch)

    await send(CUSTOMER, row('row-1'), 5000)

    expect(logged).toEqual([
      `[audit-relay] newsletter: row row-1 (send.succeeded) of customer ${CUSTOMER} was not taken: 422`,
    ])
  })

  it('logs nothing for a row that was taken', async () => {
    const send = publisher((async () => new Response(null, { status: 200 })) as typeof fetch)

    await send(CUSTOMER, row('row-1'), 5000)

    expect(logged).toEqual([])
  })
})

/** An outbox that records what happens to its rows. */
function outboxOf(...ids: string[]) {
  const done: string[] = []
  const outbox: AuditOutbox<AuditRow> = {
    due: async () => ids.map(row),
    delivered: async (id) => void done.push(`delivered ${id}`),
    refused: async (id, status) => void done.push(`refused ${id} ${status}`),
    sweep: async () => void done.push('sweep'),
  }
  return { outbox, done }
}

const answers = (...list: AuditAnswer[]) => {
  const sent: [string, number][] = []
  return {
    sent,
    send: async (r: AuditRow, timeoutMs: number) => {
      sent.push([r.id, timeoutMs])
      return list.shift() ?? { delivery: 'delivered' as const, status: '200' }
    },
  }
}

describe('deliverAuditRows', () => {
  it('sends one row after the other, with 5 seconds each, and marks what was taken', async () => {
    const { outbox, done } = outboxOf('a', 'b')
    const { send, sent } = answers()

    await expect(deliverAuditRows(outbox, send)).resolves.toEqual({ ok: 2, failed: 0 })

    expect(sent).toEqual([
      ['a', 5000],
      ['b', 5000],
    ])
    expect(done).toEqual(['sweep', 'delivered a', 'delivered b'])
  })

  it('marks a refused row failed by the status alone and goes on with the next one', async () => {
    const { outbox, done } = outboxOf('a', 'b')
    const { send } = answers({ delivery: 'refused', status: '422' })

    await expect(deliverAuditRows(outbox, send)).resolves.toEqual({ ok: 1, failed: 1 })

    expect(done).toEqual(['sweep', 'refused a HTTP 422', 'delivered b'])
  })

  it('stops the pass when the app cannot take a row, and leaves that row and the rest as they are', async () => {
    const { outbox, done } = outboxOf('a', 'b', 'c')
    const { send, sent } = answers({ delivery: 'delivered', status: '200' }, { delivery: 'unavailable', status: '503' })

    await expect(deliverAuditRows(outbox, send)).resolves.toEqual({ ok: 1, failed: 0 })

    expect(sent.map(([id]) => id)).toEqual(['a', 'b'])
    expect(done).toEqual(['sweep', 'delivered a'])
  })

  it('removes old delivered rows even when nothing is due', async () => {
    const { outbox, done } = outboxOf()

    await deliverAuditRows(outbox, answers().send)

    expect(done).toEqual(['sweep'])
  })

  it('starts no call that could not end within the 20 seconds of the pass', async () => {
    const { outbox } = outboxOf('a', 'b', 'c', 'd', 'e', 'f')
    let clock = 0
    const sent: string[] = []

    await deliverAuditRows(
      outbox,
      async (r) => {
        sent.push(r.id)
        clock += 4000
        return { delivery: 'delivered', status: '200' }
      },
      () => clock,
    )

    // Calls start at 0, 4, 8 and 12 s; at 16 s a full call no longer fits.
    expect(sent).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('startRelayLoop', () => {
  it('never runs a tick beside the one before it, and runs again when that one has ended', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5) // the middle draw: a wait is the interval itself
    let started = 0
    let end!: () => void
    const loop = startRelayLoop(() => {
      started += 1
      return new Promise<void>((resolve) => (end = resolve))
    }, 1000)

    await vi.advanceTimersByTimeAsync(5000)
    expect(started).toBe(1)

    end()
    await vi.advanceTimersByTimeAsync(1000)
    expect(started).toBe(2)

    loop.stop()
    end()
    await vi.advanceTimersByTimeAsync(5000)
    expect(started).toBe(2)
  })

  it('draws each wait anew, from 25 to 35 seconds, so that services do not keep in step', async () => {
    vi.useFakeTimers()
    const draws = [0, 1, 0.5]
    vi.spyOn(Math, 'random').mockImplementation(() => draws.shift() ?? 0.5)
    const from = Date.now()
    const started: number[] = []
    const loop = startRelayLoop(async () => void started.push(Date.now() - from))

    await vi.advanceTimersByTimeAsync(90_000)
    loop.stop()

    expect(started).toEqual([25_000, 60_000, 90_000])
  })

  it('goes on after a tick that failed, and logs the class of the error only', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    let started = 0
    const loop = startRelayLoop(async () => {
      started += 1
      throw new RangeError(MARKER)
    }, 1000)

    await vi.advanceTimersByTimeAsync(2000)
    loop.stop()

    expect(started).toBe(2)
    expect(logged).toEqual(['[audit-relay] tick failed: RangeError', '[audit-relay] tick failed: RangeError'])
  })

  it('logs the code of a failed tick next to its class, and a code that is no string not at all', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const codes: unknown[] = ['42501', 7]
    const loop = startRelayLoop(async () => {
      throw Object.assign(new Error(MARKER), { name: 'PostgresError', code: codes.shift() })
    }, 1000)

    await vi.advanceTimersByTimeAsync(2000)
    loop.stop()

    expect(logged).toEqual(['[audit-relay] tick failed: PostgresError 42501', '[audit-relay] tick failed: PostgresError'])
  })
})
