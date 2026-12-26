/**
 * Scheduling, moving and taking back are refused once sending has begun, by the statement that writes:
 * a send that starts or finishes after the route has read the row is not overwritten.
 *
 * PG-free: the real HTTP server, router and store over a stand-in database that applies an UPDATE only
 * when the status predicate the statement carries allows it (the SQL itself is covered by the
 * integration tests).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createServer } from '../src/http/server.js'
import { buildApiRoutes } from '../src/http/routes.js'

const HEADERS = {
  'content-type': 'application/json',
  'x-internal-auth': 'guard-test-secret',
  'x-tenant-id': 'a1000000-0000-4000-8000-0000000000a1',
  'x-tenant-slug': 'guard-a',
}

/** The row as the route's read finds it, and as it is by the time the route writes. */
let seen: string
let current: string

async function run(text: string): Promise<unknown[]> {
  const statement = text.replace(/\s+/g, ' ')
  if (statement.includes('SELECT * FROM newsletters WHERE id')) {
    if (!exists) return []
    return [{ id: 5, title: 'T', odt_path: '/t', subject: 'S', status: seen, created_by: 'c' }]
  }
  if (statement.includes("UPDATE newsletters SET status = 'scheduled'")) {
    if (statement.includes("status IN ('draft', 'scheduled')") && !['draft', 'scheduled'].includes(current)) return []
    current = 'scheduled'
    return [{ id: 5 }]
  }
  if (statement.includes("UPDATE newsletters SET status = 'draft', scheduled_at = NULL")) {
    if (statement.includes("status = 'scheduled' RETURNING") && current !== 'scheduled') return []
    current = 'draft'
    return [{ id: 5 }]
  }
  throw new Error(`unexpected statement: ${statement}`)
}
const database = Object.assign((strings: TemplateStringsArray) => run(strings.join('?')), { unsafe: run })
let exists: boolean

let server: Server

beforeAll(async () => {
  server = createServer({ secret: 'guard-test-secret', routes: buildApiRoutes(async () => database as never) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  exists = true
  seen = 'draft'
  current = 'draft'
})

async function schedule(): Promise<number> {
  const { port } = server.address() as AddressInfo
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/newsletters/5/schedule`, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ scheduled_at: new Date(Date.now() + 3_600_000).toISOString() }),
  })
  return res.status
}

describe('POST /api/v1/newsletters/:id/schedule', () => {
  it('schedules a draft', async () => {
    expect(await schedule()).toBe(200)
    expect(current).toBe('scheduled')
  })

  it.each(['sending', 'sent'])('refuses a newsletter that is %s', async (status) => {
    seen = current = status

    expect(await schedule()).toBe(409)
    expect(current).toBe(status)
  })

  it.each(['sending', 'sent'])('refuses when it became %s after the route read it', async (status) => {
    current = status

    expect(await schedule()).toBe(409)
    expect(current).toBe(status)
  })

  it('moves a scheduled newsletter to another time', async () => {
    seen = current = 'scheduled'

    expect(await schedule()).toBe(200)
    expect(current).toBe('scheduled')
  })

  it('refuses to move one whose sending has begun and failed since the route read it', async () => {
    seen = 'scheduled'
    current = 'failed'

    expect(await schedule()).toBe(409)
    expect(current).toBe('failed')
  })
})

async function takeBack(headers: Record<string, string> = HEADERS): Promise<number> {
  const { port } = server.address() as AddressInfo
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/newsletters/5/schedule`, { method: 'DELETE', headers })
  return res.status
}

describe('DELETE /api/v1/newsletters/:id/schedule', () => {
  beforeEach(() => {
    seen = current = 'scheduled'
  })

  it('takes a scheduled newsletter back to a draft', async () => {
    expect(await takeBack()).toBe(200)
    expect(current).toBe('draft')
  })

  it.each(['sending', 'sent', 'failed'])('refuses when it became %s after the route read it', async (status) => {
    current = status

    expect(await takeBack()).toBe(409)
    expect(current).toBe(status)
  })

  it('answers 404 for a newsletter that does not exist', async () => {
    exists = false

    expect(await takeBack()).toBe(404)
    expect(current).toBe('scheduled')
  })

  it('needs the internal secret, like its neighbours', async () => {
    expect(await takeBack({ ...HEADERS, 'x-internal-auth': 'another' })).toBe(403)
    expect(current).toBe('scheduled')
  })
})
