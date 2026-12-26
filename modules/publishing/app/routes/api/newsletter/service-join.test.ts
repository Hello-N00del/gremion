// @vitest-environment node
//
// The app's newsletter routes against the newsletter service's own HTTP server: route handler,
// ServiceNewsletterClient, then the service's guard, router and request schemas. Only the service's
// database is a stand-in. The client's and the route's other tests answer from a stub, which accepts
// any body; here a body the service refuses fails the test.
//
// Node environment: the client's native fetch refuses jsdom's AbortSignal.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { existsSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { __resetRateLimits } from '$lib/server/rate-limit'
import { Role } from '$lib/auth'

const TENANT = vi.hoisted(() => ({ id: 'a1000000-0000-4000-8000-0000000000a1', slug: 'join-a' }))

vi.mock('$lib/server/tenant/context', () => ({
  currentTenantId: () => TENANT.id,
  getTenant: () => TENANT,
}))
const writeAuditEntry = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClient: () => ({}) }))

const { POST: sendNow } = await import('./[id]/send-now/+server')
const { POST: schedule } = await import('./[id]/schedule/+server')

const SHARED_BY_BOTH_SIDES = 'only-in-this-test'
const ADMIN = { id: 'admin-user-uuid', roles: [Role.ITAdmin], groups: [] }

/** The service's source. This file also runs from its overlay copy under gremion-ui/src, at another depth, so walk up. */
function serviceSource(file: string): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir)) {
    const candidate = join(dir, 'modules', 'publishing', 'src', 'http', file)
    if (existsSync(candidate)) return candidate
    dir = dirname(dir)
  }
  throw new Error(`modules/publishing/src/http/${file} not found above this test`)
}

// The stand-in database: one draft newsletter; every statement is recorded. With `sentMeanwhile` the
// newsletter is sent between the app's read and the service's scheduling statement, which then writes nothing.
let sentMeanwhile = false
let rowStatus = 'draft'
const statements: Array<{ text: string; values: unknown[] }> = []
const DRAFT = {
  id: 5,
  title: 'T',
  odt_path: '/t.odt',
  subject: 'S',
  status: 'draft',
  created_by: 'creator',
  created_at: new Date(0),
  updated_at: new Date(0),
}
const record = (text: string, values: unknown[]) => {
  statements.push({ text, values })
  if (text.includes('FROM newsletters WHERE id')) return Promise.resolve([{ ...DRAFT, status: rowStatus }])
  if (text.includes("SET status = 'draft'")) {
    if (sentMeanwhile) rowStatus = 'sent'
    else rowStatus = 'draft'
    return Promise.resolve(sentMeanwhile ? [] : [{ id: DRAFT.id }])
  }
  if (text.includes("SET status = 'scheduled'")) {
    if (sentMeanwhile) rowStatus = 'sent'
    return Promise.resolve(sentMeanwhile ? [] : [{ id: DRAFT.id }])
  }
  return Promise.resolve([])
}
const database = Object.assign(
  (strings: TemplateStringsArray, ...values: unknown[]) => record(strings.join('?'), values),
  { unsafe: record }
)

let server: Server

beforeAll(async () => {
  const { createServer } = (await import(/* @vite-ignore */ serviceSource('server.ts'))) as {
    createServer(options: { secret: string; routes: unknown }): Server
  }
  const { buildApiRoutes } = (await import(/* @vite-ignore */ serviceSource('routes.ts'))) as {
    buildApiRoutes(store: () => Promise<unknown>): unknown
  }
  server = createServer({ secret: SHARED_BY_BOTH_SIDES, routes: buildApiRoutes(async () => database) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  process.env.NEWSLETTER_BACKEND = 'service'
  process.env.NEWSLETTER_SERVICE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  process.env.INTERNAL_NEWSLETTER_SECRET = SHARED_BY_BOTH_SIDES
})

afterAll(async () => {
  delete process.env.NEWSLETTER_BACKEND
  delete process.env.NEWSLETTER_SERVICE_URL
  delete process.env.INTERNAL_NEWSLETTER_SECRET
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  __resetRateLimits()
  statements.length = 0
  writeAuditEntry.mockClear()
  sentMeanwhile = false
  rowStatus = 'draft'
})

describe('newsletter routes against the newsletter service', () => {
  it('send now: the service accepts the request and the route answers 202', async () => {
    const res = await sendNow({ params: { id: '5' }, locals: { user: ADMIN, tenant: TENANT } } as never)

    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 202,
      body: { success: true, data: { queued: true } },
    })
    const audit = statements.find((s) => s.text.includes('INSERT INTO newsletter_audit'))
    expect(audit?.values).toEqual([5, ADMIN.id, 'send-now'])
  })

  it('schedule: the service accepts the time and stores the same instant', async () => {
    // One hour ahead, written with a +02:00 offset as a browser or an API caller may send it.
    const instant = new Date(Date.now() + 60 * 60_000)
    const withOffset = new Date(instant.getTime() + 2 * 60 * 60_000).toISOString().replace('Z', '+02:00')
    const request = new Request('http://localhost/', {
      method: 'POST',
      body: JSON.stringify({ scheduled_at: withOffset }),
    })

    const res = await schedule({ request, params: { id: '5' }, locals: { user: ADMIN, tenant: TENANT } } as never)

    expect(res.status).toBe(200)
    const update = statements.find((s) => s.text.includes("SET status = 'scheduled'"))
    expect(update?.values).toEqual([instant.toISOString(), 5])
    const audited = instant.toISOString().replace('T', ' ').replace('Z', '')
    expect(writeAuditEntry).toHaveBeenLastCalledWith(
      expect.objectContaining({ newValue: JSON.stringify({ newsletter_id: 5, scheduled_at: audited }) })
    )
  })

  it('schedule: a newsletter sent since the app read it is refused, and the answer says so', async () => {
    sentMeanwhile = true
    const request = new Request('http://localhost/', {
      method: 'POST',
      body: JSON.stringify({ scheduled_at: new Date(Date.now() + 60 * 60_000).toISOString() }),
    })

    const res = await schedule({ request, params: { id: '5' }, locals: { user: ADMIN, tenant: TENANT } } as never)

    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 409,
      body: { success: false, error: "Cannot schedule newsletter with status 'sent'", newsletter_status: 'sent' },
    })
    expect(writeAuditEntry).not.toHaveBeenCalled()
  })

  const takeBack = () => {
    const request = new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ scheduled_at: null }) })
    return schedule({ request, params: { id: '5' }, locals: { user: ADMIN, tenant: TENANT } } as never)
  }

  it('take back: the service makes the scheduled newsletter a draft', async () => {
    rowStatus = 'scheduled'

    const res = await takeBack()

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, data: { status: 'draft' } })
  })

  it('take back: a newsletter sent since the app read it is refused, and the answer says so', async () => {
    rowStatus = 'scheduled'
    sentMeanwhile = true

    const res = await takeBack()

    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 409,
      body: { success: false, error: "Cannot take back newsletter with status 'sent'", newsletter_status: 'sent' },
    })
    expect(writeAuditEntry).not.toHaveBeenCalled()
  })
})
