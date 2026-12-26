// @vitest-environment node
// The intake of a service's outbox rows, against an in-memory stand-in for the two tables: what one row becomes in
// audit_log, what is refused and with which status, and that one customer has one write at a time. The same intake
// against a real database is in leaf-audit.integration.test.ts.
import { PURGE_RULES } from '@gremion/tenant-store/lifecycle'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Entry {
  userId: unknown
  field: unknown
  newValue: unknown
  correlationId: unknown
}

const store = vi.hoisted(() => ({
  consumed: new Set<string>(),
  entries: [] as Entry[],
  /** when each entry was stored (audit_log.created_at), beside the entry so that entries compare as written */
  madeAt: new WeakMap<Entry, Date>(),
  queries: 0,
  /** every statement in order, the time limits included; `queries` does not count the limits */
  statements: [] as { query: string; values: unknown[] }[],
  /** thrown by the next audit insert */
  insertError: null as unknown,
  /** the audit insert waits for this */
  hold: null as Promise<void> | null,
}))

vi.mock('$lib/server/db', () => {
  const runner = (consumed: Set<string>, entries: Entry[]) =>
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join('?').replace(/\s+/g, ' ').trim()
      store.statements.push({ query, values })
      if (query.startsWith('SELECT set_config(')) return []
      store.queries++
      if (query.startsWith('INSERT INTO event_consumption')) {
        const key = values.join('|')
        if (consumed.has(key)) return []
        consumed.add(key)
        return [{ event_id: values[1] }]
      }
      if (query.startsWith('SELECT 1 AS one FROM audit_log')) {
        // field, then the earliest time of the entry, then the row id
        const since = values[1] as Date
        return entries.filter((e) => e.field === values[0] && store.madeAt.get(e)! >= since && e.correlationId === values[2]).slice(0, 1)
      }
      if (query.startsWith('INSERT INTO audit_log')) {
        await store.hold
        if (store.insertError) throw store.insertError
        const [userId, field, newValue, correlationId] = values
        const entry = { userId, field, newValue, correlationId }
        store.madeAt.set(entry, new Date())
        entries.push(entry)
        return []
      }
      throw new Error(`unexpected query: ${query}`)
    }
  const sql = {
    // a transaction: what it wrote is kept only when its function returns
    async begin(fn: (tx: unknown) => Promise<unknown>) {
      const consumed = new Set(store.consumed)
      const entries = [...store.entries]
      const result = await fn(runner(consumed, entries))
      for (const key of consumed) store.consumed.add(key)
      store.entries.push(...entries.slice(store.entries.length))
      return result
    },
  }
  return { getDb: () => sql }
})

const { takeLeafAuditRow } = await import('./leaf-audit')
const { auditSeam } = await import('$lib/server/members-admin/audit')

const CUSTOMER = '11111111-2222-4333-8444-555555555555'
const OTHER_CUSTOMER = '99999999-2222-4333-8444-555555555555'
const ADMINISTRATION = 'aaaaaaaa-0000-4000-8000-000000000001'
const COMMITTEE = 'cccccccc-0000-4000-8000-000000000002'
const PERSON = 'dddddddd-0000-4000-8000-000000000003'
const EVENT = 'eeeeeeee-0000-4000-8000-000000000004'
const POST = 'ffffffff-0000-4000-8000-000000000005'
const NEWS = '12121212-0000-4000-8000-000000000006'

let rows = 0
const rowId = () => `00000000-0000-4000-8000-${String(++rows).padStart(12, '0')}`
const DAY = 24 * 60 * 60 * 1000

function row(event_type: string, payload: Record<string, unknown>, over: Record<string, unknown> = {}) {
  return { id: rowId(), event_type, created_at: new Date().toISOString(), payload, ...over }
}
const at = (r: { created_at: string }) => `t${Math.floor(Date.parse(r.created_at) / 1000)}`
const update = (payload: Record<string, unknown> = {}, over: Record<string, unknown> = {}) =>
  row('event.updated', { eventDbId: EVENT, ...payload }, over)

const readAdministrationBody = auditSeam.readAdministrationBody
let logged: string[] = []

beforeEach(() => {
  store.consumed.clear()
  store.entries.length = 0
  store.queries = 0
  store.statements.length = 0
  store.insertError = null
  store.hold = null
  auditSeam.readAdministrationBody = async () => ADMINISTRATION
  logged = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')))
  }
})
afterEach(() => {
  auditSeam.readAdministrationBody = readAdministrationBody
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('takeLeafAuditRow: one row, one entry', () => {
  it('writes the person, the field, the scope, the ids, the change time and the result, and keeps the row id', async () => {
    const r = update({ actor: PERSON, committeeIds: [COMMITTEE] })
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(store.entries).toEqual([
      { userId: PERSON, field: 'calendar.event.update', newValue: `${COMMITTEE}:${EVENT}:${at(r)}:ok`, correlationId: r.id },
    ])
  })

  it.each([
    ['calendar', 'event.created', { eventDbId: EVENT }, 'calendar.event.create', [EVENT], 'ok'],
    ['calendar', 'event.updated', { eventDbId: EVENT }, 'calendar.event.update', [EVENT], 'ok'],
    ['calendar', 'event.deleted', { eventDbId: EVENT }, 'calendar.event.delete', [EVENT], 'ok'],
    ['calendar', 'caldav.sync.failed', {}, 'calendar.caldav.sync', ['x'], 'failed'],
    ['content', 'publish.succeeded', { postId: POST, channelCount: 2 }, 'content.publish', [POST], 'ok'],
    ['content', 'publish.failed', { postId: POST }, 'content.publish', [POST], 'failed'],
    ['content', 'channel.email.sent', { postId: POST, recipientCount: 3 }, 'content.channel.email', [POST], 'ok'],
    ['content', 'channel.portal.sent', { postId: POST, news_posts_id: NEWS }, 'content.channel.portal', [POST, NEWS], 'ok'],
    ['content', 'channel.instagram.enqueued', { postId: POST }, 'content.channel.instagram', [POST], 'queued'],
    ['newsletter', 'send.succeeded', { newsletterId: 7, deliveredCount: 3 }, 'newsletter.send', ['7'], 'ok'],
    ['newsletter', 'send.failed', { newsletterId: 7 }, 'newsletter.send', ['7'], 'failed'],
  ] as const)('%s %s becomes %s', async (leaf, type, payload, field, ids, result) => {
    const r = row(type, { ...payload, actor: PERSON })
    expect(await takeLeafAuditRow(leaf, CUSTOMER, r)).toBe(200)
    expect(store.entries).toEqual([
      { userId: PERSON, field, newValue: [ADMINISTRATION, ...ids, at(r), result].join(':'), correlationId: r.id },
    ])
  })

  it('takes ids and codes only: nothing else of the payload reaches the entry or the log, even when it looks like an id', async () => {
    // Bait that would pass a shape filter: one-word values, and an external id that is a uuid.
    const external = '34343434-0000-4000-8000-000000000007'
    const words = ['boom', external, 'someone@example.org', 'Musterfrau', 'Sitzung', 'secretField']
    const r = row('publish.failed', {
      postId: POST,
      error: 'boom',
      externalId: external,
      title: 'Sitzung',
      name: 'Musterfrau',
      changedFields: ['secretField'],
      actor: 'someone@example.org',
    })
    expect(await takeLeafAuditRow('content', CUSTOMER, r)).toBe(200)
    expect(store.entries.map((e) => e.newValue)).toEqual([`${ADMINISTRATION}:${POST}:by_unknown:${at(r)}:failed`])
    const written = JSON.stringify(store.entries) + logged.join('\n')
    for (const word of words) expect(written, word).not.toContain(word)
  })

  it.each([['Musterfrau'], ['someone@example.org'], [-1], [{ id: POST }]])('an object id %j, which is not shaped like one, is written as x', async (postId) => {
    const r = row('publish.succeeded', { postId })
    expect(await takeLeafAuditRow('content', CUSTOMER, r)).toBe(200)
    expect(store.entries[0]?.newValue).toBe(`${ADMINISTRATION}:x:by_unknown:${at(r)}:ok`)
  })
})

describe('takeLeafAuditRow: the actor', () => {
  it.each([
    [undefined, 'by_unknown'],
    [null, 'by_unknown'],
    ['scheduler', 'by_schedule'],
    ['system', 'by_system'],
    ['public', 'by_public'],
    ['someone@example.org', 'by_unknown'],
    ['Erika', 'by_unknown'],
    ['calendar-service', 'by_unknown'],
    [PERSON.toUpperCase(), 'by_unknown'],
    [42, 'by_unknown'],
  ])('an actor %j is written as the service, %s', async (actor, origin) => {
    for (const [leaf, type] of [['calendar', 'event.deleted'], ['content', 'publish.succeeded'], ['newsletter', 'send.succeeded']] as const) {
      const r = row(type, { actor })
      expect(await takeLeafAuditRow(leaf, CUSTOMER, r)).toBe(200)
      const entry = store.entries.at(-1)
      expect(entry?.userId).toBe(`${leaf}-service`)
      expect(entry?.newValue).toBe(`${ADMINISTRATION}:x:${origin}:${at(r)}:ok`)
    }
  })
})

describe('takeLeafAuditRow: the scope', () => {
  const scopeOfLast = () => String(store.entries.at(-1)?.newValue).split(':')[0]

  it.each([
    ['the one committee of a complete list, in lower case', { committeeIds: [COMMITTEE.toUpperCase()] }, COMMITTEE],
    ['two committees', { committeeIds: [COMMITTEE, PERSON] }, ADMINISTRATION],
    ['no committee', { committeeIds: [] }, ADMINISTRATION],
    ['a committee id that is not a uuid', { committeeIds: ['council'] }, ADMINISTRATION],
    ['the single id of today’s create payload, which may be the first of several', { committeeId: COMMITTEE }, ADMINISTRATION],
    ['a payload that names none', {}, ADMINISTRATION],
  ])('files a calendar change under: %s', async (_name, payload, scope) => {
    await takeLeafAuditRow('calendar', CUSTOMER, update(payload))
    expect(scopeOfLast()).toBe(scope)
  })

  it('reads no committee from the other services', async () => {
    await takeLeafAuditRow('content', CUSTOMER, row('publish.succeeded', { postId: POST, committeeIds: [COMMITTEE] }))
    expect(scopeOfLast()).toBe(ADMINISTRATION)
  })

  it('answers 503 and writes nothing while the administration body cannot be read', async () => {
    auditSeam.readAdministrationBody = async () => {
      throw new Error('down')
    }
    expect(await takeLeafAuditRow('calendar', CUSTOMER, update())).toBe(503)
    expect(store.queries).toBe(0)
  })
})

describe('takeLeafAuditRow: the same row again', () => {
  it('answers 200 and writes nothing, in either spelling of the id', async () => {
    const r = update({}, { id: 'abcdef00-0000-4000-8000-000000000001' })
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(await takeLeafAuditRow('calendar', CUSTOMER, { ...r, id: r.id.toUpperCase() })).toBe(200)
    expect(store.entries).toHaveLength(1)
  })

  it('finds the entry of an old row whose duplicate guard has been purged', async () => {
    const r = update({}, { created_at: new Date(Date.now() - 8 * DAY).toISOString() })
    await takeLeafAuditRow('calendar', CUSTOMER, r)
    store.consumed.clear()
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(store.entries).toHaveLength(1)
  })

  // The duplicate guard of a row can be gone once the row is as old as the purge window of event_consumption. The
  // look-up in audit_log starts a day before that, for the difference between the clocks of the sender and the database.
  it('looks in audit_log from a day before the duplicate guard can be purged', async () => {
    const rule = PURGE_RULES.find((r) => r.table === 'event_consumption')!
    const r = update({}, { created_at: new Date(Date.now() - (rule.windowDays - 1) * DAY - 60_000).toISOString() })
    await takeLeafAuditRow('calendar', CUSTOMER, r)
    store.consumed.clear()
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(store.entries).toHaveLength(1)
  })

  it('looks among the entries made since a day before the row, not through all of its field', async () => {
    const changedAt = Date.now() - 8 * DAY
    await takeLeafAuditRow('calendar', CUSTOMER, update({}, { created_at: new Date(changedAt).toISOString() }))
    const lookUp = store.statements.find((s) => s.query.startsWith('SELECT 1 AS one FROM audit_log'))!
    expect(lookUp.query).toContain('field = ? AND created_at >= ? AND correlation_id = ?')
    expect(lookUp.values[1]).toEqual(new Date(changedAt - DAY))
  })

  it('finds an entry stamped a little before its row: the two clocks may differ', async () => {
    const changedAt = Date.now() - 8 * DAY
    const r = update({}, { created_at: new Date(changedAt).toISOString() })
    await takeLeafAuditRow('calendar', CUSTOMER, r)
    store.madeAt.set(store.entries[0]!, new Date(changedAt - 60 * 60 * 1000))
    store.consumed.clear()
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(store.entries).toHaveLength(1)
  })

  it('writes an old row that has no entry yet', async () => {
    const r = update({}, { created_at: new Date(Date.now() - 30 * DAY).toISOString() })
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(store.entries).toHaveLength(1)
  })
})

describe('takeLeafAuditRow: what is refused', () => {
  const good = () => update()

  it.each([
    ['no body', () => null],
    ['a list', () => []],
    ['an empty object', () => ({})],
    ['a row id that is not a uuid', () => ({ ...good(), id: '7' })],
    ['no time', () => ({ ...good(), created_at: undefined })],
    ['a time that is none', () => ({ ...good(), created_at: 'yesterday' })],
    ['a payload that is a string', () => ({ ...good(), payload: '{}' })],
    ['a payload that is a list', () => ({ ...good(), payload: [] })],
    ['an unknown event type', () => ({ ...good(), event_type: 'event.archived' })],
    ['an event type of another service', () => ({ ...good(), event_type: 'send.succeeded' })],
    ['a name every object has', () => ({ ...good(), event_type: 'constructor' })],
  ])('422 for %s, and nothing is written', async (_name, body) => {
    expect(await takeLeafAuditRow('calendar', CUSTOMER, body())).toBe(422)
    expect(store.queries).toBe(0)
  })

  it.each([
    ['event.archived'],
    ['Musterfrau someone@example.org'],
  ])('logs the row id for the unknown type %j, never the type', async (type) => {
    const r = update({ actor: 'someone@example.org' }, { id: 'ABCDEF00-0000-4000-8000-000000000002', event_type: type })
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(422)
    expect(logged).toEqual(['[leaf-audit] calendar: row abcdef00-0000-4000-8000-000000000002 was refused, its type is unknown'])
  })

  it.each([
    ['no body', null, 'body'],
    ['a row id that is free text', { id: 'Musterfrau', event_type: 'event.updated', created_at: '2026-12-01T10:00:00Z', payload: {} }, 'id'],
    [
      'several fields that are free text',
      { id: 'Musterfrau', event_type: { name: 'Musterfrau' }, created_at: 'someone@example.org', payload: 'Musterfrau' },
      'id, event_type, created_at, payload',
    ],
  ])('logs the failing fields for %s, never a value', async (_name, body, fields) => {
    expect(await takeLeafAuditRow('calendar', CUSTOMER, body)).toBe(422)
    expect(logged).toEqual([`[leaf-audit] calendar: a row was refused, it cannot be read (${fields})`])
  })

  it.each([
    ['23514', 422],
    ['22P02', 422],
    ['57P01', 503],
    ['08006', 503],
    ['CONNECTION_CLOSED', 503],
    // the time limits of the write: lock not granted, statement cancelled
    ['55P03', 503],
    ['57014', 503],
    [undefined, 503],
  ])('a failed write with code %s answers %i and keeps nothing of the row', async (code, status) => {
    const r = good()
    store.insertError = Object.assign(new Error('postgres://someone:hunter2@localhost/db failed'), code ? { code } : {})
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(status)
    expect(store.consumed.size).toBe(0)
    expect(logged.join('\n')).not.toContain('hunter2')
    // the same row is written once the fault is gone
    store.insertError = null
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(store.entries).toHaveLength(1)
  })
})

describe('takeLeafAuditRow: one write per customer at a time', () => {
  it('a second row of the customer gets 503 at once while a write hangs; another customer is not held back', async () => {
    let release!: () => void
    store.hold = new Promise<void>((resolve) => (release = resolve))
    const first = takeLeafAuditRow('calendar', CUSTOMER, update())
    await vi.waitFor(() => expect(store.queries).toBe(2))

    // from the same service and from another one, without a query
    expect(await takeLeafAuditRow('calendar', CUSTOMER, update())).toBe(503)
    expect(await takeLeafAuditRow('newsletter', CUSTOMER, row('send.succeeded', { newsletterId: 1 }))).toBe(503)
    expect(store.queries).toBe(2)

    const other = takeLeafAuditRow('calendar', OTHER_CUSTOMER, update())
    await vi.waitFor(() => expect(store.queries).toBe(4))
    release()
    expect(await first).toBe(200)
    expect(await other).toBe(200)
    expect(await takeLeafAuditRow('calendar', CUSTOMER, update())).toBe(200)
  })

  it('the read of the scope counts as part of the write', async () => {
    let release!: (id: string) => void
    let reads = 0
    auditSeam.readAdministrationBody = () => {
      reads++
      return new Promise<string>((resolve) => (release = resolve))
    }
    const first = takeLeafAuditRow('calendar', CUSTOMER, update())
    await vi.waitFor(() => expect(reads).toBe(1))
    expect(await takeLeafAuditRow('calendar', CUSTOMER, update())).toBe(503)
    expect(reads).toBe(1)
    release(ADMINISTRATION)
    expect(await first).toBe(200)
  })
})

describe('takeLeafAuditRow: the time limits of the write', () => {
  /** What the sender waits for one answer. */
  const SENDER_WAITS_MS = 5_000

  it('sets a lock and a statement limit for this transaction only, before any other statement', async () => {
    expect(await takeLeafAuditRow('calendar', CUSTOMER, update())).toBe(200)
    const first = store.statements[0]!
    expect(first.query).toBe("SELECT set_config('lock_timeout', ?, true), set_config('statement_timeout', ?, true)")
    const [lock, statement] = first.values.map((value) => Number(/^([0-9]+)ms$/.exec(String(value))?.[1]))
    expect(lock).toBeGreaterThan(0)
    // a statement held up by a lock ends as that, not as a slow statement
    expect(lock).toBeLessThan(statement!)
    // The limits are per statement, and an old row has three that can wait: guard, look-up, entry.
    expect(3 * statement!).toBeLessThan(SENDER_WAITS_MS)
  })

  it('gives the read of the scope its own limits, so that read and write end before the sender gives up', async () => {
    const read = vi.fn(async (_limits?: { lock: string; statement: string }) => ADMINISTRATION)
    auditSeam.readAdministrationBody = read
    expect(await takeLeafAuditRow('calendar', CUSTOMER, update())).toBe(200)
    const ms = (value: unknown) => Number(/^([0-9]+)ms$/.exec(String(value))?.[1])
    const scope = read.mock.calls[0]![0]!
    const write = store.statements[0]!.values.map(ms)
    expect(ms(scope.lock)).toBeGreaterThan(0)
    expect(ms(scope.lock)).toBeLessThan(ms(scope.statement))
    expect(ms(scope.statement) + 3 * write[1]!).toBeLessThan(SENDER_WAITS_MS)
  })
})

describe('takeLeafAuditRow: a write that does not end', () => {
  const reports = () => logged.filter((line) => line.includes('still'))

  it('is reported after 5 seconds and every minute after that, by row and customer, until it ends', async () => {
    vi.useFakeTimers()
    let release!: () => void
    store.hold = new Promise<void>((resolve) => (release = resolve))
    const r = update()
    const write = takeLeafAuditRow('calendar', CUSTOMER, r)

    await vi.advanceTimersByTimeAsync(4_999)
    expect(reports()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(reports()).toHaveLength(1)
    for (const part of ['calendar', r.id, CUSTOMER, 'after 5 s']) expect(reports()[0]).toContain(part)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reports()).toHaveLength(2)
    expect(reports()[1]).toContain('after 65 s')

    release()
    expect(await write).toBe(200)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reports()).toHaveLength(2)
  })

  it('covers the read of the scope, before any statement of the write', async () => {
    vi.useFakeTimers()
    let release!: (id: string) => void
    auditSeam.readAdministrationBody = () => new Promise<string>((resolve) => (release = resolve))
    const write = takeLeafAuditRow('calendar', CUSTOMER, update())
    await vi.advanceTimersByTimeAsync(5_000)
    expect(store.queries).toBe(0)
    expect(reports()).toHaveLength(1)
    release(ADMINISTRATION)
    expect(await write).toBe(200)
  })
})
