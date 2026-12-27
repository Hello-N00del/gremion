import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/svelte'

// Finding 9: with no public portal address configured the dashboard must not
// show a portal card that names "localhost". With an address it shows it.
const pageData: { brand: { domain: string } | undefined; financeEnabled?: boolean } = { brand: undefined }
vi.mock('$app/state', () => ({
  page: {
    url: new URL('http://localhost/'),
    get data() {
      return pageData
    },
  },
}))
vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store')
  return { page: readable({ url: new URL('http://localhost/'), data: {} }) }
})

import Page from './+page.svelte'
import { m } from '$lib/i18n/paraglide/messages.js'

const DATA = {
  session: { user: { id: 'u-1', name: 'Test Person', email: 't@example.org', roles: [], groups: [] } },
  unplaced: false,
  counts: {},
  upcomingEvents: [],
  nextMeeting: null,
  budgetSummary: null,
  myApprovals: [],
  myApprovalsCount: 0,
}

describe('dashboard portal card (finding 9)', () => {
  it('renders no portal card and no "localhost" when the portal domain is empty', () => {
    pageData.brand = { domain: '' }
    const { container } = render(Page, { props: { data: DATA } as never })
    expect(container.textContent).not.toMatch(/localhost/i)
    expect(container.textContent).not.toMatch(/Öffentliches Portal/)
  })

  it('renders no portal card when the domain is the local placeholder', () => {
    pageData.brand = { domain: 'localhost' }
    const { container } = render(Page, { props: { data: DATA } as never })
    expect(container.textContent).not.toMatch(/localhost/i)
    expect(container.textContent).not.toMatch(/Öffentliches Portal/)
  })

  it('shows the portal card with the domain when one is configured', () => {
    pageData.brand = { domain: 'stura.example.org' }
    const { container } = render(Page, { props: { data: DATA } as never })
    expect(container.textContent).toMatch(/Öffentliches Portal/)
    expect(container.textContent).toMatch(/stura\.example\.org/)
  })
})

describe('dashboard upcoming events', () => {
  const NOTE = 'Gerade fehlen möglicherweise Termine. Bitte lade die Seite später erneut.'

  it.each([
    [true, true],
    [false, false],
  ])('says that dates may be missing when the loader says so: %s', (eventsPartial, said) => {
    const { queryByText } = render(Page, { props: { data: { ...DATA, eventsPartial } } as never })
    expect(queryByText(NOTE) !== null).toBe(said)
  })
})

describe('dashboard counts and next meeting while dates may be missing', () => {
  const MISSING = 'Möglicherweise fehlen gerade Termine.'
  const NONE = 'Keine anstehenden Termine in den nächsten 30 Tagen.'
  const UNKNOWN = '—unbekannt'
  const MEETING = { id: 'e1', startIso: '2030-01-10T10:00:00.000Z', title: 'Sitzung', where: '', mine: true, hue: 200 }
  // The dashboard has three tile layouts; `tiles` is how many of their tiles count events.
  const LAYOUTS = [
    { who: 'a member', groups: [] as string[], financeEnabled: true, tiles: 2, headCounts: true },
    { who: 'staff with finance', groups: ['admin'], financeEnabled: true, tiles: 1, headCounts: false },
    { who: 'staff without finance', groups: ['admin'], financeEnabled: false, tiles: 2, headCounts: true },
  ]

  function dashboard(layout: (typeof LAYOUTS)[number], over: Record<string, unknown>) {
    pageData.brand = undefined
    pageData.financeEnabled = layout.financeEnabled
    const session = { user: { ...DATA.session.user, groups: layout.groups } }
    const { container } = render(Page, { props: { data: { ...DATA, session, ...over } } as never })
    const labels: string[] = [m['dashboard.upcomingMeetings'](), m['dashboard.my']({ gremienPlural: m['members.title']() })]
    const text = (selector: string) => container.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    return {
      featured: text('.featured, .featured-empty'),
      head: text('.page-sub'),
      tiles: Array.from(container.querySelectorAll('.kpi'))
        .filter((kpi) => labels.includes(kpi.querySelector('.label')?.textContent ?? ''))
        .map((kpi) => kpi.querySelector('.val')?.textContent?.trim()),
    }
  }

  it.each(LAYOUTS)('states no zero and no empty calendar as a fact: $who', (layout) => {
    const shown = dashboard(layout, { eventsPartial: true, upcomingCount: 0, myEventCount: 0 })
    expect(shown.featured).toContain(MISSING)
    expect(shown.featured).not.toContain(NONE)
    expect(shown.tiles).toEqual(Array(layout.tiles).fill(UNKNOWN))
    expect(shown.head).not.toContain('0 Termine')
    expect(shown.head.includes('unbekannt')).toBe(layout.headCounts)
  })

  it.each(LAYOUTS)('keeps the meeting and the counts that are known: $who', (layout) => {
    const shown = dashboard(layout, {
      eventsPartial: true,
      upcomingEvents: [MEETING],
      nextMeeting: MEETING,
      upcomingCount: 2,
      myEventCount: 1,
    })
    expect(shown.featured).toContain('Sitzung')
    expect(shown.featured).not.toContain(MISSING)
    expect(shown.tiles).toEqual(['2', '1'].slice(0, layout.tiles))
    expect(shown.head).not.toContain('unbekannt')
    expect(shown.head.includes('1 Termin in deinen')).toBe(layout.headCounts)
  })

  it.each(LAYOUTS)('says zero and no upcoming meetings when the calendar was read whole: $who', (layout) => {
    const shown = dashboard(layout, { eventsPartial: false, upcomingCount: 0, myEventCount: 0 })
    expect(shown.featured).toContain(NONE)
    expect(shown.featured).not.toContain(MISSING)
    expect(shown.tiles).toEqual(Array(layout.tiles).fill('0'))
    expect(shown.head.includes('0 Termine')).toBe(layout.headCounts)
  })
})
