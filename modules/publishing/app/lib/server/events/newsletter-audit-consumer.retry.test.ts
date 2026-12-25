// A database that does not answer makes a newsletter event wait and be retried: the customer lookup and
// the audit write are tried again together, and the other customers are not held back. No database
// and no broker here; the error classifier and the tenant context are the real ones.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { makeEnvelope, type BrokerPort, type EventEnvelope } from '@gremion/ports/broker'
import type { TracerPort } from '@gremion/ports/tracer'
import { getTenant } from '$lib/server/tenant/context'
import { wireNewsletterAuditConsumer } from './newsletter-audit-consumer'

const h = vi.hoisted(() => ({ resolveTenantById: vi.fn(), getDb: vi.fn() }))

vi.mock('$lib/server/db', async () => ({
  ...(await vi.importActual<typeof import('$lib/server/db')>('$lib/server/db')),
  getDb: h.getDb,
}))
vi.mock('$lib/server/tenant/registry', async () => ({
  ...(await vi.importActual<typeof import('$lib/server/tenant/registry')>('$lib/server/tenant/registry')),
  resolveTenantById: h.resolveTenantById,
}))

const dbError = (code: string): Error => Object.assign(new Error('database error'), { code })

/**
 * A database per customer. A transaction keeps its rows only when it commits. `failAuditWrite` holds
 * the errors the next audit inserts of a customer meet.
 */
function makeDatabases() {
  const audit: string[] = []
  const consumed = new Set<string>()
  const failAuditWrite = new Map<string, Error[]>()

  h.getDb.mockImplementation(() => {
    const tenantId = getTenant().id
    return {
      async begin(run: (tx: unknown) => Promise<unknown>): Promise<unknown> {
        const marks: string[] = []
        const rows: string[] = []
        const tx = async (strings: TemplateStringsArray, ...values: unknown[]) => {
          if (strings.join('').includes('event_consumption')) {
            const key = `${tenantId}:${String(values[1])}`
            if (consumed.has(key)) return []
            marks.push(key)
            return [{ event_id: values[1] }]
          }
          const err = failAuditWrite.get(tenantId)?.shift()
          if (err) throw err
          rows.push(tenantId)
          return []
        }
        const result = await run(tx)
        for (const key of marks) consumed.add(key)
        audit.push(...rows)
        return result
      },
    }
  })
  return { audit, failAuditWrite }
}

/** Wire the consumer onto a broker double and hand back the handler it subscribed. */
function wire(tracer?: TracerPort) {
  let handler!: (envelope: EventEnvelope) => Promise<void>
  const broker = {
    subscribe(_pattern: string, h: (envelope: EventEnvelope) => Promise<void>) {
      handler = h
      return {}
    },
  }
  wireNewsletterAuditConsumer(broker as unknown as BrokerPort, tracer)
  return handler
}

/** A tracer that records how each span ended. */
function makeTracer() {
  const ended: unknown[] = []
  let started = 0
  const tracer: TracerPort = {
    startSpan: () => {
      started += 1
      return { end: (err?: unknown) => void ended.push(err), setAttribute: () => {} }
    },
    currentCorrelationId: () => null,
  }
  return { tracer, ended, started: () => started }
}

const event = (tenantId: string): EventEnvelope =>
  makeEnvelope({ eventType: 'send.succeeded', tenantId, correlationId: null, payload: {} })

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  h.resolveTenantById.mockReset().mockImplementation(async (id: string) => ({ id, slug: id }))
  h.getDb.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('newsletter-audit-consumer while the database does not answer', () => {
  it('retries the customer lookup and the audit write and writes the row exactly once', async () => {
    const db = makeDatabases()
    const trace = makeTracer()
    h.resolveTenantById.mockRejectedValueOnce(dbError('CONNECT_TIMEOUT'))
    db.failAuditWrite.set('tenant-a', [dbError('CONNECTION_CLOSED')])
    const handle = wire(trace.tracer)

    await handle(event('tenant-a'))
    await handle(event('tenant-b'))
    expect(db.audit).toEqual(['tenant-b'])

    await vi.advanceTimersByTimeAsync(1_000)
    expect(db.audit).toEqual(['tenant-b'])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(db.audit).toEqual(['tenant-b', 'tenant-a'])

    await vi.advanceTimersByTimeAsync(600_000)
    expect(db.audit).toEqual(['tenant-b', 'tenant-a'])
    // Every try ends its span; the two failed ones with their error.
    expect(trace.started()).toBe(4)
    expect(trace.ended).toHaveLength(4)
    expect(trace.ended.filter((err) => err !== undefined)).toHaveLength(2)
  })
})
