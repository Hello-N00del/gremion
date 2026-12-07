import '../../app.css'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { tick } from 'svelte'
import { page as vpage } from 'vitest/browser'
import { countTargets, undersizedTargets } from '$lib/test/touch-targets'

/**
 * Touch targets on the calendar page at phone width (real Chromium).
 *
 * Operator rule: below 640 px every control has a hit area of at least 44 x 44 CSS px. The pilot test pass
 * found one to three controls on the main pages under 40 x 40 at 375 px. The page is mounted with events in
 * all three views (month, week, agenda): committee chips, the "only mine" toggle, the toolbar, the day numbers
 * and every event. At 1280 px the compact desktop controls stay as they were (positive control).
 */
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

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
let measured = 0

const today = new Date()
const at = (day: number, hour: number, minutes = 0) =>
  new Date(today.getFullYear(), today.getMonth(), day, hour, minutes).toISOString()

/** Four events on one day (the month shows three and "+1"), a short one, a long one, an all-day one. */
const RAW_EVENTS = [
  { id: 'e1', title: 'Fachschaftenkonferenz', startAt: at(10, 20), endAt: at(10, 20, 30), allDay: false },
  { id: 'e2', title: 'Vorstandssitzung', startAt: at(10, 9), endAt: at(10, 12), allDay: false },
  { id: 'e3', title: 'Haushalt', startAt: at(10, 14), endAt: at(10, 15), allDay: false },
  { id: 'e4', title: 'Referate', startAt: at(10, 16), endAt: at(10, 17), allDay: false },
  { id: 'e5', title: 'Sommerfest', startAt: at(12, 0), endAt: at(12, 23, 59), allDay: true },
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
  committees: [
    { key: 'c1', label: 'Vorstand', abbr: 'VO', hue: 200, mine: true },
    { key: 'c2', label: 'Referat Kultur', abbr: 'RK', hue: 30, mine: false },
  ],
  eventTypes: [{ id: 't1', name: 'Sitzung', color: '#3366cc' }],
}

beforeEach(() => {
  document.documentElement.lang = 'de'
  h.pageData = { brand: {} }
  calendarView.set('month')
  calendarDate.set(new Date(today.getFullYear(), today.getMonth(), 15))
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
  document.getElementById('cal-host')?.remove()
})
afterAll(() => {
  // A guard that measured nothing passes vacuously.
  if (measured === 0) throw new Error('calendar mobile target suite measured nothing')
})

async function mountPage(view: 'month' | 'week' | 'agenda'): Promise<HTMLElement> {
  const host = document.createElement('div')
  host.id = 'cal-host'
  // a phone page keeps a gutter around the content; the shell does that in the app
  host.style.cssText = 'width: 100%; padding: 0 16px; box-sizing: border-box;'
  document.body.append(host)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  render(Page, { props: { data: DATA } as any, target: host })
  await vi.waitFor(() => expect(host.querySelector('.cal-loading')).toBeNull())
  calendarView.set(view)
  await tick()
  await vi.waitFor(() => expect(host.querySelector('.cal-loading')).toBeNull())
  await frame()
  return host
}

const VIEWS = [
  { view: 'month', expectSome: '.cal-daynum' },
  { view: 'week', expectSome: '.w-full.overflow-x-auto button' },
  { view: 'agenda', expectSome: '.space-y-4 button' },
] as const

describe('calendar page below 640 px: every control is a 44 x 44 target', () => {
  for (const width of [375, 320]) {
    for (const v of VIEWS) {
      test(`${width} px, ${v.view} view`, async () => {
        await vpage.viewport(width, 900)
        const host = await mountPage(v.view)
        expect(host.querySelector(v.expectSome), 'the view rendered what this case is about').not.toBeNull()
        expect(host.querySelector('.com-chip'), 'the committee chips are there').not.toBeNull()
        expect(countTargets(host)).toBeGreaterThan(5)
        measured++
        expect(undersizedTargets(host)).toEqual([])
      })
    }
  }

  test('375 px: no sideways scroll of the page', async () => {
    await vpage.viewport(375, 900)
    await mountPage('month')
    measured++
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
  })
})

describe('calendar page at 1280 px (positive control)', () => {
  test('the compact desktop controls stay compact', async () => {
    await vpage.viewport(1280, 900)
    const host = await mountPage('month')
    measured++
    // the rule is for phones: if this stopped being true the desktop look changed
    expect(undersizedTargets(host).length).toBeGreaterThan(0)
  })
})
