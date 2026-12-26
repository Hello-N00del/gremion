// @vitest-environment node
// What the app answers when the newsletter service is late, or cannot be read a second time. The routes run with
// the real service client; only the network and its clock are made up.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { __resetRateLimits } from '$lib/server/rate-limit'
import { Role } from '$lib/auth'

const writeAuditEntry = vi.hoisted(() => vi.fn())
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClient: () => ({ getGroupMembers: vi.fn() }) }))
vi.mock('$lib/server/tenant/context', () => ({
  currentTenantId: () => 'tenant-uuid-test',
  getTenant: () => ({ id: 'tenant-uuid-test', slug: 'test-tenant' }),
}))

import { POST as sendNow } from './[id]/send-now/+server'
import { POST as schedule } from './[id]/schedule/+server'

/** One answer of the service: a status and body, 'late' (nothing until the app gives up) or no connection. */
type Answer = { status: number; data?: unknown } | 'late' | 'no connection'

// "METHOD path" -> the answers in turn; the last one stays.
let service: Record<string, Answer[]>
let askedLate: () => void
let late: Promise<void>

const read = (status: string): Answer => ({ status: 200, data: { id: 5, title: 'T', status } })
const NEWSLETTER = 'GET /api/v1/newsletters/5'

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  __resetRateLimits()
  vi.stubEnv('NEWSLETTER_BACKEND', 'service')
  vi.stubEnv('NEWSLETTER_SERVICE_URL', 'http://newsletter.test:3001')
  vi.stubEnv('INTERNAL_NEWSLETTER_SECRET', 'test-secret')
  late = new Promise((resolve) => { askedLate = resolve })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const queue = service[`${init.method} ${new URL(url).pathname}`]
    const answer = queue && (queue.length > 1 ? queue.shift() : queue[0])
    if (!answer) throw new Error(`no answer made up for ${init.method} ${url}`)
    if (answer === 'no connection') throw new TypeError('fetch failed')
    if (answer === 'late') {
      askedLate()
      return new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
    }
    return Response.json({ success: answer.status < 400, data: answer.data }, { status: answer.status })
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const locals = { user: { id: 'u1', roles: [Role.ITAdmin] } }
const later = () => new Date(Date.now() + 3_600_000).toISOString()

const scheduling = (scheduled_at: string | null) =>
  schedule({
    request: new Request('http://x/', { method: 'POST', body: JSON.stringify({ scheduled_at }) }),
    params: { id: '5' },
    locals,
  } as never) as Promise<Response>

const CHANGES = [
  {
    change: 'send now',
    before: 'draft',
    asks: 'POST /api/v1/newsletters/5/send',
    run: () => sendNow({ params: { id: '5' }, locals } as never) as Promise<Response>,
  },
  { change: 'schedule', before: 'draft', asks: 'POST /api/v1/newsletters/5/schedule', run: () => scheduling(later()) },
  { change: 'take back', before: 'scheduled', asks: 'DELETE /api/v1/newsletters/5/schedule', run: () => scheduling(null) },
]

describe('a change the service answers too late', () => {
  it.each(CHANGES)('$change: the answer says that the outcome is not known', async ({ change, before, asks, run }) => {
    service = { [NEWSLETTER]: [read(before)], [asks]: ['late'] }

    const answer = run()
    await late
    await vi.advanceTimersByTimeAsync(5000)
    const res = await answer

    expect([res.status, await res.json()]).toStrictEqual([
      503,
      {
        success: false,
        error: 'The newsletter service did not answer in time: the outcome is not known. Read the newsletter again before repeating.',
        outcome_unknown: true,
      },
    ])
    expect(writeAuditEntry).not.toHaveBeenCalled()
    // once in the log, with what was asked for: nothing else records it
    expect(vi.mocked(console.error).mock.calls).toStrictEqual([
      ['[newsletter] the service did not answer in time, the outcome is not known', { action: change, id: 5, err: expect.any(Error) }],
    ])
  })

  it('a connection that fails says that the service is not available, as before', async () => {
    service = { [NEWSLETTER]: [read('draft')], 'POST /api/v1/newsletters/5/send': ['no connection'] }

    const res = await CHANGES[0]!.run()

    expect([res.status, await res.json()]).toStrictEqual([503, { success: false, error: 'Newsletter backend unavailable' }])
  })
})

describe('a change the service accepted, when the newsletter cannot be read again', () => {
  it.each(CHANGES.slice(1))('$change: it is still a success, and in the audit log', async ({ before, asks, run }) => {
    service = { [NEWSLETTER]: [read(before), { status: 500 }], [asks]: [{ status: 200 }] }

    const res = await run()

    expect([res.status, await res.json()]).toStrictEqual([200, { success: true, data: null }])
    expect(writeAuditEntry).toHaveBeenCalledOnce()
    expect(console.error).toHaveBeenCalledOnce()
  })
})

describe('a change the service refuses, when the newsletter cannot be read again', () => {
  it.each(CHANGES)('$change: the refusal stays a 409', async ({ before, asks, run }) => {
    service = { [NEWSLETTER]: [read(before), { status: 500 }], [asks]: [{ status: 409 }] }

    const res = await run()

    expect([res.status, (await res.json()).newsletter_status]).toStrictEqual([409, before])
    expect(writeAuditEntry).not.toHaveBeenCalled()
  })
})
