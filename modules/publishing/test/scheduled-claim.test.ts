/**
 * The scheduler reads which newsletters are due and claims each one later. One that was taken back or
 * moved in between is not sent: the scheduler's claim asks again, in the statement that writes.
 *
 * PG-free: the real dispatch and store over a stand-in database that applies a claim only when the
 * predicates the statement carries allow it (the SQL itself is covered by the integration tests).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { dispatch, type DispatchDeps } from '../src/dispatch.ts'

const row = { status: 'scheduled', due: true }

async function run(text: string, values: unknown[] = []): Promise<unknown[]> {
  const statement = text.replace(/\s+/g, ' ').trim()
  if (statement.startsWith('UPDATE newsletters SET status = \'sending\'')) {
    const allowed = statement.includes("status = 'scheduled' AND scheduled_at <= now()")
      ? row.status === 'scheduled' && row.due
      : !['sending', 'sent'].includes(row.status)
    if (!allowed) return []
    row.status = 'sending'
    return [{ id: 5 }]
  }
  if (statement.startsWith('UPDATE newsletters SET "status"')) {
    row.status = String(values[0])
    return []
  }
  if (statement.startsWith('SELECT * FROM newsletters')) return [{ id: 5, odt_path: '/t', subject: 'S' }]
  if (statement.startsWith('SELECT status FROM newsletters')) return [{ status: row.status }]
  if (statement.includes('FROM newsletter_recipients') || statement.includes('FROM deliveries')) return []
  if (statement.startsWith('INSERT INTO outbox')) return [{ id: 'o1' }]
  throw new Error(`unexpected statement: ${statement}`)
}
const sql = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => run(strings.join('?'), values), {
  unsafe: run,
  json: (value: unknown) => value,
  begin: async (work: (tx: unknown) => unknown) => work(sql),
})

const render = vi.fn(async () => '<body></body>')

async function send(onlyIfDue: boolean): Promise<void> {
  const kernel = { linkBase: async () => 'https://newsletter.example', render, resolveGroup: async () => [] }
  const deps = { sql, kernel, transport: {}, onlyIfDue } as unknown as DispatchDeps
  await dispatch({ id: 'a1000000-0000-4000-8000-0000000000a1', slug: 'join-a' }, 5, 'actor', deps)
}

beforeEach(() => {
  row.status = 'scheduled'
  row.due = true
  render.mockClear()
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})

describe('dispatch for the scheduler (onlyIfDue)', () => {
  it('sends a newsletter that is still scheduled and due', async () => {
    await send(true)

    expect(render).toHaveBeenCalledTimes(1)
    expect(row.status).toBe('sent')
  })

  it('leaves one alone that was taken back to a draft since the scheduler read it', async () => {
    row.status = 'draft'

    await send(true)

    expect(render).not.toHaveBeenCalled()
    expect(row.status).toBe('draft')
  })

  it('leaves one alone that was moved to a later time since the scheduler read it', async () => {
    row.due = false

    await send(true)

    expect(render).not.toHaveBeenCalled()
    expect(row.status).toBe('scheduled')
  })

  it('does not narrow send now, which sends a draft', async () => {
    row.status = 'draft'

    await send(false)

    expect(render).toHaveBeenCalledTimes(1)
    expect(row.status).toBe('sent')
  })
})
