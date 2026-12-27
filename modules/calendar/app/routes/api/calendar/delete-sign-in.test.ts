// Deleting another person's event, deleting an event type and replacing the events of a set of minutes ask for
// a recent sign-in. An own event and the internal caller, which has no user, are not asked.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'

const { backend, internal } = vi.hoisted(() => ({
  backend: {
    getEvent: vi.fn(),
    deleteEvent: vi.fn(),
    deleteEventType: vi.fn(),
    deleteEventsByExternalId: vi.fn(),
    listEventTypes: vi.fn(),
    createEvent: vi.fn(),
  },
  internal: vi.fn(),
}))

vi.mock('$lib/server/calendar/backend/resolve', () => ({ resolveCalendarBackendOr503: () => backend }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnitIdsForUser: async () => [] }))
vi.mock('$lib/server/internal-fetch', () => ({ isInternalBearerRequest: internal }))

const events = await import('./events/[id]/+server')
const types = await import('./event-types/[id]/+server')
const confirm = await import('./automations/minutes/confirm/+server')

const now = () => Math.floor(Date.now() / 1000)
const locals = (signInAt: number) => {
  const user = { id: 'u-admin', roles: [Role.CouncilAdmin], loa: 1, authTime: 0, signInAt }
  return { user, auth: async () => ({ user }) }
}
const stale = () => locals(now() - 3600)
const fresh = () => locals(now() - 5)

async function refused(res: Response) {
  expect(res.status).toBe(403)
  expect(((await res.json()) as { code: string }).code).toBe('SIGN_IN_AGAIN')
}

beforeEach(() => {
  vi.clearAllMocks()
  internal.mockReturnValue(false)
  backend.deleteEvent.mockResolvedValue(null)
  backend.listEventTypes.mockResolvedValue([])
  backend.createEvent.mockResolvedValue({ id: 'e-new' })
})

const delEvent = (who: object) => events.DELETE({ params: { id: 'ev-1' }, locals: who } as never)
const createdBy = (id: string) => backend.getEvent.mockResolvedValue({ createdBy: id, committeeIds: [], readOnly: false })

describe('deleting an event', () => {
  it("asks to sign in again for another person's event, and deletes nothing", async () => {
    createdBy('u-other')
    await refused(await delEvent(stale()))
    expect(backend.deleteEvent).not.toHaveBeenCalled()
  })

  it("deletes another person's event right after a sign-in", async () => {
    createdBy('u-other')
    expect((await delEvent(fresh())).status).toBe(200)
    expect(backend.deleteEvent).toHaveBeenCalledWith('ev-1')
  })

  it('never asks for an own event', async () => {
    createdBy('u-admin')
    expect((await delEvent(stale())).status).toBe(200)
    expect(backend.deleteEvent).toHaveBeenCalledWith('ev-1')
  })
})

describe('deleting an event type', () => {
  const del = (who: object) => types.DELETE({ params: { id: 't1' }, locals: who } as never)

  it('asks to sign in again when the sign-in is old, and deletes nothing', async () => {
    await refused(await del(stale()))
    expect(backend.deleteEventType).not.toHaveBeenCalled()
  })

  it('goes ahead right after a sign-in', async () => {
    expect((await del(fresh())).status).toBe(200)
    expect(backend.deleteEventType).toHaveBeenCalledWith('t1')
  })
})

describe('confirming the events of a set of minutes', () => {
  const post = (who: object, extra: object = {}) =>
    confirm.POST({
      request: new Request('http://x', {
        method: 'POST',
        body: JSON.stringify({ minutesId: 'm1', events: [{ title: 'Sitzung', startAt: '2027-01-05T10:00:00.000Z' }], ...extra }),
      }),
      locals: who,
    } as never)

  it('asks a signed-in person to sign in again, and replaces nothing', async () => {
    await refused(await post(stale()))
    expect(backend.deleteEventsByExternalId).not.toHaveBeenCalled()
    expect(backend.createEvent).not.toHaveBeenCalled()
  })

  it('goes ahead right after a sign-in', async () => {
    expect((await post(fresh())).status).toBe(201)
    expect(backend.deleteEventsByExternalId).toHaveBeenCalledWith('minutes', 'm1')
  })

  it('does not ask the internal caller, which has no user', async () => {
    internal.mockReturnValue(true)
    const res = await post({ auth: async () => null }, { createdBy: 'u-9' })
    expect(res.status).toBe(201)
    expect(backend.deleteEventsByExternalId).toHaveBeenCalledWith('minutes', 'm1')
  })
})
