// After an edit the details are shown again with the stored values. A series is listed once per
// occurrence, all with the series id, so the id alone would pick the first occurrence.
import { describe, it, expect } from 'vitest'
import { pickUpdatedEvent, type CalendarViewEvent } from '$lib/stores/calendar'

function ev(id: string, start: string): CalendarViewEvent {
  return {
    id,
    uid: id,
    title: 't',
    summary: 't',
    description: null,
    location: null,
    dtstart: new Date(start),
    dtend: new Date(start),
    allDay: false,
    eventTypeId: null,
    eventTypeName: null,
    committeeIds: [],
    colour: { primary: '#000', secondary: '#000' },
    readOnly: false,
    source: 'manual',
  }
}

describe('pickUpdatedEvent', () => {
  const list = [
    ev('a', '2026-12-01T10:00:00Z'),
    ev('s', '2026-12-02T10:00:00Z'),
    ev('s', '2026-12-09T10:00:00Z'),
    ev('s', '2026-12-16T10:00:00Z'),
  ]

  it('takes the occurrence of the series nearest to the one that was opened', () => {
    expect(pickUpdatedEvent(list, 's', new Date('2026-12-10T10:00:00Z'))?.dtstart.toISOString()).toBe(
      '2026-12-09T10:00:00.000Z',
    )
  })

  it('takes the single event with that id', () => {
    expect(pickUpdatedEvent(list, 'a', new Date('2026-12-20T10:00:00Z'))?.id).toBe('a')
  })

  it('is null when the event left the loaded range', () => {
    expect(pickUpdatedEvent(list, 'gone', new Date())).toBeNull()
  })
})
