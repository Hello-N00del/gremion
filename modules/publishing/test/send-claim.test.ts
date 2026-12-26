/**
 * Send now and a take-back or a move that come at the same time: exactly one of them wins, and both
 * requests are told which. Send now claims the newsletter before it answers 202.
 *
 * PG-free: the real HTTP server, routes, dispatch and store over a stand-in database that applies a
 * write only when the predicates the statement carries allow it (the SQL itself is covered by the
 * integration tests).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createServer } from '../src/http/server.js'
import { buildApiRoutes, SEND_LINK_BASE_DEADLINE_MS, type SendDeps } from '../src/http/routes.js'

const HEADERS = {
  'content-type': 'application/json',
  'x-internal-auth': 'send-test-secret',
  'x-tenant-id': 'a1000000-0000-4000-8000-0000000000a1',
  'x-tenant-slug': 'send-a',
}
const PLANNED = '2099-01-01 10:00:00.123456+00'
const MOVED_TO = '2098-01-01T10:00:00.000Z'

const row = { status: 'scheduled', scheduled_at: PLANNED as string | null }
/** Stands for updated_at, which the table's trigger bumps on every UPDATE. */
let version = 0
let mailed: string[]
/** What the kernel does when it is asked for the link base. */
let linkBase: () => Promise<string | null>

async function run(text: string, values: unknown[] = []): Promise<unknown[]> {
  const statement = text.replace(/\s+/g, ' ').trim()
  if (statement.startsWith("UPDATE newsletters SET status = 'sending'")) {
    if (['sending', 'sent'].includes(row.status)) return []
    if (statement.includes('AND status = ?') && row.status !== values[1]) return []
    if (statement.includes('AND scheduled_at::text IS NOT DISTINCT FROM ?') && row.scheduled_at !== values[2]) return []
    if (statement.includes('AND updated_at::text = ?') && String(version) !== values[1]) return []
    version += 1
    row.status = 'sending'
    return [{ id: 5 }]
  }
  if (statement.startsWith("UPDATE newsletters SET status = 'scheduled'")) {
    if (!['draft', 'scheduled'].includes(row.status)) return []
    version += 1
    row.status = 'scheduled'
    row.scheduled_at = String(values[0])
    return [{ id: 5 }]
  }
  if (statement.startsWith("UPDATE newsletters SET status = 'draft'")) {
    if (row.status !== 'scheduled') return []
    version += 1
    row.status = 'draft'
    row.scheduled_at = null
    return [{ id: 5 }]
  }
  if (statement.startsWith('UPDATE newsletters SET "status"')) {
    row.status = String(values[0])
    return []
  }
  if (statement.startsWith('SELECT * FROM newsletters')) return [{ id: 5, odt_path: '/t', subject: 'S', ...row }]
  if (statement.startsWith('SELECT status')) return [{ ...row, version: String(version) }]
  if (statement.includes('FROM newsletter_recipients')) {
    return [{ newsletter_id: 5, mailing_list_id: null, keycloak_group_id: 'g' }]
  }
  if (statement.includes('FROM unsubscribes')) return [{ c: '0' }]
  if (statement.startsWith('INSERT INTO deliveries')) return [{ id: 1 }]
  if (statement.includes('FROM send_tokens')) return [{ token: 't' }]
  if (statement.startsWith('INSERT INTO outbox')) return [{ id: 'o1' }]
  return []
}
const sql = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => run(strings.join('?'), values), {
  unsafe: run,
  json: (value: unknown) => value,
  begin: async (work: (tx: unknown) => unknown) => work(sql),
})

const kernel = {
  linkBase: () => linkBase(),
  render: async () => '<body></body>',
  resolveGroup: async () => [{ email: 'a@x.test', name: null }],
}
const transport = {
  sendMail: async ({ to }: { to: string }) => {
    mailed.push(to)
    return { messageId: '<m@test>' }
  },
}

let server: Server
const sendDeps: SendDeps = { dispatchDeps: () => ({ sql, kernel, transport }) as never }

beforeAll(async () => {
  const routes = buildApiRoutes(async () => sql as never, sendDeps)
  server = createServer({ secret: 'send-test-secret', routes })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  row.status = 'scheduled'
  row.scheduled_at = PLANNED
  mailed = []
  delete sendDeps.linkBaseDeadlineMs
  linkBase = async () => 'https://newsletter.example'
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})

async function call(method: string, path: string, body?: unknown): Promise<number> {
  const { port } = server.address() as AddressInfo
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/newsletters/5/${path}`, {
    method,
    headers: HEADERS,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return res.status
}
const sendNow = () => call('POST', 'send', { actor: 'actor' })
const takeBack = () => call('DELETE', 'schedule')
const move = () => call('POST', 'schedule', { scheduled_at: MOVED_TO })

/** Holds the kernel's link base until `answer` is called; `asked` resolves once a send waits for it. */
function holdLinkBase(): { asked: Promise<void>; answer(): void } {
  let wasAsked!: () => void
  let answer!: () => void
  const asked = new Promise<void>((resolve) => (wasAsked = resolve))
  const held = new Promise<string>((resolve) => (answer = () => resolve('https://newsletter.example')))
  linkBase = () => {
    wasAsked()
    return held
  }
  return { asked, answer }
}

describe('POST /api/v1/newsletters/:id/send', () => {
  it.each(['draft', 'scheduled', 'failed'])('sends a %s newsletter', async (status) => {
    row.status = status
    if (status !== 'scheduled') row.scheduled_at = null

    expect(await sendNow()).toBe(202)

    await vi.waitFor(() => expect(row.status).toBe('sent'))
    expect(mailed).toEqual(['a@x.test'])
  })

  it('a take-back that comes before the claim wins: the send answers 409 and mails nobody', async () => {
    const held = holdLinkBase()
    const send = sendNow()
    await held.asked

    expect(await takeBack()).toBe(200)
    held.answer()

    expect(await send).toBe(409)
    expect(row.status).toBe('draft')
    expect(mailed).toEqual([])
  })

  it('a move that comes before the claim wins: the send answers 409 and mails nobody', async () => {
    const held = holdLinkBase()
    const send = sendNow()
    await held.asked

    expect(await move()).toBe(200)
    held.answer()

    expect(await send).toBe(409)
    expect(row).toEqual({ status: 'scheduled', scheduled_at: MOVED_TO })
    expect(mailed).toEqual([])
  })

  it('a move to the time it already had is a move too', async () => {
    row.scheduled_at = MOVED_TO
    const held = holdLinkBase()
    const send = sendNow()
    await held.asked

    expect(await move()).toBe(200)
    held.answer()

    expect(await send).toBe(409)
    expect(mailed).toEqual([])
  })

  it('once it has answered 202, a take-back and a move are refused', async () => {
    let deliver!: () => void
    const held = new Promise<void>((resolve) => (deliver = resolve))
    const mail = transport.sendMail
    transport.sendMail = async (msg) => {
      await held
      return mail(msg)
    }
    try {
      expect(await sendNow()).toBe(202)

      expect(await takeBack()).toBe(409)
      expect(await move()).toBe(409)

      deliver()
      await vi.waitFor(() => expect(row.status).toBe('sent'))
      expect(mailed).toEqual(['a@x.test'])
    } finally {
      transport.sendMail = mail
    }
  })

  it.each([
    ['there is no public host', async () => null],
    ['the answer cannot be mailed', async () => 'http://localhost:3000'],
    [
      'the kernel cannot be asked',
      async () => {
        throw new Error('ECONNREFUSED')
      },
    ],
  ])('answers 503 and changes nothing when %s', async (_why, answer) => {
    linkBase = answer

    expect(await sendNow()).toBe(503)

    expect(row).toEqual({ status: 'scheduled', scheduled_at: PLANNED })
    expect(mailed).toEqual([])
  })

  it('gives up on a kernel that does not answer, and a later answer claims nothing', async () => {
    sendDeps.linkBaseDeadlineMs = 50
    const held = holdLinkBase()

    expect(await sendNow()).toBe(503)

    held.answer()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(row).toEqual({ status: 'scheduled', scheduled_at: PLANNED })
    expect(mailed).toEqual([])
  })

  it('gives the kernel less time than the 5 seconds the app waits for the whole request', () => {
    expect(SEND_LINK_BASE_DEADLINE_MS).toBeLessThan(5_000)
  })
})
