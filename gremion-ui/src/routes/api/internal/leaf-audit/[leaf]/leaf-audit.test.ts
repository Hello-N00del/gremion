// @vitest-environment node
// The handler of the three audit intake paths: it checks its own service's secret again, needs a customer, and hands
// the body to the intake, whose status it answers with.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const take = vi.hoisted(() => vi.fn())
vi.mock('$lib/server/events/leaf-audit', () => ({ takeLeafAuditRow: take }))

const { POST } = await import('./+server')

const SECRETS = {
  INTERNAL_CALENDAR_SECRET: 'calendar-secret-32-bytes-of-padxxx',
  INTERNAL_CONTENT_SECRET: 'content-secret-32-bytes-of-padxxxx',
  INTERNAL_NEWSLETTER_SECRET: 'newsletter-secret-32-bytes-of-padxx',
}
const OWN = [
  ['calendar', 'INTERNAL_CALENDAR_SECRET'],
  ['content', 'INTERNAL_CONTENT_SECRET'],
  ['newsletter', 'INTERNAL_NEWSLETTER_SECRET'],
] as const
const CUSTOMER = '11111111-2222-4333-8444-555555555555'
const saved = Object.keys(SECRETS).map((name) => [name, process.env[name]] as const)

function call(leaf: string, secret: string | null, opts: { body?: string; customer?: boolean } = {}) {
  const request = new Request(`http://localhost/api/internal/leaf-audit/${leaf}`, {
    method: 'POST',
    headers: secret === null ? {} : { 'x-internal-auth': secret },
    body: opts.body ?? '{"id":"row"}',
  })
  const locals = opts.customer === false ? {} : { tenant: { id: CUSTOMER } }
  return POST({ params: { leaf }, request, locals } as never) as Promise<Response>
}

beforeEach(() => {
  Object.assign(process.env, SECRETS)
  take.mockReset().mockResolvedValue(200)
})
afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

describe('POST /api/internal/leaf-audit/<service>', () => {
  it.each(OWN)('%s: hands the body to the intake of the resolved customer and answers its status', async (leaf, name) => {
    for (const status of [200, 422, 503]) {
      take.mockResolvedValue(status)
      const res = await call(leaf, SECRETS[name])
      expect(res.status).toBe(status)
      expect(((await res.json()) as { success: boolean }).success).toBe(status === 200)
    }
    expect(take).toHaveBeenLastCalledWith(leaf, CUSTOMER, { id: 'row' })
  })

  it.each(OWN)('%s: refuses every other secret with 401', async (leaf, own) => {
    const others = Object.entries(SECRETS).flatMap(([name, value]) => (name === own ? [] : [value]))
    for (const secret of [null, '', 'wrong', `${SECRETS[own]}x`, ...others]) {
      expect((await call(leaf, secret)).status, String(secret)).toBe(401)
    }
    delete process.env[own]
    expect((await call(leaf, SECRETS[own])).status).toBe(401)
    expect(take).not.toHaveBeenCalled()
  })

  it('knows no other service', async () => {
    for (const leaf of ['board', 'constructor', 'calendar.old']) {
      expect((await call(leaf, SECRETS.INTERNAL_CALENDAR_SECRET)).status, leaf).toBe(404)
    }
    expect(take).not.toHaveBeenCalled()
  })

  it('answers 404 to a call that names no customer', async () => {
    expect((await call('calendar', SECRETS.INTERNAL_CALENDAR_SECRET, { customer: false })).status).toBe(404)
    expect(take).not.toHaveBeenCalled()
  })

  it('passes a body that is not JSON on as nothing, whatever it is declared as', async () => {
    take.mockResolvedValue(422)
    expect((await call('calendar', SECRETS.INTERNAL_CALENDAR_SECRET, { body: 'not json' })).status).toBe(422)
    expect(take).toHaveBeenLastCalledWith('calendar', CUSTOMER, null)
  })
})
