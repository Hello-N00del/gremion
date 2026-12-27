// The invite page and the .ics it offers exist for an event the person may see, and otherwise answer like an
// unknown id.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'

const CLOSED = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

const h = vi.hoisted(() => ({ getEvent: vi.fn(), listOrgUnits: vi.fn(), getOrgUnitIdsForUser: vi.fn() }))
vi.mock('$lib/server/calendar/backend/resolve', () => ({ resolveCalendarBackendForPage: () => ({ getEvent: h.getEvent }) }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: h.listOrgUnits,
  getOrgUnitIdsForUser: h.getOrgUnitIdsForUser,
}))

import { load } from './+page.server'

const event = {
  id: 'ev',
  title: 'Klausur',
  description: null,
  location: null,
  startAt: new Date('2026-11-02T17:00:00Z'),
  endAt: new Date('2026-11-02T18:00:00Z'),
  allDay: false,
  createdBy: 'kc-maker',
  isPublic: false,
  committeeIds: [CLOSED],
  caldavUid: null,
  recurrence: null,
}

async function open(uid: string) {
  const user = { id: 'kc-viewer', roles: [Role.Member] }
  try {
    // @ts-expect-error partial PageServerLoadEvent
    return { page: (await load({ params: { uid }, locals: { auth: async () => ({ user }) } })) as { event: { icsData: string } } }
  } catch (e) {
    const { status, body } = e as { status: number; body: unknown }
    return { status, body }
  }
}

beforeEach(() => {
  h.getEvent.mockReset().mockImplementation(async (uid: string) => (uid === 'ev' ? event : null))
  h.listOrgUnits.mockReset().mockResolvedValue([{ id: CLOSED, visibility: 'committee_only' }])
  h.getOrgUnitIdsForUser.mockReset().mockResolvedValue([])
})

describe('/calendar/invite/[uid]', () => {
  it('answers an event the person may not see exactly like an unknown one', async () => {
    const refused = await open('ev')
    expect(refused).toEqual(await open('no-such-event'))
    expect(refused.status).toBe(404)
  })

  it.each([
    ['memberships', () => h.getOrgUnitIdsForUser.mockRejectedValue(new Error('down'))],
    ['committees', () => h.listOrgUnits.mockRejectedValue(new Error('down'))],
  ])('answers "try again", without page or .ics, when the %s cannot be read', async (_what, fail) => {
    fail()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await open('ev')).toEqual({
      status: 503,
      body: { message: 'Dieser Termin lässt sich gerade nicht prüfen. Bitte versuche es gleich noch einmal.' },
    })
    expect((await open('no-such-event')).status).toBe(404)
  })

  it('gives everybody signed in the page and the .ics of a date an election entered, also while nothing can be checked', async () => {
    h.getEvent.mockResolvedValue({ ...event, source: 'helios' })
    h.listOrgUnits.mockRejectedValue(new Error('down'))
    h.getOrgUnitIdsForUser.mockRejectedValue(new Error('down'))
    expect((await open('ev')).page?.event.icsData).toContain('SUMMARY:Klausur')
  })

  it('gives a person on the roster the page and the .ics', async () => {
    h.getOrgUnitIdsForUser.mockResolvedValue([CLOSED])
    expect((await open('ev')).page?.event.icsData).toContain('SUMMARY:Klausur')
  })
})
