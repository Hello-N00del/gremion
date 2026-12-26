/**
 * How the outbox is delivered to the app: no connection is held while a call runs, a row keeps its id on every
 * send, the three answers, and which rows the 7-day removal takes.
 *
 * PG-free: a stand-in pool of ONE connection, which a transaction holds until it ends, over rows in memory.
 * outbox.integration.test.ts says the same statements against a real database.
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuditAnswer, AuditRow } from '@gremion/ports/http-audit-publisher'
import { runRelayPass } from '../src/relay.ts'
import type { Sql } from '../src/tenant-store.ts'

const CUSTOMER = '01920000-0000-7000-8000-0000000000a1'
const TYPE = 'send.succeeded'
const MARKER = 'marker@example.org'

interface Row extends AuditRow {
  status: 'pending' | 'ok' | 'failed'
}

const rowOf = (id: string): Row => ({
  id,
  event_type: TYPE,
  created_at: new Date('2027-01-02T03:04:05.000Z'),
  payload: { note: MARKER },
  status: 'pending',
})

let rows: Row[]
let statements: { text: string; values: unknown[] }[]
let logged: string[]

function answer(text: string, values: unknown[]): unknown[] {
  statements.push({ text, values })
  if (/^SELECT .* FROM outbox /.test(text)) return rows.filter((r) => r.status !== 'ok').map((r) => ({ ...r }))
  if (text.startsWith('UPDATE outbox SET')) {
    const delivered = text.includes("status = 'ok',")
    const row = rows.find((r) => r.id === values.at(-1))
    // A statement that excludes delivered rows leaves one as it is.
    if (row && !(text.endsWith("AND status <> 'ok'") && row.status === 'ok')) row.status = delivered ? 'ok' : 'failed'
  }
  return []
}

/** postgres-js with `max: 1`: a statement waits for the connection, a transaction keeps it until it ends. */
function pool(): Sql {
  let free: Promise<unknown> = Promise.resolve()
  const text = (strings: TemplateStringsArray) => strings.join('?').replace(/\s+/g, ' ').trim()
  const take = <T>(work: () => Promise<T>): Promise<T> => {
    const done = free.then(work)
    free = done.catch(() => {})
    return done
  }
  const held = async (strings: TemplateStringsArray, ...values: unknown[]) => answer(text(strings), values)
  return Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => take(() => held(strings, ...values)),
    { begin: (work: (tx: unknown) => Promise<unknown>) => take(() => work(held)) },
  ) as unknown as Sql
}

const taken: AuditAnswer = { delivery: 'delivered', status: '200' }
const notNow: AuditAnswer = { delivery: 'unavailable', status: '503' }
const refused: AuditAnswer = { delivery: 'refused', status: '422' }

/** The answers in order, then 200; every row that was sent is kept. */
function app(...answers: AuditAnswer[]) {
  const sent: { tenant: string; id: string; timeoutMs: number }[] = []
  return {
    sent,
    send: async (tenant: string, row: AuditRow, timeoutMs: number) => {
      sent.push({ tenant, id: row.id, timeoutMs })
      return answers.shift() ?? taken
    },
  }
}

const statuses = () => rows.map((r) => r.status)
const marks = () => statements.filter((s) => s.text.startsWith('UPDATE outbox'))

beforeEach(() => {
  rows = [rowOf('row-1'), rowOf('row-2')]
  statements = []
  logged = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')))
  }
})
afterEach(() => vi.restoreAllMocks())

describe('index.ts relay wiring', () => {
  /** index.ts with comments removed, so a comment cannot satisfy or break these. */
  const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')

  it('delivers over HTTP, to its own path with its own secret, and needs no message bus', () => {
    expect(source).toMatch(
      /httpAuditPublisher\(\{\s*leaf: 'newsletter',\s*baseUrl: kernelBaseUrl,\s*secret: secret \?\? '',?\s*\}\)/,
    )
    expect(source).toContain('process.env.INTERNAL_NEWSLETTER_SECRET')
    expect(source).not.toMatch(/NATS_URL|NatsBroker|nats-broker|relay-supervisor/)
  })

  it('runs one tick at a time, passes each customer’s id, and stops on shutdown', () => {
    expect(source).toMatch(/startRelayLoop\(/)
    expect(source).toMatch(/runRelayPass\(sql, tenant\.id, send,/)
    expect(source).toMatch(/relay\.stop\(\)/)
  })
})

describe('runRelayPass', () => {
  it('holds no connection while a call runs: the app never answers and the pool still serves', async () => {
    const sql = pool()
    let posted!: () => void
    const isPosted = new Promise<void>((resolve) => (posted = resolve))
    void runRelayPass(sql, CUSTOMER, () => {
      posted()
      return new Promise<AuditAnswer>(() => {})
    })
    await isPosted

    const other = await Promise.race([
      sql`SELECT 1`.then(() => 'served'),
      new Promise((resolve) => setTimeout(() => resolve('waited'), 200)),
    ])

    expect(other).toBe('served')
  })

  it('sends a row under its own id, also the second time', async () => {
    const { send, sent } = app(notNow)

    await runRelayPass(pool(), CUSTOMER, send)
    await runRelayPass(pool(), CUSTOMER, send)

    expect(sent.map((s) => s.id)).toEqual(['row-1', 'row-1', 'row-2'])
    expect(sent[0]).toEqual({ tenant: CUSTOMER, id: 'row-1', timeoutMs: 5000 })
    expect(statuses()).toEqual(['ok', 'ok'])
  })

  it('leaves the rows as they are when the app cannot take one', async () => {
    const { send, sent } = app(notNow)

    await expect(runRelayPass(pool(), CUSTOMER, send)).resolves.toEqual({ ok: 0, failed: 0 })

    expect(sent).toHaveLength(1)
    expect(marks()).toEqual([])
    expect(statuses()).toEqual(['pending', 'pending'])
  })

  it('backs off a refused row for 5 minutes at most, keeps the status only, and sends the next', async () => {
    const { send } = app(refused)

    await expect(runRelayPass(pool(), CUSTOMER, send)).resolves.toEqual({ ok: 1, failed: 1 })

    expect(statuses()).toEqual(['failed', 'ok'])
    const [mark] = marks()
    expect(mark!.text).toContain('LEAST(300,')
    expect(mark!.values).toEqual(['HTTP 422', 'row-1'])
    expect(JSON.stringify([marks(), logged])).not.toContain(MARKER)
  })

  it('never resets a delivered row by a failure that comes late', async () => {
    // The other colour delivers the row while this one's call runs.
    await runRelayPass(pool(), CUSTOMER, async (_tenant, row) => {
      rows.find((r) => r.id === row.id)!.status = 'ok'
      return refused
    })

    expect(statuses()).toEqual(['ok', 'ok'])
  })

  it('reads the due rows: new ones and refused ones whose back-off has run out, oldest first', async () => {
    await runRelayPass(pool(), CUSTOMER, app(refused).send)

    const due = statements.find((s) => /^SELECT .* FROM outbox /.test(s.text))!
    expect(due.text).toContain(
      "FROM outbox WHERE status = 'pending' " +
        "OR (status = 'failed' AND (next_attempt_at IS NULL OR next_attempt_at <= now())) " +
        'ORDER BY created_at LIMIT ?',
    )
    expect(due.values).toEqual([50])
    // The time the WHERE waits for is the one a refusal sets.
    expect(marks()[0]!.text).toContain('next_attempt_at = now() + make_interval(')
  })

  it('has no time after which a row is given up', async () => {
    await runRelayPass(pool(), CUSTOMER, app().send)

    const due = statements.find((s) => /^SELECT .* FROM outbox /.test(s.text))!.text
    expect(due).not.toContain('now() - first_failed_at')
    expect(due).not.toContain('FOR UPDATE')
  })

  it('removes delivered rows older than 7 days in every pass, also one that ends early, and no other row', async () => {
    await runRelayPass(pool(), CUSTOMER, app(notNow).send)

    expect(statements.filter((s) => s.text.startsWith('DELETE')).map((s) => s.text)).toEqual([
      "DELETE FROM outbox WHERE status = 'ok' AND created_at < now() - interval '7 days'",
    ])
  })
})
