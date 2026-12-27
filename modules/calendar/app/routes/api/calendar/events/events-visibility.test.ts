// The calendar API answers with the events the person may see (lib/server/calendar/event-visibility.ts): the list,
// the single event, and the two writing methods, which answer "not found" for an event the person may not see.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'

const OPEN = '0f8fad5b-d9cb-469f-a165-70867728950e'
const CLOSED = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

const h = vi.hoisted(() => ({
  backend: {
    kind: 'inprocess' as const,
    listEvents: vi.fn(),
    getEvent: vi.fn(),
    createEvent: vi.fn(),
    updateEvent: vi.fn(),
    deleteEvent: vi.fn(),
  },
  listOrgUnits: vi.fn(),
  getOrgUnitIdsForUser: vi.fn(),
}))
vi.mock('$lib/server/calendar/backend/resolve', () => ({ resolveCalendarBackendOr503: () => h.backend }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: h.listOrgUnits,
  getOrgUnitIdsForUser: h.getOrgUnitIdsForUser,
}))

import { GET as list, POST } from './+server'
import { GET as read, PATCH, DELETE } from './[id]/+server'

function stored(id: string, committeeIds: string[], over: Record<string, unknown> = {}) {
  return {
    id,
    title: id,
    startAt: new Date('2026-11-02T17:00:00Z'),
    endAt: new Date('2026-11-02T18:00:00Z'),
    createdBy: 'kc-maker',
    isPublic: false,
    committeeIds,
    recurrence: null,
    readOnly: false,
    caldavUid: null,
    ...over,
  }
}
const EVENTS = [stored('closed', [CLOSED]), stored('open', [OPEN]), stored('none', [])]

function locals(id: string, roles: Role[], signedInSecondsAgo = 0) {
  const user = { id, roles, signInAt: Math.floor(Date.now() / 1000) - signedInSecondsAgo }
  return { user, auth: async () => ({ user }) }
}
const OUTSIDER = () => locals('kc-outsider', [Role.Guest, Role.Member], 86_400)

async function listed(who: ReturnType<typeof locals>): Promise<string[]> {
  const url = new URL('http://x/api/calendar/events?from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z')
  // @ts-expect-error partial RequestEvent
  const res = await list({ url, locals: who })
  return ((await res.json()) as { data: { id: string }[] }).data.map((e) => e.id)
}
async function answer(res: Response) {
  return { status: res.status, body: await res.json() }
}
async function one(id: string, who: ReturnType<typeof locals>) {
  // @ts-expect-error partial RequestEvent
  return answer(await read({ params: { id }, locals: who }))
}
async function patch(id: string, who: ReturnType<typeof locals>, body = '{"title":"x"}') {
  const request = new Request(`http://x/api/calendar/events/${id}`, { method: 'PATCH', body })
  // @ts-expect-error partial RequestEvent
  return answer(await PATCH({ params: { id }, request, locals: who }))
}
async function del(id: string, who: ReturnType<typeof locals>) {
  // @ts-expect-error partial RequestEvent
  return answer(await DELETE({ params: { id }, locals: who }))
}

const NOT_FOUND = { status: 404, body: { success: false, error: 'Not found' } }

beforeEach(() => {
  for (const fn of Object.values(h.backend)) if (typeof fn === 'function') fn.mockReset()
  h.backend.listEvents.mockResolvedValue(EVENTS)
  h.backend.getEvent.mockImplementation(async (id: string) => EVENTS.find((e) => e.id === id) ?? null)
  h.listOrgUnits.mockReset().mockResolvedValue([
    { id: OPEN, visibility: 'all_members' },
    { id: CLOSED, visibility: 'committee_only' },
  ])
  h.getOrgUnitIdsForUser.mockReset().mockResolvedValue([])
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/calendar/events', () => {
  it('leaves out the events of a closed committee for somebody outside it', async () => {
    expect(await listed(OUTSIDER())).toEqual(['open', 'none'])
  })

  it('lists them for a person on the roster and for an administrator', async () => {
    h.getOrgUnitIdsForUser.mockResolvedValue([CLOSED])
    expect(await listed(locals('kc-member', [Role.Member]))).toEqual(['closed', 'open', 'none'])
    h.getOrgUnitIdsForUser.mockResolvedValue([])
    expect(await listed(locals('kc-admin', [Role.CouncilAdmin]))).toEqual(['closed', 'open', 'none'])
  })

  it('keeps the other events when the memberships cannot be read', async () => {
    h.getOrgUnitIdsForUser.mockRejectedValue(new Error('down'))
    expect(await listed(OUTSIDER())).toEqual(['open', 'none'])
  })

  it('leaves out every occurrence of a series of a closed committee', async () => {
    h.backend.listEvents.mockResolvedValue([
      stored('series', [CLOSED], { recurrence: { frequency: 'weekly', interval: 1, until: null, count: null, byday: null, exceptions: null } }),
    ])
    expect(await listed(OUTSIDER())).toEqual([])
  })
})

describe('GET /api/calendar/events/[id]', () => {
  it('answers an event the person may not see exactly like an unknown id', async () => {
    expect(await one('closed', OUTSIDER())).toEqual(await one('no-such-event', OUTSIDER()))
    expect(await one('closed', OUTSIDER())).toEqual(NOT_FOUND)
  })

  it('answers the event to a person on the roster', async () => {
    h.getOrgUnitIdsForUser.mockResolvedValue([CLOSED])
    expect((await one('closed', OUTSIDER())).status).toBe(200)
  })
})

describe('PATCH and DELETE /api/calendar/events/[id]', () => {
  it('answer "not found" for an event the person may not see, and change nothing', async () => {
    expect(await patch('closed', OUTSIDER())).toEqual(NOT_FOUND)
    expect(await patch('closed', OUTSIDER(), 'not json')).toEqual(NOT_FOUND)
    // the sign-in is a day old: "not found" comes before the question to sign in again
    expect(await del('closed', OUTSIDER())).toEqual(NOT_FOUND)
    expect(h.backend.updateEvent).not.toHaveBeenCalled()
    expect(h.backend.deleteEvent).not.toHaveBeenCalled()
  })

  it('answer "not found" for a read-only event the person may not see', async () => {
    h.backend.getEvent.mockResolvedValue(stored('closed', [CLOSED], { readOnly: true }))
    expect(await patch('closed', OUTSIDER())).toEqual(NOT_FOUND)
    expect(await del('closed', OUTSIDER())).toEqual(NOT_FOUND)
  })

  it('still answer "forbidden" for an event the person sees but may not change', async () => {
    expect((await patch('open', OUTSIDER())).status).toBe(403)
    expect((await del('open', OUTSIDER())).status).toBe(403)
  })

  it('read the memberships once', async () => {
    await patch('closed', OUTSIDER())
    expect(h.getOrgUnitIdsForUser).toHaveBeenCalledTimes(1)
    await del('closed', OUTSIDER())
    expect(h.getOrgUnitIdsForUser).toHaveBeenCalledTimes(2)
  })
})

describe('while the committees or the memberships cannot be read', () => {
  const UNAVAILABLE = {
    status: 503,
    body: { success: false, error: 'Dieser Termin lässt sich gerade nicht prüfen. Bitte versuche es gleich noch einmal.' },
  }
  const OWN = () => locals('kc-maker', [Role.Guest, Role.Member])
  const noRosters = () => h.getOrgUnitIdsForUser.mockRejectedValue(new Error('down'))
  const noCommittees = () => h.listOrgUnits.mockRejectedValue(new Error('down'))

  async function listAnswer(who: ReturnType<typeof locals>) {
    const url = new URL('http://x/api/calendar/events?from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z')
    // @ts-expect-error partial RequestEvent
    const body = (await (await list({ url, locals: who })).json()) as { data: { id: string }[]; partial?: boolean }
    return { ids: body.data.map((e) => e.id), partial: body.partial }
  }

  it.each([
    ['memberships', noRosters, ['open', 'none']],
    ['committees', noCommittees, ['none']],
  ])('the list says that dates may be missing: %s', async (_what, fail, ids) => {
    fail()
    expect(await listAnswer(OUTSIDER())).toEqual({ ids, partial: true })
  })

  // The flag says that a look-up failed. It does not depend on which events the window holds.
  it.each([
    ['memberships', noRosters],
    ['committees', noCommittees],
  ])('the list answers the same whether or not the window holds a closed date: %s', async (_what, fail) => {
    fail()
    for (const others of [[], [stored('none', [])]]) {
      h.backend.listEvents.mockResolvedValue([stored('closed', [CLOSED]), ...others])
      const withIt = await listAnswer(OUTSIDER())
      h.backend.listEvents.mockResolvedValue(others)
      expect(await listAnswer(OUTSIDER())).toEqual(withIt)
      expect(withIt.partial).toBe(true)
    }
  })

  it('the list says nothing while both look-ups work', async () => {
    expect(await listAnswer(OUTSIDER())).toEqual({ ids: ['open', 'none'], partial: undefined })
  })

  it('the list makes each look-up once for a person outside, and none for an administrator', async () => {
    h.backend.listEvents.mockResolvedValue([])
    await listAnswer(OUTSIDER())
    expect(h.listOrgUnits).toHaveBeenCalledTimes(1)
    expect(h.getOrgUnitIdsForUser).toHaveBeenCalledTimes(1)
    noRosters()
    noCommittees()
    h.backend.listEvents.mockResolvedValue(EVENTS)
    const admin = locals('kc-admin', [Role.CouncilAdmin])
    expect(await listAnswer(admin)).toEqual({ ids: ['closed', 'open', 'none'], partial: undefined })
    expect(h.listOrgUnits).toHaveBeenCalledTimes(1)
    expect(h.getOrgUnitIdsForUser).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['memberships', 'closed', noRosters],
    ['committees', 'closed', noCommittees],
    ['committees', 'open', noCommittees],
  ])('one event answers "try again": %s cannot be read, %s event', async (_what, id, fail) => {
    fail()
    expect(await one(id, OUTSIDER())).toEqual(UNAVAILABLE)
  })

  it('one event that may be seen for another reason is answered as always', async () => {
    noCommittees()
    expect((await one('none', OUTSIDER())).status).toBe(200)
    expect((await one('closed', OWN())).status).toBe(200)
    h.listOrgUnits.mockResolvedValue([{ id: OPEN, visibility: 'all_members' }])
    noRosters()
    expect((await one('open', OUTSIDER())).status).toBe(200)
    h.backend.getEvent.mockResolvedValue(stored('closed', [CLOSED], { isPublic: true }))
    expect((await one('closed', OUTSIDER())).status).toBe(200)
  })

  it('an unknown id stays "not found"', async () => {
    noRosters()
    noCommittees()
    expect(await one('no-such-event', OUTSIDER())).toEqual(NOT_FOUND)
    expect(await patch('no-such-event', OUTSIDER())).toEqual(NOT_FOUND)
    expect(await del('no-such-event', OUTSIDER())).toEqual(NOT_FOUND)
  })

  it('PATCH and DELETE treat an event the person may see for another reason (own) as always while only the committee list cannot be read', async () => {
    noCommittees()
    h.backend.updateEvent.mockResolvedValue(stored('closed', [CLOSED]))
    h.backend.deleteEvent.mockResolvedValue(null)
    expect((await patch('closed', OWN())).status).toBe(200)
    expect((await del('closed', OWN())).status).toBe(200)
    expect(h.backend.updateEvent).toHaveBeenCalledWith('closed', expect.objectContaining({ title: 'x' }))
    expect(h.backend.deleteEvent).toHaveBeenCalledWith('closed')
  })

  it.each([
    ['memberships', noRosters],
    ['committees', noCommittees],
  ])('PATCH and DELETE answer "try again" and change nothing: %s', async (_what, fail) => {
    fail()
    expect(await patch('closed', OUTSIDER())).toEqual(UNAVAILABLE)
    // the sign-in is a day old: "try again" comes before the question to sign in again
    expect(await del('closed', OUTSIDER())).toEqual(UNAVAILABLE)
    expect(h.backend.updateEvent).not.toHaveBeenCalled()
    expect(h.backend.deleteEvent).not.toHaveBeenCalled()
  })
})

// An election's dates, entered by the election automation, are everybody's to see and nobody's to change.
describe("an election's date of a closed committee", () => {
  const ELECTION = stored('election', [CLOSED], { source: 'helios', readOnly: true })
  const READ_ONLY = { status: 403, body: { success: false, error: 'Event is read-only (automation source)' } }
  const FAILING: [string, () => void][] = [
    ['nothing', () => {}],
    ['memberships', () => h.getOrgUnitIdsForUser.mockRejectedValue(new Error('down'))],
    ['committees', () => h.listOrgUnits.mockRejectedValue(new Error('down'))],
  ]

  beforeEach(() => {
    h.backend.listEvents.mockResolvedValue([ELECTION, stored('closed', [CLOSED])])
    h.backend.getEvent.mockResolvedValue(ELECTION)
  })

  it.each(FAILING)('is listed and read by somebody outside the committee, also while this cannot be read: %s', async (_what, fail) => {
    fail()
    expect(await listed(OUTSIDER())).toEqual(['election'])
    expect(await listed(locals('kc-guest', [Role.Guest]))).toEqual(['election'])
    expect((await one('election', locals('kc-guest', [Role.Guest]))).status).toBe(200)
  })

  it.each(FAILING)('PATCH and DELETE answer "read-only", not "not found", and change nothing; failing: %s', async (_what, fail) => {
    fail()
    for (const who of [OUTSIDER(), locals('kc-admin', [Role.CouncilAdmin])]) {
      expect(await patch('election', who)).toEqual(READ_ONLY)
      expect(await del('election', who)).toEqual(READ_ONLY)
    }
    expect(h.backend.updateEvent).not.toHaveBeenCalled()
    expect(h.backend.deleteEvent).not.toHaveBeenCalled()
  })
})

// Only the election automation enters a date with the source 'helios': a request body cannot set the source.
describe('the source of a date made or changed over the API', () => {
  const BODY = {
    title: 'Wahl — Abstimmung beginnt',
    startAt: '2026-11-02T17:00:00.000Z',
    endAt: '2026-11-02T18:00:00.000Z',
    source: 'helios',
    externalId: 'from-the-body',
    createdBy: 'kc-somebody-else',
  }

  it('POST enters a manual date of the caller, whatever the body says', async () => {
    h.backend.createEvent.mockResolvedValue(stored('new', []))
    const request = new Request('http://x/api/calendar/events', { method: 'POST', body: JSON.stringify(BODY) })
    // @ts-expect-error partial RequestEvent
    expect((await POST({ request, locals: OUTSIDER() })).status).toBe(201)
    expect(h.backend.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'manual', externalId: null, createdBy: 'kc-outsider' }),
    )
  })

  it('PATCH passes no source on to the store', async () => {
    h.backend.getEvent.mockResolvedValue(stored('none', [], { source: 'manual' }))
    h.backend.updateEvent.mockResolvedValue(stored('none', []))
    expect((await patch('none', locals('kc-maker', [Role.Member]), JSON.stringify(BODY))).status).toBe(200)
    const [, changes] = h.backend.updateEvent.mock.calls[0]!
    expect(changes).toMatchObject({ title: BODY.title })
    expect(changes).not.toHaveProperty('source')
    expect(changes).not.toHaveProperty('externalId')
    expect(changes).not.toHaveProperty('createdBy')
  })
})
