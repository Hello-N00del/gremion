import { describe, test, expect, vi, beforeEach } from 'vitest'
import { Role } from '$lib/auth'
import {
  registerDataProvider,
  _resetRuntimeRegistryForTests,
  type UpcomingEventRow,
} from '$lib/server/modules/runtime-registry'

// A calendar that cannot be read is not an empty one: the upcoming-events card then says that dates may be
// missing. A calendar that is switched off for the customer shows nothing, and nothing is missing from it.
const h = vi.hoisted(() => ({ calendarOn: true, configFails: false }))
vi.mock('$lib/server/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/config')>()),
  readConfig: () => {
    if (h.configFails) throw new Error('no config')
    return { modules: { calendar: h.calendarOn } }
  },
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnitIdsForUser: async () => [] as readonly string[],
  getOrgUnitIdsWithOfficesForUser: async () => [] as readonly string[],
}))

import { load } from './+page.server'

function eventStub(): Parameters<typeof load>[0] {
  return {
    locals: {
      auth: async () => ({
        user: { id: 'u1', name: 'Vera Vorstand', email: 'v@example.com', roles: [Role.Member], groups: ['mitglied'] },
        expires: '2099-01-01T00:00:00.000Z',
      }),
      user: { id: 'u1', roles: [Role.Member] },
    },
    fetch: async () => ({ ok: true, json: async () => ({ data: [] }) }),
    parent: async () => ({}),
  } as unknown as Parameters<typeof load>[0]
}

const tomorrow = (): UpcomingEventRow => ({
  id: 'ev',
  startAt: new Date(Date.now() + 86_400_000),
  title: 'ev',
  location: null,
  committeeIds: [],
})

beforeEach(() => {
  h.calendarOn = true
  h.configFails = false
  _resetRuntimeRegistryForTests()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('dashboard load: a calendar that cannot be read', () => {
  test('says that dates may be missing when the calendar provider rejects', async () => {
    registerDataProvider('calendar:upcoming-events', async () => {
      throw new Error('down')
    })
    expect(await load(eventStub())).toMatchObject({ upcomingEvents: [], weekEvents: [], eventsPartial: true })
  })

  test.each([
    ['28P01', '28P01'],
    ['marker is no code', 'UNKNOWN'],
  ])('logs the class and a short code, never the message: code %s', async (code, logged) => {
    registerDataProvider('calendar:upcoming-events', async () => {
      throw Object.assign(new TypeError('marker: the message of the error'), { code })
    })
    vi.mocked(console.error).mockClear()
    await load(eventStub())
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      '[dashboard] the upcoming events could not be read:',
      'TypeError',
      logged,
    )
  })

  test('shows nothing, and no note, for a calendar that is switched off, which is not asked', async () => {
    const provider = vi.fn(async () => {
      throw new Error('tenant_not_provisioned')
    })
    registerDataProvider('calendar:upcoming-events', provider)
    h.calendarOn = false
    expect(await load(eventStub())).toMatchObject({ upcomingEvents: [], eventsPartial: false })
    registerDataProvider('calendar:upcoming-events', async () => [tomorrow()])
    expect(await load(eventStub())).toMatchObject({ upcomingEvents: [], eventsPartial: false })
    expect(provider).not.toHaveBeenCalled()
  })

  test('says that dates may be missing when it cannot be told whether the calendar is on', async () => {
    const provider = vi.fn(async () => [tomorrow()])
    registerDataProvider('calendar:upcoming-events', provider)
    h.configFails = true
    expect(await load(eventStub())).toMatchObject({ upcomingEvents: [], eventsPartial: true })
    expect(provider).not.toHaveBeenCalled()
  })

  test('says nothing in an install without the calendar module', async () => {
    expect(await load(eventStub())).toMatchObject({ upcomingEvents: [], eventsPartial: false })
  })
})
