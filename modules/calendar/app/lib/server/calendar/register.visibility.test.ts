// The two providers the kernel reads events from, the dashboard's upcoming events and the command palette's
// search, answer with the events their viewer may see, and count their limit after that.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'
import type { DataProviderContract } from '$lib/server/modules/runtime-registry'

const h = vi.hoisted(() => ({
  providers: new Map<string, unknown>(),
  listEvents: vi.fn(),
  listOrgUnits: vi.fn(),
  getOrgUnitIdsForUser: vi.fn(),
}))

vi.mock('$lib/server/modules/runtime-registry', () => ({
  registerServerInitHook: vi.fn(),
  registerErasureHook: vi.fn(),
  registerDataProvider: vi.fn((key: string, fn: unknown) => {
    h.providers.set(key, fn)
  }),
}))
vi.mock('./notification-scheduler', () => ({ startNotificationScheduler: vi.fn() }))
vi.mock('./caldav-sync', () => ({ startCalDavSyncWorker: vi.fn() }))
vi.mock('./backend', () => ({ getCalendarBackend: () => ({ listEvents: h.listEvents }) }))
vi.mock('$lib/server/ports/tracer', () => ({ makeLogTracer: vi.fn(), noopTracer: {} }))
vi.mock('$lib/server/env/platform-env', () => ({ platformEnv: vi.fn() }))
vi.mock('$lib/server/events/calendar-audit-consumer', () => ({
  startCalendarAuditConsumer: vi.fn(),
  CALENDAR_AUDIT_WORKER: 'calendar-audit',
}))
vi.mock('$lib/server/events/consumer-state', () => ({ superviseWorker: vi.fn(), markWorkerOff: vi.fn() }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: h.listOrgUnits,
  getOrgUnitIdsForUser: h.getOrgUnitIdsForUser,
}))

await import('./register.server')

const CLOSED = 'unit-closed'
const viewer = { id: 'kc-viewer', roles: [Role.Member] }
const NOW = new Date('2026-06-10T09:00:00Z')

function ev(id: string, days: number, committeeIds: string[] = []) {
  const startAt = new Date(NOW.getTime() + days * 86_400_000)
  return { id, title: `Plenum ${id}`, startAt, endAt: new Date(startAt.getTime() + 3_600_000), allDay: false, location: null, committeeIds, createdBy: 'kc-maker', isPublic: false, recurrence: null }
}

const upcoming = () => h.providers.get('calendar:upcoming-events') as DataProviderContract['calendar:upcoming-events']
const search = () => h.providers.get('calendar:search-events') as DataProviderContract['calendar:search-events']
const range = { from: NOW, to: new Date(NOW.getTime() + 30 * 86_400_000) }
const ids = (rows: { id: string }[]) => rows.map((r) => r.id)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  // two events of a closed committee come first
  h.listEvents.mockReset().mockResolvedValue([ev('c1', 1, [CLOSED]), ev('c2', 2, [CLOSED]), ev('a', 3), ev('b', 4)])
  h.listOrgUnits.mockReset().mockResolvedValue([{ id: CLOSED, visibility: 'committee_only' }])
  h.getOrgUnitIdsForUser.mockReset().mockResolvedValue([])
  vi.spyOn(console, 'error').mockImplementation(() => {})
  return () => vi.useRealTimers()
})

describe('calendar:upcoming-events', () => {
  it('answers with the events the viewer may see', async () => {
    expect(ids(await upcoming()({ ...range, viewer }))).toEqual(['a', 'b'])
    h.getOrgUnitIdsForUser.mockResolvedValue([CLOSED])
    expect(ids(await upcoming()({ ...range, viewer }))).toEqual(['c1', 'c2', 'a', 'b'])
  })

  it('answers nothing without a viewer', async () => {
    expect(await upcoming()({ ...range } as never)).toEqual([])
  })

  it('rejects when the calendar cannot be read, and does not answer "no events"', async () => {
    h.listEvents.mockRejectedValue(new Error('down'))
    await expect(upcoming()({ ...range, viewer })).rejects.toThrow('down')
  })

  it('tells the caller when a look-up failed, whatever the window holds, and only then', async () => {
    const onViewerLookupFailed = vi.fn()
    await upcoming()({ ...range, viewer, onViewerLookupFailed })
    expect(onViewerLookupFailed).not.toHaveBeenCalled()
    h.getOrgUnitIdsForUser.mockRejectedValue(new Error('down'))
    h.listEvents.mockResolvedValueOnce([ev('a', 3), ev('b', 4)])
    expect(ids(await upcoming()({ ...range, viewer, onViewerLookupFailed }))).toEqual(['a', 'b'])
    expect(onViewerLookupFailed).toHaveBeenCalledTimes(1)
    expect(ids(await upcoming()({ ...range, viewer, onViewerLookupFailed }))).toEqual(['a', 'b'])
    expect(onViewerLookupFailed).toHaveBeenCalledTimes(2)
    await upcoming()({ ...range, viewer: { id: 'kc-admin', roles: [Role.CouncilAdmin] }, onViewerLookupFailed })
    expect(onViewerLookupFailed).toHaveBeenCalledTimes(2)
  })
})

describe('a date an election entered', () => {
  const election = { ...ev('wahl', 1, [CLOSED]), source: 'helios' }

  it('is among the upcoming events and the search hits of somebody outside the committee', async () => {
    h.listEvents.mockResolvedValue([election, ev('c2', 2, [CLOSED])])
    expect(ids(await upcoming()({ ...range, viewer }))).toEqual(['wahl'])
    expect(ids(await search()({ query: 'plenum', limit: 5, viewer }))).toEqual(['wahl'])
  })
})

describe('calendar:search-events', () => {
  it('fills the limit with events the viewer may see', async () => {
    expect(ids(await search()({ query: 'plenum', limit: 2, viewer }))).toEqual(['a', 'b'])
  })

  it('answers nothing without a viewer', async () => {
    expect(await search()({ query: 'plenum', limit: 5 } as never)).toEqual([])
  })

  it('tells the caller when the memberships could not be read', async () => {
    h.getOrgUnitIdsForUser.mockRejectedValue(new Error('down'))
    const onViewerLookupFailed = vi.fn()
    expect(ids(await search()({ query: 'plenum', limit: 5, viewer, onViewerLookupFailed }))).toEqual(['a', 'b'])
    expect(onViewerLookupFailed).toHaveBeenCalled()
  })
})
