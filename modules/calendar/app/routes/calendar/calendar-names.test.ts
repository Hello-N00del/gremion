// The calendar page: the buttons are found by what a screen reader says about them. "Nur meine" names its
// filter, and an event button says which event it opens: its title, the day and the time (two events of the same
// title on different days must not read the same).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import { tick } from 'svelte'

const h = vi.hoisted(() => ({ pageData: {} as Record<string, unknown> }))
vi.mock('$app/state', () => ({
  page: {
    url: new URL('http://localhost/calendar'),
    get data() {
      return h.pageData
    },
  },
}))
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import Page from './+page.svelte'
import { calendarEvents, calendarView, calendarDate } from '$lib/stores/calendar'

const at = (day: number, hour: number, minutes = 0) => new Date(2026, 5, day, hour, minutes).toISOString()
const RAW_EVENTS = [
  { id: 'e1', title: 'Sitzung', startAt: at(10, 20), endAt: at(10, 21), allDay: false },
  { id: 'e2', title: 'Sitzung', startAt: at(11, 9, 30), endAt: at(11, 10, 30), allDay: false },
  { id: 'e3', title: 'Sommerfest', startAt: at(12, 0), endAt: at(12, 23, 59), allDay: true },
].map((e) => ({
  ...e,
  description: null,
  location: null,
  eventTypeId: 't1',
  eventTypeName: 'Sitzung',
  committeeIds: ['c1'],
  colour: { primary: '#3366cc', secondary: '#99bbee' },
  readOnly: false,
  source: 'manual',
}))

const DATA = {
  user: { id: 'u1', roles: ['member'] },
  committees: [{ key: 'c1', label: 'Vorstand', abbr: 'VO', hue: 200, mine: true }],
  eventTypes: [{ id: 't1', name: 'Sitzung', color: '#3366cc' }],
}

beforeEach(() => {
  document.documentElement.lang = 'de'
  h.pageData = { brand: {} }
  calendarView.set('month')
  calendarDate.set(new Date(2026, 5, 10))
  calendarEvents.set([])
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify({ success: true, data: RAW_EVENTS }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function mountPage(view: 'month' | 'week' | 'agenda'): Promise<HTMLElement> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { container } = render(Page, { props: { data: DATA } as any })
  await vi.waitFor(() => expect(container.querySelector('.cal-loading')).toBeNull())
  calendarView.set(view)
  await tick()
  await vi.waitFor(() => expect(container.querySelector('.cal-loading')).toBeNull())
  return container
}

describe('calendar page: button names', () => {
  it('"Nur meine" is a named toggle button with a pressed state', async () => {
    await mountPage('month')
    const toggle = screen.getByRole('button', { name: 'Nur meine' })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
  })

  it('month: an event button is named by title, day and time', async () => {
    await mountPage('month')
    expect(screen.getByRole('button', { name: /^Sitzung, .*10\. Juni 2026, 20:00$/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Sitzung, .*11\. Juni 2026, 09:30$/ })).toBeTruthy()
  })

  it('month: an all-day event says so instead of giving a time', async () => {
    await mountPage('month')
    expect(screen.getByRole('button', { name: /^Sommerfest, .*12\. Juni 2026, Ganztägig$/ })).toBeTruthy()
  })

  it('week: an event button is named by title, day and time', async () => {
    await mountPage('week')
    expect(screen.getByRole('button', { name: /^Sitzung, .*10\. Juni 2026, 20:00$/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Sommerfest, .*12\. Juni 2026, Ganztägig$/ })).toBeTruthy()
  })
})
