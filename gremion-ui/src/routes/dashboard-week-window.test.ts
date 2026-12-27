import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { Role } from '$lib/auth'
import {
  registerDataProvider,
  _resetRuntimeRegistryForTests,
  type UpcomingEventRow,
} from '$lib/server/modules/runtime-registry'

// The overview card "Deine Woche" listed an event 8 days ahead (17.12. on 09.12.): the loader fetches the next
// 30 days for the tiles and the featured meeting, and the card showed the first rows of that whole list. The card
// now gets its own list, cut at the Berlin midnight after the seventh day; the 30-day list, the counts and the
// featured meeting stay as they were.
vi.mock('$lib/server/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/config')>()),
  readConfig: () => ({ modules: { calendar: true } }),
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnitIdsForUser: async () => [] as readonly string[],
  getOrgUnitIdsWithOfficesForUser: async () => ['ou-vorstand'] as readonly string[],
}))

import { load } from './+page.server'

type LoadResult = {
  upcomingCount: number
  upcomingEvents: Array<{ id: string }>
  weekEvents: Array<{ id: string; mine: boolean }>
  nextMeeting: { id: string } | null
}

const NOW = new Date('2026-12-09T12:00:00Z') // 09.12.2026 13:00 in Berlin

function row(id: string, startAt: string, committeeIds: string[] = []): UpcomingEventRow {
  return { id, startAt: new Date(startAt), title: id, location: null, committeeIds }
}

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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  _resetRuntimeRegistryForTests()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('dashboard load: the week list', () => {
  test('asks the calendar for what the signed-in person may see', async () => {
    let asked: unknown
    registerDataProvider('calendar:upcoming-events', async (q) => {
      asked = q
      return []
    })
    await load(eventStub())
    expect(asked).toMatchObject({ viewer: { id: 'u1', roles: [Role.Member] } })
  })

  test('passes on that dates may be missing', async () => {
    let failed = false
    registerDataProvider('calendar:upcoming-events', async (q) => {
      if (failed) q.onViewerLookupFailed?.()
      return []
    })
    expect(await load(eventStub())).toMatchObject({ eventsPartial: false })
    failed = true
    expect(await load(eventStub())).toMatchObject({ eventsPartial: true })
  })

  test('an event 7 days ahead is in the week, an event 8 days ahead is not', async () => {
    registerDataProvider('calendar:upcoming-events', async () => [
      row('heute', '2026-12-09T15:00:00Z'),
      row('in-7-tagen-abends', '2026-12-16T22:30:00Z'), // 16.12. 23:30 Berlin
      row('in-8-tagen-null-uhr', '2026-12-16T23:00:00Z'), // 17.12. 00:00 Berlin
      row('in-8-tagen', '2026-12-17T10:00:00Z'), // the case seen in the walkthrough
      row('in-20-tagen', '2026-12-29T10:00:00Z'),
    ])

    const result = (await load(eventStub())) as unknown as LoadResult

    expect(result.weekEvents.map((e) => e.id)).toEqual(['heute', 'in-7-tagen-abends'])
  })

  test('the 30-day list, the count and the featured meeting are unchanged', async () => {
    registerDataProvider('calendar:upcoming-events', async () => [
      row('heute', '2026-12-09T15:00:00Z'),
      row('in-8-tagen', '2026-12-17T10:00:00Z'),
      row('in-20-tagen', '2026-12-29T10:00:00Z'),
    ])

    const result = (await load(eventStub())) as unknown as LoadResult

    expect(result.upcomingEvents.map((e) => e.id)).toEqual(['heute', 'in-8-tagen', 'in-20-tagen'])
    expect(result.upcomingCount).toBe(3)
    expect(result.nextMeeting?.id).toBe('heute')
  })

  test('an event that already began is not listed', async () => {
    registerDataProvider('calendar:upcoming-events', async () => [
      row('vorbei', '2026-12-09T08:00:00Z'),
      row('spaeter', '2026-12-10T08:00:00Z'),
    ])

    const result = (await load(eventStub())) as unknown as LoadResult

    expect(result.weekEvents.map((e) => e.id)).toEqual(['spaeter'])
  })

  test('the week list carries the same marks as the 30-day list', async () => {
    registerDataProvider('calendar:upcoming-events', async () => [
      row('meins', '2026-12-10T08:00:00Z', ['ou-vorstand']),
      row('fremd', '2026-12-11T08:00:00Z', ['ou-andere']),
    ])

    const result = (await load(eventStub())) as unknown as LoadResult

    expect(result.weekEvents.map((e) => [e.id, e.mine])).toEqual([['meins', true], ['fremd', false]])
  })

  test('at most six rows, like the preview list', async () => {
    registerDataProvider('calendar:upcoming-events', async () =>
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => row(`e${n}`, `2026-12-10T0${n}:00:00Z`)),
    )

    const result = (await load(eventStub())) as unknown as LoadResult

    expect(result.weekEvents).toHaveLength(6)
  })
})
