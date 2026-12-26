// @vitest-environment node
// What the calendar, content and newsletter services send is what these addresses take: the request their sender
// builds (@gremion/ports) goes through the callback trust, this handler and the intake. No database: a row of an
// unknown type is refused only after its path, secret, headers and body have been accepted.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { httpAuditPublisher, type AuditLeaf } from '@gremion/ports/http-audit-publisher'
import { leafCallbackClaim } from '$lib/server/tenant/leaf-trust'
import { POST } from './+server'

const SECRETS = {
  calendar: ['INTERNAL_CALENDAR_SECRET', 'calendar-secret-32-bytes-of-padxxx'],
  content: ['INTERNAL_CONTENT_SECRET', 'content-secret-32-bytes-of-padxxxx'],
  newsletter: ['INTERNAL_NEWSLETTER_SECRET', 'newsletter-secret-32-bytes-of-padxx'],
} as const
const CUSTOMER = '01920000-0000-7000-8000-0000000000a1'
const ROW = '3f0c8a52-7d1e-4b8a-9c55-0a1b2c3d4e5f'
const saved = Object.values(SECRETS).map(([name]) => [name, process.env[name]] as const)

let warned: string[]
beforeEach(() => {
  for (const [name, value] of Object.values(SECRETS)) process.env[name] = value
  warned = []
  vi.spyOn(console, 'warn').mockImplementation((line: unknown) => void warned.push(String(line)))
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

describe.each(Object.keys(SECRETS) as AuditLeaf[])('the sender of the %s service', (leaf) => {
  it('is accepted for its customer and its row is read by the intake', async () => {
    const claims: unknown[] = []
    const send = httpAuditPublisher({
      leaf,
      baseUrl: 'http://app.test:3000',
      secret: SECRETS[leaf][1],
      fetchImpl: (async (url: string, init: RequestInit) => {
        const request = new Request(url, init)
        claims.push(leafCallbackClaim(new URL(url).pathname, request.headers)?.tenantId)
        return POST({ params: { leaf }, request, locals: { tenant: { id: CUSTOMER } } } as never)
      }) as typeof fetch,
    })

    const answer = await send(
      CUSTOMER,
      { id: ROW, event_type: 'no.such.type', created_at: new Date(), payload: { actor: ROW } },
      5000,
    )

    expect(claims).toEqual([CUSTOMER])
    expect(answer).toEqual({ delivery: 'refused', status: '422' })
    expect(warned).toContain(`[leaf-audit] ${leaf}: row ${ROW} was refused, its type is unknown`)
  })
})
