// test/org-unit-mirror-retry.test.ts — the org-unit mirror consumer on a slow database (issue 190).
//
// One consumer serves every customer and takes one message at a time, so the handler never waits
// for a retry: an event that meets a slow database goes into a queue for its customer, which is
// retried in the background and keeps that customer's events in order. No database: the tenant
// check and the store are doubles, the clock is fake. Events are published one after the other,
// each awaited, which is how the real consumer delivers them.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { InMemoryBroker, orgUnitSubject, type EventEnvelope } from '@gremion/ports/broker'
import {
  startOrgUnitConsumer,
  wireOrgUnitConsumer,
  type LeafBroker,
  type OrgUnitConsumerBootDeps,
  type OrgUnitMirrorStore,
} from '../src/org-unit-consumer.ts'
import {
  InvalidTenantIdError,
  InvalidTenantSlugError,
  ShuttingDownError,
  TenantIdentityMismatchError,
  TenantProbeTimeoutError,
} from '../src/tenant-store.ts'

const A = 'tenant-a'
const B = 'tenant-b'
const SECOND = 1000
const TEN_MINUTES = 10 * 60 * SECOND

/** The check of a customer's database that did not answer in time. */
const probeTimeout = (): Error => new TenantProbeTimeoutError('the database check')

/** An error as the driver or the server reports it: a message and a code. */
const coded = (code: string, message = `database error ${code}`): Error =>
  Object.assign(new Error(message), { code })

let lines: string[]

beforeEach(() => {
  vi.useFakeTimers()
  lines = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => capture(...args))
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllTimers()
  vi.useRealTimers()
})

function capture(...args: unknown[]): void {
  lines.push(args.map(String).join(' '))
}

/** Tenant check and mirror store double with scripted faults; records every attempt. */
function world() {
  /** Customers whose database check fails, until the entry is deleted. */
  const checkFaults = new Map<string, Error>()
  /** Events whose write fails, until the entry is deleted. */
  const applyFaults = new Map<string, Error>()
  /** Events whose write does not return before the promise resolves. */
  const gates = new Map<string, Promise<void>>()
  /** Customers that are not in the catalog. */
  const unknown = new Set<string>()
  const checks: Array<{ tenantId: string; at: number }> = []
  const attempts: Array<{ eventId: string; at: number }> = []
  const applied: string[] = []

  const store: OrgUnitMirrorStore = {
    async apply(op) {
      attempts.push({ eventId: op.eventId, at: Date.now() })
      await gates.get(op.eventId)
      const fault = applyFaults.get(op.eventId)
      if (fault) throw fault
      applied.push(op.eventId)
      return 'applied'
    },
  }

  async function resolveStore(tenantId: string): Promise<OrgUnitMirrorStore | undefined> {
    checks.push({ tenantId, at: Date.now() })
    const fault = checkFaults.get(tenantId)
    if (fault) throw fault
    return unknown.has(tenantId) ? undefined : store
  }

  const checksOf = (tenantId: string): number[] => checks.filter((c) => c.tenantId === tenantId).map((c) => c.at)
  const attemptsOf = (eventId: string): number[] => attempts.filter((a) => a.eventId === eventId).map((a) => a.at)

  return { checkFaults, applyFaults, gates, unknown, checksOf, attemptsOf, applied, resolveStore }
}

/** A consumer wired straight onto the in-memory broker. */
function wired(isStopped?: () => boolean) {
  const w = world()
  const broker = new InMemoryBroker()
  wireOrgUnitConsumer({ broker, resolveStore: w.resolveStore, log: capture, isStopped })
  return { ...w, broker }
}

/** A booted consumer. `die` rejects the subscription's `closed`, as a lost consumer does. */
async function booted(isStopped: OrgUnitConsumerBootDeps['isStopped'] = () => false) {
  const w = world()
  const broker = new InMemoryBroker()
  let die!: (err: unknown) => void
  const dead = new Promise<void>((_resolve, reject) => {
    die = reject
  })
  const leaf: LeafBroker = {
    publish: (subject, event) => broker.publish(subject, event),
    subscribe: (pattern, handler) => {
      const sub = broker.subscribe(pattern, handler)
      return { ready: sub.ready, closed: Promise.race([dead, sub.closed]), unsubscribe: () => sub.unsubscribe() }
    },
    ensureStream: async () => {},
    close: async () => {},
  }
  const fatals: unknown[] = []
  const handle = await startOrgUnitConsumer({
    connect: async () => leaf,
    resolveStore: w.resolveStore,
    isStopped,
    onFatal: (err) => fatals.push(err),
    log: capture,
    error: capture,
  })
  return { ...w, broker, handle, die, fatals }
}

/** Let time pass, then let everything that became runnable finish. */
async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await vi.advanceTimersByTimeAsync(0)
}

/** Publish one event and require the handler to return with no time passing. */
async function deliver(broker: InMemoryBroker, tenantId: string, eventId: string): Promise<void> {
  const event: EventEnvelope = {
    eventId,
    eventType: 'upserted',
    tenantId,
    occurredAt: '2026-01-01T00:00:00.000Z',
    correlationId: null,
    payload: { id: `unit-${eventId}`, name: eventId, kind: 'council' },
  }
  const done = broker.publish(orgUnitSubject(tenantId, 'upserted'), event)
  let settled = false
  const settle = (): void => {
    settled = true
  }
  void done.then(settle, settle)
  await pass(0)
  expect(settled, `the handler of ${eventId} returns without waiting for a retry`).toBe(true)
  await done
}

/** The waits between successive attempts. An attempt at the same instant is not a wait. */
const waits = (times: number[]): number[] => times.slice(1).map((at, i) => at - times[i]!).filter((ms) => ms > 0)

describe('org-unit mirror retry: a slow database is tried again', () => {
  it('a check that times out and then works applies the event once', async () => {
    const c = wired()
    c.checkFaults.set(A, probeTimeout())
    await deliver(c.broker, A, 'a-1')
    expect(c.applied).toEqual([])

    c.checkFaults.delete(A)
    await pass(SECOND)
    expect(c.applied).toEqual(['a-1'])

    await pass(TEN_MINUTES)
    expect(c.applied).toEqual(['a-1'])
    expect(c.attemptsOf('a-1')).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    ['the check deadline', probeTimeout()],
    ['CONNECT_TIMEOUT', coded('CONNECT_TIMEOUT')],
    ['55P03', coded('55P03')],
  ])('a write that fails on a slow database (%s) is tried again', async (_label, fault) => {
    const c = wired()
    c.applyFaults.set('a-1', fault)
    await deliver(c.broker, A, 'a-1')

    c.applyFaults.delete('a-1')
    await pass(SECOND)
    expect(c.applied).toEqual(['a-1'])
  })

  it.each([
    ['CONNECT_TIMEOUT', coded('CONNECT_TIMEOUT')],
    ['55P03', coded('55P03')],
  ])('a check that fails on a slow database (%s) is tried again', async (_label, fault) => {
    const c = wired()
    c.checkFaults.set(A, fault)
    await deliver(c.broker, A, 'a-1')

    c.checkFaults.delete(A)
    await pass(SECOND)
    expect(c.applied).toEqual(['a-1'])
  })

  it('waits 1 s, 5 s, 15 s, then 60 s without a last attempt, and starts over for each event', async () => {
    const c = wired()
    c.applyFaults.set('a-1', probeTimeout())
    c.applyFaults.set('a-2', probeTimeout())
    await deliver(c.broker, A, 'a-1')
    await deliver(c.broker, A, 'a-2')

    await pass(141 * SECOND)
    expect(waits(c.attemptsOf('a-1'))).toEqual([1, 5, 15, 60, 60].map((s) => s * SECOND))
    expect(c.attemptsOf('a-2')).toEqual([])

    c.applyFaults.delete('a-1')
    await pass(60 * SECOND)
    expect(c.applied).toEqual(['a-1'])

    await pass(81 * SECOND)
    expect(waits(c.attemptsOf('a-2'))).toEqual([1, 5, 15, 60].map((s) => s * SECOND))

    const before = c.attemptsOf('a-2').length
    await pass(60 * 60 * SECOND)
    expect(c.attemptsOf('a-2')).toHaveLength(before + 60)
    c.applyFaults.delete('a-2')
    await pass(60 * SECOND)
    expect(c.applied).toEqual(['a-1', 'a-2'])
  })

  it('each retry writes one warning with the customer, the attempt and the queue length', async () => {
    const c = wired()
    c.checkFaults.set(A, coded('CONNECT_TIMEOUT', 'no answer from postgres://db.invalid:5432/finance'))
    for (let i = 1; i <= 7; i++) await deliver(c.broker, A, `event-${'x'.repeat(i)}`)
    await pass(20 * 60 * SECOND)

    const nextWarning = async (): Promise<number[]> => {
      lines = []
      const before = c.checksOf(A).length
      await pass(60 * SECOND)
      expect(c.checksOf(A)).toHaveLength(before + 1)
      const warnings = lines.filter((line) => line.includes(A))
      expect(warnings).toHaveLength(1)
      expect(lines.join('\n')).not.toContain('postgres://')
      return (warnings[0]!.match(/\d+/g) ?? []).map(Number)
    }

    const first = await nextWarning()
    const second = await nextWarning()
    expect(first).toContain(7)
    expect(second).toContain(7)
    expect(
      second.some((n, i) => n === first[i]! + 1),
      `the attempt number goes up by one: ${first.join(',')} then ${second.join(',')}`,
    ).toBe(true)
  })

  it('the warning names the code of the latest failure, from the check and then from the write', async () => {
    const c = wired()
    c.checkFaults.set(A, probeTimeout())
    await deliver(c.broker, A, 'a-1')
    c.checkFaults.delete(A)
    c.applyFaults.set('a-1', coded('55P03'))
    const warnings = (): string[] => lines.filter((line) => line.includes(A))

    await pass(SECOND)
    expect(warnings()).toEqual([expect.stringContaining('TENANT_PROBE_TIMEOUT')])
    lines = []
    await pass(5 * SECOND)
    expect(warnings()).toEqual([expect.stringContaining('55P03')])
  })

  it('a write that fails on the first try is named by its code, never by its message', async () => {
    const c = wired()
    c.applyFaults.set('a-1', coded('CONNECT_TIMEOUT', 'no answer from postgres://db.invalid:5432/finance'))
    await deliver(c.broker, A, 'a-1')

    await pass(SECOND)
    expect(lines.filter((line) => line.includes(A))).toEqual([expect.stringContaining('CONNECT_TIMEOUT')])
    expect(lines.join('\n')).not.toContain('postgres://')
  })
})

describe('org-unit mirror retry: only the affected customer is held back', () => {
  it("customer B's events are applied while customer A's check still times out", async () => {
    const c = wired()
    c.checkFaults.set(A, probeTimeout())
    await deliver(c.broker, A, 'a-1')
    await deliver(c.broker, B, 'b-1')
    expect(c.applied).toEqual(['b-1'])

    await pass(TEN_MINUTES)
    await deliver(c.broker, B, 'b-2')
    expect(c.applied).toEqual(['b-1', 'b-2'])
    expect(c.checksOf(A).length).toBeGreaterThan(5)
  })

  it("A's two events are applied in order after recovery", async () => {
    const c = wired()
    c.checkFaults.set(A, probeTimeout())
    await deliver(c.broker, A, 'a-1')
    c.checkFaults.delete(A)

    // A has a queue: the next event is appended, not tried, even though the database is back.
    const before = c.checksOf(A).length
    await deliver(c.broker, A, 'a-2')
    expect(c.checksOf(A)).toHaveLength(before)
    expect(c.applied).toEqual([])

    await pass(SECOND)
    expect(c.applied).toEqual(['a-1', 'a-2'])
  })

  it('no event overtakes an older one that keeps failing', async () => {
    const c = wired()
    c.applyFaults.set('a-1', probeTimeout())
    await deliver(c.broker, A, 'a-1')
    await deliver(c.broker, A, 'a-2')
    await pass(TEN_MINUTES)
    expect(c.attemptsOf('a-2')).toEqual([])

    c.applyFaults.delete('a-1')
    await pass(60 * SECOND)
    expect(c.applied).toEqual(['a-1', 'a-2'])
  })

  it('an event published while the queue is draining comes last and is not left behind', async () => {
    const c = wired()
    c.checkFaults.set(A, probeTimeout())
    await deliver(c.broker, A, 'a-1')
    await deliver(c.broker, A, 'a-2')

    let release!: () => void
    c.gates.set('a-2', new Promise<void>((resolve) => (release = resolve)))
    c.checkFaults.delete(A)
    await pass(SECOND)
    expect(c.applied).toEqual(['a-1'])
    expect(c.attemptsOf('a-2')).toHaveLength(1)

    // The last queued event is still being written.
    await deliver(c.broker, A, 'a-3')
    expect(c.attemptsOf('a-3')).toEqual([])

    release()
    await pass(0)
    expect(c.applied).toEqual(['a-1', 'a-2', 'a-3'])

    // The queue is gone: the next event is applied inline again.
    await deliver(c.broker, A, 'a-4')
    expect(c.applied).toEqual(['a-1', 'a-2', 'a-3', 'a-4'])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('org-unit mirror retry: other errors are not retried', () => {
  const tenant = { id: A, slug: 'a' }

  it.each([
    ['identity mismatch', new TenantIdentityMismatchError(tenant, { id: B, slug: 'b' })],
    ['invalid id', new InvalidTenantIdError()],
    ['invalid slug', new InvalidTenantSlugError('invalid slug')],
    ['shutting down', new ShuttingDownError('the check')],
    ['another database code', coded('23505')],
    ['any other error', new Error('unexpected')],
  ])('%s is thrown at once', async (_label, fault) => {
    const c = wired()
    c.checkFaults.set(A, fault)
    await expect(deliver(c.broker, A, 'a-1')).rejects.toBe(fault)

    c.checkFaults.delete(A)
    await deliver(c.broker, A, 'a-2')
    expect(c.applied).toEqual(['a-2'])

    await pass(TEN_MINUTES)
    expect(c.checksOf(A)).toHaveLength(2)
  })

  it('a failing write that is not a slow database is thrown at once', async () => {
    const c = wired()
    const fault = new Error('constraint violated')
    c.applyFaults.set('a-1', fault)
    await expect(deliver(c.broker, A, 'a-1')).rejects.toBe(fault)

    await pass(TEN_MINUTES)
    expect(c.attemptsOf('a-1')).toHaveLength(1)
  })

  it('inside the queue it is logged with the event id, dropped, and the events behind it go on', async () => {
    const c = wired()
    c.applyFaults.set('a-1', probeTimeout())
    c.applyFaults.set('event-bad', new Error('constraint violated'))
    await deliver(c.broker, A, 'a-1')
    await deliver(c.broker, A, 'event-bad')
    await deliver(c.broker, A, 'a-3')

    lines = []
    c.applyFaults.delete('a-1')
    await pass(SECOND)
    expect(c.applied).toEqual(['a-1', 'a-3'])
    expect(lines.filter((line) => line.includes('event-bad'))).not.toEqual([])

    await pass(TEN_MINUTES)
    expect(c.attemptsOf('event-bad')).toHaveLength(1)
  })

  it('a queued event of a customer that left the catalog is dropped', async () => {
    const c = wired()
    c.checkFaults.set(A, probeTimeout())
    await deliver(c.broker, A, 'a-1')

    c.checkFaults.delete(A)
    c.unknown.add(A)
    await pass(SECOND)
    expect(c.applied).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('org-unit mirror retry: stopping ends the retry', () => {
  /**
   * Two queued events, then the stop, then a healthy database. Returns what
   * reached the database after that and which timers are still pending.
   */
  async function leftAfter(
    c: ReturnType<typeof world> & { broker: InMemoryBroker },
    stop: () => void | Promise<void>,
  ): Promise<{ applied: string[]; timers: number }> {
    c.checkFaults.set(A, probeTimeout())
    await deliver(c.broker, A, 'a-1')
    await deliver(c.broker, A, 'a-2')

    await stop()
    await pass(0)
    c.checkFaults.delete(A)
    await pass(TEN_MINUTES)
    return { applied: c.applied, timers: vi.getTimerCount() }
  }

  const NOTHING = { applied: [], timers: 0 }

  it('isStopped on the wired consumer', async () => {
    let stopped = false
    const left = await leftAfter(wired(() => stopped), () => {
      stopped = true
    })
    expect(left).toEqual(NOTHING)
  })

  it('isStopped on the booted consumer', async () => {
    let stopped = false
    const left = await leftAfter(await booted(() => stopped), () => {
      stopped = true
    })
    expect(left).toEqual(NOTHING)
  })

  it('close()', async () => {
    const c = await booted()
    expect(await leftAfter(c, () => c.handle.close())).toEqual(NOTHING)
  })

  it('a subscription that died, so the loops do not run beside the next consumer', async () => {
    const c = await booted()
    expect(await leftAfter(c, () => c.die(new Error('consumer deleted')))).toEqual(NOTHING)
    expect(c.fatals).toHaveLength(1)
  })
})
