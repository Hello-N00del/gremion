// @vitest-environment node
// 'calendar:handover-section': the events of the units a handover is bound to in the six months after the
// handover's date, a recurring series expanded into its occurrences, read through the routed calendar backend.
import { describe, expect, it, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ listEvents: vi.fn(), getCalendarBackend: vi.fn(), listOrgUnits: vi.fn(), getOrgUnitIdsForUser: vi.fn() }))
vi.mock('./backend', () => ({ getCalendarBackend: h.getCalendarBackend }))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnits: h.listOrgUnits, getOrgUnitIdsForUser: h.getOrgUnitIdsForUser }))

import { calendarHandoverSection } from './handover-section'
import { Role } from '$lib/auth'
import type { DbEvent, DbRecurrence } from './backend/port'

const UNIT_A = '0192f0c4-1111-7000-8000-00000000000a'
const UNIT_B = '0192f0c4-1111-7000-8000-00000000000b'
const REQ = { orgUnitIds: [UNIT_A], at: '2026-12-06', actorUserId: 'user-alice' }

function ev(id: string, title: string, startAt: string, over: Partial<DbEvent> = {}, recurrence: DbRecurrence | null = null): DbEvent {
  const start = new Date(startAt)
  return {
    id, title, description: 'interne notiz', location: null, startAt: start, endAt: new Date(start.getTime() + 3_600_000),
    allDay: false, isPublic: false, eventTypeId: null, eventTypeColor: null, eventTypeName: null, isMultiCommittee: false,
    createdBy: 'user-bob', source: 'manual', externalId: null, caldavUid: null, caldavSyncedAt: null,
    createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01'), committeeIds: [UNIT_A], recurrence,
    colour: { primary: '#000', secondary: '#fff' }, readOnly: false, ...over,
  }
}
const weekly: DbRecurrence = { frequency: 'weekly', interval: 1, until: null, count: null, byday: null, exceptions: null }

describe('calendarHandoverSection', () => {
  beforeEach(() => {
    h.listEvents.mockReset().mockResolvedValue([])
    h.getCalendarBackend.mockReset().mockReturnValue({ listEvents: h.listEvents })
    // both units open to all members unless a test says otherwise
    h.listOrgUnits.mockReset().mockResolvedValue([{ id: UNIT_A, visibility: 'all_members' }, { id: UNIT_B, visibility: 'all_members' }])
    h.getOrgUnitIdsForUser.mockReset().mockResolvedValue([])
  })

  describe('a unit that is not public', () => {
    beforeEach(() => {
      h.listOrgUnits.mockResolvedValue([{ id: UNIT_A, visibility: 'all_members' }, { id: UNIT_B, visibility: 'committee_only' }])
      h.listEvents.mockResolvedValue([ev('b', 'Klausur', '2027-01-10T10:00:00Z', { committeeIds: [UNIT_B] })])
    })
    const both = { ...REQ, orgUnitIds: [UNIT_A, UNIT_B] }

    it('rejects an actor outside it, before any event is read', async () => {
      await expect(calendarHandoverSection({ ...both, actorRoles: [Role.Member] })).rejects.toThrow(/may not see/)
      expect(h.listEvents).not.toHaveBeenCalled()
    })

    it('answers an actor on its roster and an administrator', async () => {
      h.getOrgUnitIdsForUser.mockResolvedValue([UNIT_B])
      expect((await calendarHandoverSection(both))[0]!.items.map((i) => i.id)).toEqual(['b'])
      h.getOrgUnitIdsForUser.mockResolvedValue([])
      const admin = await calendarHandoverSection({ ...both, actorRoles: [Role.CouncilAdmin] })
      expect(admin[0]!.items.map((i) => i.id)).toEqual(['b'])
    })

    it('answers an actor on its roster when the committee list cannot be read', async () => {
      h.listOrgUnits.mockRejectedValue(new Error('down'))
      h.getOrgUnitIdsForUser.mockResolvedValue([UNIT_B])
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const [section] = await calendarHandoverSection({ ...REQ, orgUnitIds: [UNIT_B] })
      expect(section!.items.map((i) => i.id)).toEqual(['b'])
    })

    it('rejects when the memberships cannot be read', async () => {
      h.getOrgUnitIdsForUser.mockRejectedValue(new Error('down'))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await expect(calendarHandoverSection(both)).rejects.toThrow(/may not see/)
    })
  })

  describe('a unit that no longer exists', () => {
    const GONE = '0192f0c4-1111-7000-8000-00000000000c'

    it('is no denial: the other units are answered and the gone one is not read', async () => {
      h.listEvents.mockResolvedValue([ev('a', 'Sitzung', '2027-01-10T10:00:00Z')])
      const [section] = await calendarHandoverSection({ ...REQ, orgUnitIds: [UNIT_A, GONE] })
      expect(section!.items.map((i) => i.id)).toEqual(['a'])
      expect(h.listEvents.mock.calls.map((c) => (c[0] as { committeeId: string }).committeeId)).toEqual([UNIT_A])
    })

    it('holds nothing when it is the only unit, whatever the backend still has for it', async () => {
      h.listEvents.mockResolvedValue([ev('old', 'Alt', '2027-01-10T10:00:00Z', { committeeIds: [GONE] })])
      const [section] = await calendarHandoverSection({ ...REQ, orgUnitIds: [GONE] })
      expect(section!.items).toEqual([])
      expect(h.listEvents).not.toHaveBeenCalled()
    })

    it('rejects all the same when the committee list cannot be read', async () => {
      h.listOrgUnits.mockRejectedValue(new Error('down'))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await expect(calendarHandoverSection({ ...REQ, orgUnitIds: [GONE] })).rejects.toThrow(/may not see/)
      expect(h.listEvents).not.toHaveBeenCalled()
    })
  })

  it('takes a unit id in capitals for the unit it names', async () => {
    h.listEvents.mockResolvedValue([ev('a', 'Sitzung', '2027-01-10T10:00:00Z')])
    const [section] = await calendarHandoverSection({ ...REQ, orgUnitIds: [UNIT_A.toUpperCase()] })
    expect(section!.items.map((i) => i.id)).toEqual(['a'])
  })

  it('asks for the committees and the memberships once', async () => {
    await calendarHandoverSection({ ...REQ, orgUnitIds: [UNIT_A, UNIT_B] })
    expect(h.listOrgUnits).toHaveBeenCalledTimes(1)
    expect(h.getOrgUnitIdsForUser).toHaveBeenCalledTimes(1)
  })

  it('rejects a request that names no actor', async () => {
    await expect(calendarHandoverSection({ ...REQ, actorUserId: '' })).rejects.toThrow(/may not see/)
    expect(h.listEvents).not.toHaveBeenCalled()
  })

  it('asks for the unit and the window from the date to six months later, nothing else', async () => {
    await calendarHandoverSection(REQ)
    expect(h.listEvents).toHaveBeenCalledTimes(1)
    const filter = h.listEvents.mock.calls[0]![0] as { committeeId: string; from: Date; to: Date }
    expect(filter.committeeId).toBe(UNIT_A)
    expect(filter.from.toISOString()).toBe('2026-12-06T00:00:00.000Z')
    expect(filter.to.toISOString()).toBe('2027-06-06T00:00:00.000Z')
  })

  it('maps an event to an item with its Berlin day, time and place; no description, no creator', async () => {
    h.listEvents.mockResolvedValue([ev('e1', 'Vollversammlung', '2027-01-15T17:00:00Z', { location: 'Raum 1' })])
    const [section] = await calendarHandoverSection(REQ)
    expect(section).toMatchObject({ moduleId: 'calendar', sectionType: 'upcoming_events', totalCount: 1, truncated: false, link: null })
    expect(section!.items[0]).toEqual({
      id: 'e1', title: 'Vollversammlung', detail: '18:00 Uhr, Raum 1', dueDate: '2027-01-15', assignee: null,
    })
    expect(JSON.stringify(section)).not.toMatch(/interne notiz|user-bob/)
  })

  it('counts a late evening in Berlin as that day, and an all-day event without a time', async () => {
    h.listEvents.mockResolvedValue([
      ev('late', 'Spaet', '2027-01-15T23:30:00Z'),
      ev('day', 'Klausurtag', '2027-02-01T00:00:00Z', { allDay: true }),
    ])
    const [section] = await calendarHandoverSection(REQ)
    const byId = new Map(section!.items.map((i) => [i.id, i]))
    expect(byId.get('late')).toMatchObject({ dueDate: '2027-01-16', detail: '00:30 Uhr' })
    expect(byId.get('day')).toMatchObject({ dueDate: '2027-02-01', detail: 'ganztägig' })
  })

  it('expands a weekly series into its occurrences in the window, each with its own id', async () => {
    h.listEvents.mockResolvedValue([ev('series', 'Wochensitzung', '2026-11-01T17:00:00Z', {}, weekly)])
    const [section] = await calendarHandoverSection(REQ)
    // the window 2026-12-06 .. 2027-06-06 holds 26 weekly starts of a series that began on a Sunday
    expect(section!.totalCount).toBeGreaterThanOrEqual(25)
    const ids = section!.items.map((i) => i.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.every((id) => id.startsWith('series@'))).toBe(true)
    expect(section!.items.every((i) => i.dueDate! >= '2026-12-06' && i.dueDate! < '2027-06-07')).toBe(true)
  })

  it('merges the answers of several units and lists an event of two units once', async () => {
    h.listEvents.mockImplementation(async (f: { committeeId: string }) =>
      f.committeeId === UNIT_A
        ? [ev('shared', 'Gemeinsam', '2027-01-10T10:00:00Z', { committeeIds: [UNIT_A, UNIT_B] }), ev('a', 'Nur A', '2027-01-11T10:00:00Z')]
        : [ev('shared', 'Gemeinsam', '2027-01-10T10:00:00Z', { committeeIds: [UNIT_A, UNIT_B] }), ev('b', 'Nur B', '2027-01-12T10:00:00Z', { committeeIds: [UNIT_B] })])
    const [section] = await calendarHandoverSection({ ...REQ, orgUnitIds: [UNIT_A, UNIT_B] })
    expect(section!.items.map((i) => i.id)).toEqual(['shared', 'a', 'b'])
  })

  it('drops an event that is not tied to a requested unit, even if the backend returns one', async () => {
    h.listEvents.mockResolvedValue([ev('x', 'Fremd', '2027-01-10T10:00:00Z', { committeeIds: [UNIT_B] }), ev('n', 'Ohne Gremium', '2027-01-10T10:00:00Z', { committeeIds: [] })])
    const [section] = await calendarHandoverSection(REQ)
    expect(section!.items).toEqual([])
  })

  it('keeps the first 200 by day and the real count', async () => {
    h.listEvents.mockResolvedValue(
      Array.from({ length: 250 }, (_, i) => ev(`e${i}`, `Termin ${String(i).padStart(3, '0')}`, `2027-01-01T10:00:00Z`)),
    )
    const [section] = await calendarHandoverSection(REQ)
    expect(section!.items).toHaveLength(200)
    expect(section!.totalCount).toBe(250)
    expect(section!.truncated).toBe(true)
  })

  it('answers with no items and does not touch the backend for no units', async () => {
    const result = await calendarHandoverSection({ ...REQ, orgUnitIds: [] })
    expect(result).toEqual([{ moduleId: 'calendar', sectionType: 'upcoming_events', items: [], totalCount: 0, truncated: false, link: null }])
    expect(h.getCalendarBackend).not.toHaveBeenCalled()
  })

  it('rejects an unreadable date, and rejects (never answers empty) when the backend fails', async () => {
    await expect(calendarHandoverSection({ ...REQ, at: 'next week' })).rejects.toThrow(/at/)
    h.listEvents.mockRejectedValue(new Error('leaf unreachable'))
    await expect(calendarHandoverSection(REQ)).rejects.toHaveProperty('message', 'leaf unreachable')
  })
})
