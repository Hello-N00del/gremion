// The command palette inside the top bar: its units heading is the customer's own word for committees, the
// term the breadcrumbs use (page.data.terms), and the catalogue's word when the customer has none.
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent } from '@testing-library/svelte'

const h = vi.hoisted(() => ({
  page: { url: new URL('https://pilot.test/dashboard'), data: {} as Record<string, unknown>, route: { id: '/dashboard' }, params: {} },
}))
vi.mock('$app/state', () => ({ page: h.page }))
vi.mock('$app/navigation', () => ({ goto: vi.fn(() => Promise.resolve()) }))
vi.mock('$lib/stores/theme', async () => {
  const { writable } = await import('svelte/store')
  return { themeMode: writable('light') }
})

import TopBar from './TopBar.svelte'

const UNIT = { id: 'u1', label: 'Finanzen', hint: null, href: '/members/committees/u1' }
const fetchMock = vi.fn()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  fetchMock.mockReset().mockImplementation(() =>
    Promise.resolve(new Response(JSON.stringify({ success: true, data: { minutes: [], events: [], units: [UNIT], people: [] } }), { status: 200 })),
  )
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function openAndSearch(terms: Record<string, string> | undefined) {
  h.page.data = terms ? { terms } : {}
  const view = render(TopBar, { props: { nav: [] } })
  await fireEvent.click(view.getByRole('button', { name: /Befehlspalette/ }))
  await fireEvent.input(view.getByLabelText('Suche … Protokoll, Termin, Person'), { target: { value: 'finanzen' } })
  await vi.advanceTimersByTimeAsync(300)
  return view
}

describe('TopBar passes the committees term to the palette', () => {
  test('a customer that calls them Ausschüsse sees that heading over the units', async () => {
    const { getByText, queryByText } = await openAndSearch({ gremien: 'Ausschüsse' })
    expect(getByText('Finanzen')).toBeTruthy()
    expect(getByText('Ausschüsse')).toBeTruthy()
    expect(queryByText('Gremien')).toBeNull()
  })

  test('a customer with no such term sees the catalogue word', async () => {
    const { getByText } = await openAndSearch(undefined)
    expect(getByText('Gremien')).toBeTruthy()
  })
})
