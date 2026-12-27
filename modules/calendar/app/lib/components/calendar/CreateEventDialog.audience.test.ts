// The event form says who sees the date when that is not everybody: all chosen committees are not public and the
// event is not in the shared calendar.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/svelte'

vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import CreateEventDialog from './CreateEventDialog.svelte'

const COMMITTEES = [
  { id: 'c1', name: 'Vorstand', visibility: 'committee_only' },
  { id: 'c2', name: 'Kulturreferat', visibility: 'committee_only' },
  { id: 'o1', name: 'Plenum', visibility: 'all_members' },
]
const NOTE = 'Diesen Termin sehen nur Mitglieder der gewählten Gremien und die Administratoren.'
const EVERYBODY = 'Diesen Termin sehen alle angemeldeten Personen, weil eines der gewählten Gremien öffentlich ist.'

const STORED = {
  title: 'Klausur',
  description: null,
  location: null,
  startAt: '2026-12-03T17:00:00.000Z',
  endAt: '2026-12-03T18:00:00.000Z',
  allDay: false,
  eventTypeId: null,
  committeeIds: ['c1'],
  recurrence: null,
}
let storedPublic = false

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  storedPublic = false
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/governance/committees') return json({ success: true, data: COMMITTEES })
      if (url.startsWith('/api/calendar/events/')) return json({ success: true, data: { ...STORED, isPublic: storedPublic } })
      return json({ success: true, data: [] })
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('event form: who sees the date', () => {
  it('says it when only committees that are not public are chosen', async () => {
    render(CreateEventDialog, { props: { open: true, onClose: vi.fn() } })
    const closed = await screen.findByRole('checkbox', { name: 'Vorstand' })
    expect(screen.queryByText(NOTE)).toBeNull()
    await fireEvent.click(closed)
    expect(screen.getByText(NOTE)).toBeTruthy()
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Kulturreferat' }))
    expect(screen.getByText(NOTE)).toBeTruthy()
    // one open committee among them: everybody sees the date
    expect(screen.queryByText(EVERYBODY)).toBeNull()
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Plenum' }))
    expect(screen.queryByText(NOTE)).toBeNull()
    expect(screen.getByText(EVERYBODY)).toBeTruthy()
    // the open committee alone: nothing to say
    await fireEvent.click(closed)
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Kulturreferat' }))
    expect(screen.queryByText(EVERYBODY)).toBeNull()
    expect(screen.queryByText(NOTE)).toBeNull()
  })

  it.each([
    [false, 1],
    [true, 0],
  ])('editing an event that is in the shared calendar: %s', async (isPublic, notes) => {
    storedPublic = isPublic
    render(CreateEventDialog, { props: { open: true, event: { id: 'ev' } as never, onClose: vi.fn(), onSaved: vi.fn() } })
    await screen.findByDisplayValue(STORED.title)
    await screen.findByRole('checkbox', { name: 'Vorstand' })
    expect(screen.queryAllByText(NOTE)).toHaveLength(notes)
  })
})
