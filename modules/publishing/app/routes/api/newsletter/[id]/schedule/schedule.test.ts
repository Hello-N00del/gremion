// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Security sweep: scheduling a newsletter is a deferred send-now. The scheduler
// dispatches any row with scheduled_at <= now(), so this route must carry the same
// gate as send-now (ITAdmin/CouncilAdmin), refuse past/near-past times and failed
// newsletters, and leave an audit_log trail.

const { mockResolveBackend, mockWriteAudit } = vi.hoisted(() => ({
  mockResolveBackend: vi.fn(),
  mockWriteAudit: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('$lib/server/newsletter/backend/resolve', () => ({
  resolveNewsletterBackendOr503: mockResolveBackend,
}))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: mockWriteAudit }))

import { POST } from './+server'
import { Role } from '$lib/auth'
import { NewsletterServiceError } from '$lib/server/newsletter/backend/service-client'

const backend = {
  getNewsletter: vi.fn(),
  updateNewsletter: vi.fn(),
  recordNewsletterAudit: vi.fn().mockResolvedValue(undefined),
}

function call(roles: string[], scheduled_at: string | null, id = '7') {
  return POST({
    request: new Request('http://x/', { method: 'POST', body: JSON.stringify({ scheduled_at }) }),
    params: { id },
    locals: { user: { id: 'u1', roles } },
  } as never) as Promise<Response>
}
const future = (min: number) => new Date(Date.now() + min * 60_000).toISOString()

beforeEach(() => {
  vi.clearAllMocks()
  mockResolveBackend.mockReturnValue(backend)
  backend.getNewsletter.mockResolvedValue({ id: 7, status: 'draft' })
  backend.updateNewsletter.mockResolvedValue(undefined)
})

describe('newsletter schedule route', () => {
  it('rejects Finance-only users (needs ITAdmin/CouncilAdmin like send-now)', async () => {
    const res = await call([Role.Finance], future(60))
    expect(res.status).toBe(403)
    expect(backend.updateNewsletter).not.toHaveBeenCalled()
  })

  it('allows ITAdmin and CouncilAdmin', async () => {
    expect((await call([Role.ITAdmin], future(60))).status).toBe(200)
    expect((await call([Role.CouncilAdmin], future(60))).status).toBe(200)
  })

  it('rejects past scheduled_at', async () => {
    const res = await call([Role.ITAdmin], new Date(Date.now() - 3600_000).toISOString())
    expect(res.status).toBe(400)
    expect(backend.updateNewsletter).not.toHaveBeenCalled()
  })

  it('rejects scheduled_at inside the 5 minute margin', async () => {
    const res = await call([Role.ITAdmin], future(1))
    expect(res.status).toBe(400)
  })

  it('refuses failed newsletters', async () => {
    backend.getNewsletter.mockResolvedValue({ id: 7, status: 'failed' })
    const res = await call([Role.ITAdmin], future(60))
    expect(res.status).toBe(409)
    expect(backend.updateNewsletter).not.toHaveBeenCalled()
  })

  it('the service refuses a newsletter sent since it was read: 409 with its status now, nothing audited', async () => {
    backend.getNewsletter.mockResolvedValueOnce({ id: 7, status: 'draft' }).mockResolvedValue({ id: 7, status: 'sent' })
    backend.updateNewsletter.mockRejectedValue(new NewsletterServiceError(409, 'newsletter already sending or sent'))

    const res = await call([Role.ITAdmin], future(60))

    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 409,
      body: { success: false, error: "Cannot schedule newsletter with status 'sent'", newsletter_status: 'sent' },
    })
    expect(mockWriteAudit).not.toHaveBeenCalled()
  })

  it('moves a scheduled newsletter to another time', async () => {
    backend.getNewsletter.mockResolvedValue({ id: 7, status: 'scheduled' })
    const when = future(90)

    const res = await call([Role.CouncilAdmin], when)

    expect(res.status).toBe(200)
    expect(backend.updateNewsletter).toHaveBeenCalledWith(7, { status: 'scheduled', scheduled_at: when })
  })

  it('writes an audit_log entry on schedule', async () => {
    const res = await call([Role.ITAdmin], future(60))
    expect(res.status).toBe(200)
    expect(mockWriteAudit).toHaveBeenCalledTimes(1)
    expect(mockWriteAudit.mock.calls[0]![0]).toMatchObject({ userId: 'u1', field: 'newsletter_scheduled' })
  })
})

describe('newsletter schedule route: back to a draft (scheduled_at null)', () => {
  beforeEach(() => {
    backend.getNewsletter.mockResolvedValue({ id: 7, status: 'scheduled' })
  })

  it('takes a scheduled newsletter back and writes an audit_log entry', async () => {
    const res = await call([Role.ITAdmin], null)

    expect(res.status).toBe(200)
    expect(backend.updateNewsletter).toHaveBeenCalledWith(7, { status: 'draft' })
    expect(mockWriteAudit.mock.calls[0]![0]).toMatchObject({
      userId: 'u1',
      field: 'newsletter_unscheduled',
      newValue: JSON.stringify({ newsletter_id: 7 }),
    })
  })

  it('asks for the same rights as scheduling', async () => {
    expect((await call([Role.Finance], null)).status).toBe(403)
    expect(backend.updateNewsletter).not.toHaveBeenCalled()
    expect((await call([Role.CouncilAdmin], null)).status).toBe(200)
  })

  it.each(['sending', 'sent', 'failed'])('says that it is too late for one that is %s', async (status) => {
    backend.getNewsletter.mockResolvedValue({ id: 7, status })

    const res = await call([Role.ITAdmin], null)

    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 409,
      body: { success: false, error: `Cannot take back newsletter with status '${status}'`, newsletter_status: status },
    })
    expect(backend.updateNewsletter).not.toHaveBeenCalled()
    expect(mockWriteAudit).not.toHaveBeenCalled()
  })

  it('sending began while the request ran: too late, with the status now, nothing audited', async () => {
    backend.getNewsletter
      .mockResolvedValueOnce({ id: 7, status: 'scheduled' })
      .mockResolvedValue({ id: 7, status: 'sending' })
    backend.updateNewsletter.mockRejectedValue(new NewsletterServiceError(409, 'newsletter is not scheduled'))

    const res = await call([Role.ITAdmin], null)

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ success: false, newsletter_status: 'sending' })
    expect(mockWriteAudit).not.toHaveBeenCalled()
  })

  it.each([
    ['before', false],
    ['while', true],
  ])('a draft already (taken back %s this request ran) is a success, with no second entry', async (_when, meanwhile) => {
    backend.getNewsletter.mockResolvedValue({ id: 7, status: 'draft' })
    if (meanwhile) {
      backend.getNewsletter.mockResolvedValueOnce({ id: 7, status: 'scheduled' })
      backend.updateNewsletter.mockRejectedValue(new NewsletterServiceError(409, 'newsletter is not scheduled'))
    }

    const res = await call([Role.ITAdmin], null)

    expect(res.status).toBe(200)
    expect(mockWriteAudit).not.toHaveBeenCalled()
  })
})
