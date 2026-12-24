// The built-in event types are rows the migration seeds under German names. They are translated at display time
// only: eventTypeLabel(type, translate) maps the stored name to the calendar.typeName.* message and returns every
// other name as stored (a customer's own type). `type` is { name, isSystem? }: where isSystem is known, only a
// system type is translated. The committee chip that shows all committees has its own message (calendar.chipAll),
// apart from calendar.every, which stays the label of the repeat interval.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { tick } from 'svelte'
import { translate } from '$lib/i18n'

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

import { eventTypeLabel } from './event-type-label'
import CreateEventDialog from './CreateEventDialog.svelte'
import AgendaList from './AgendaList.svelte'
import EventDetailDialog from './EventDetailDialog.svelte'
import Page from '../../../routes/calendar/+page.svelte'
import { calendarEvents, calendarView, calendarDate } from '$lib/stores/calendar'

const BUILT_IN = [
  ['Treffen', 'Meeting'],
  ['Frist', 'Deadline'],
  ['Wahl', 'Election'],
  ['Soziales', 'Social'],
  ['Feiertag', 'Holiday'],
] as const

// What the event-types route answers: the five seeded types, a customer type, and a customer type that is
// named like a built-in one.
const TYPES = [
  ...BUILT_IN.map(([name], i) => ({ id: `t${i + 1}`, name, color: '#3b82f6', isSystem: true })),
  { id: 'c1', name: 'Plenum', color: '#22c55e', isSystem: false },
  { id: 'c2', name: 'Treffen', color: '#ef4444', isSystem: false },
]

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

const texts = (root: ParentNode, selector: string) =>
  [...root.querySelectorAll(selector)].map((el) => el.textContent?.trim())

const viewEvent = (id: string, title: string, eventTypeName: string) => ({
  id,
  uid: id,
  title,
  summary: title,
  description: null,
  location: null,
  dtstart: new Date('2026-06-10T17:00:00Z'),
  dtend: new Date('2026-06-10T18:00:00Z'),
  allDay: false,
  eventTypeId: 't1',
  eventTypeName,
  committeeIds: [],
  colour: { primary: '#3366cc', secondary: '#99bbee' },
  readOnly: false,
  source: 'manual',
})

afterEach(() => {
  cleanup()
  calendarEvents.set([])
  vi.unstubAllGlobals()
  document.documentElement.lang = ''
})

describe('eventTypeLabel', () => {
  it.each(BUILT_IN)('the built-in type %s reads "%s" in English and as stored in German', (name, english) => {
    for (const type of [{ name }, { name, isSystem: true }]) {
      expect(eventTypeLabel(type, translate('en'))).toBe(english)
      expect(eventTypeLabel(type, translate('de'))).toBe(name)
    }
  })

  it("a customer's own type stays as typed", () => {
    for (const name of ['Plenum', 'treffen', 'Wahlparty', 'constructor']) {
      expect(eventTypeLabel({ name }, translate('en'))).toBe(name)
      expect(eventTypeLabel({ name, isSystem: false }, translate('en'))).toBe(name)
      expect(eventTypeLabel({ name }, translate('de'))).toBe(name)
    }
  })

  it('a type that is not a system type stays as typed even when it is named like a built-in one', () => {
    for (const [name] of BUILT_IN) {
      expect(eventTypeLabel({ name, isSystem: false }, translate('en'))).toBe(name)
    }
  })
})

describe('event form in English', () => {
  const STORED = {
    title: 'Weekly round',
    description: null,
    location: null,
    startAt: '2026-12-03T17:00:00.000Z',
    endAt: '2026-12-03T18:00:00.000Z',
    allDay: false,
    eventTypeId: 't1',
    committeeIds: [],
    recurrence: { frequency: 'weekly', interval: 2, until: null, count: null, byday: null, exceptions: null },
  }

  beforeEach(() => {
    document.documentElement.lang = 'en'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.startsWith('/api/calendar/event-types')) return json({ success: true, data: TYPES })
        if (url.startsWith('/api/calendar/events/')) return json({ success: true, data: STORED })
        return json({ success: true, data: [] })
      }),
    )
  })

  it('the type select translates the system types and keeps the ids as values', async () => {
    render(CreateEventDialog, { props: { open: true, onClose: vi.fn() } })
    const options = () => [...document.querySelectorAll<HTMLOptionElement>('#ce-type option')].slice(1)
    await waitFor(() => expect(options()).toHaveLength(TYPES.length))
    expect(options().map((o) => o.textContent?.trim())).toEqual([
      ...BUILT_IN.map(([, english]) => english),
      'Plenum',
      'Treffen',
    ])
    expect(options().map((o) => o.value)).toEqual(TYPES.map((type) => type.id))
  })

  it('the interval of a repeating event is still labelled "Every"', async () => {
    const event = viewEvent('ev-1', STORED.title, 'Treffen')
    render(CreateEventDialog, { props: { open: true, event: event as never, onClose: vi.fn(), onSaved: vi.fn() } })
    await screen.findByDisplayValue(STORED.title)
    await waitFor(() => expect(document.querySelector('label[for="ce-interval"]')).not.toBeNull())
    expect(document.querySelector('label[for="ce-interval"]')?.textContent?.trim()).toBe('Every')
  })

  it('a newly chosen repetition labels its interval "Every" as well', async () => {
    render(CreateEventDialog, { props: { open: true, onClose: vi.fn() } })
    await fireEvent.change(document.getElementById('ce-recur')!, { target: { value: 'daily' } })
    expect(document.querySelector('label[for="ce-interval"]')?.textContent?.trim()).toBe('Every')
  })
})

describe('agenda list and event details in English', () => {
  beforeEach(() => {
    document.documentElement.lang = 'en'
  })

  it('the agenda translates a built-in type and keeps a customer type', () => {
    calendarEvents.set([viewEvent('e1', 'Budget', 'Frist'), viewEvent('e2', 'Round', 'Plenum')] as never)
    const { container } = render(AgendaList, { props: {} })
    const rows = [...container.querySelectorAll('button')].map((b) => b.textContent ?? '')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatch(/·\s*Deadline/)
    expect(rows[0]).not.toContain('Frist')
    expect(rows[1]).toMatch(/·\s*Plenum/)
  })

  it.each([
    ['Feiertag', 'Holiday'],
    ['Plenum', 'Plenum'],
  ])('the event details show the type %s as "%s"', (stored, shown) => {
    render(EventDetailDialog, {
      props: { event: viewEvent('e1', 'Day off', stored) as never, readonly: false, onClose: vi.fn() },
    })
    const row = screen.getByText('Type:').parentElement!
    expect(row.textContent?.replace('Type:', '').trim()).toBe(shown)
  })
})

describe('calendar page', () => {
  // The page's own data: the legend's types carry no isSystem.
  const DATA = {
    user: { id: 'u1', roles: ['member'] },
    committees: [],
    eventTypes: [...BUILT_IN.map(([name]) => name), 'Plenum'].map((name, i) => ({ id: `t${i + 1}`, name, color: '#3366cc' })),
  }

  async function mountPage(locale: 'de' | 'en'): Promise<HTMLElement> {
    document.documentElement.lang = locale
    h.pageData = { brand: {} }
    calendarView.set('month')
    calendarDate.set(new Date(2026, 5, 10))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ success: true, data: [] })),
    )
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { container } = render(Page, { props: { data: DATA } as any })
    await tick()
    await waitFor(() => expect(container.querySelector('.cal-loading')).toBeNull())
    return container
  }

  it.each([
    ['de', 'Alle'],
    ['en', 'All'],
  ] as const)('%s: the first committee chip reads "%s"', async (locale, label) => {
    const container = await mountPage(locale)
    expect(container.querySelector('.cal-chips button')?.textContent?.trim()).toBe(label)
  })

  it('en: the legend translates the built-in types and keeps a customer type', async () => {
    const container = await mountPage('en')
    expect(texts(container, '.cal-legend-label')).toEqual([...BUILT_IN.map(([, english]) => english), 'Plenum'])
  })

  it('de: the legend shows the stored names', async () => {
    const container = await mountPage('de')
    expect(texts(container, '.cal-legend-label')).toEqual([...BUILT_IN.map(([name]) => name), 'Plenum'])
  })
})
