// The calendar page says that dates may be missing when the event list says it is partial, and says nothing
// otherwise.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/svelte'
import { get } from 'svelte/store'

vi.mock('$app/state', () => ({ page: { url: new URL('http://x/calendar'), data: {} } }))

import Page from './+page.svelte'
import { calendarEvents, calendarPartial, loadEvents } from '$lib/stores/calendar'

const NOTE = 'Gerade fehlen möglicherweise Termine. Bitte lade die Seite später erneut.'
const answer = (body: object, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }))

/** A list that is partial and still holds a date, today at noon so that the month on screen has it. */
function partialWithOneDate() {
  const noon = new Date()
  noon.setHours(12, 0, 0, 0)
  const event = {
    id: 'ev',
    title: 'Plenum',
    description: null,
    location: null,
    startAt: noon.toISOString(),
    endAt: new Date(noon.getTime() + 3_600_000).toISOString(),
    allDay: false,
    eventTypeId: null,
    eventTypeName: null,
    committeeIds: [],
    colour: { primary: '#000000', secondary: '#000000' },
    readOnly: false,
    source: 'manual',
  }
  return answer({ success: true, data: [event], partial: true })
}

function mount() {
  const data = { user: { roles: ['council_member'] }, committees: [], eventTypes: [] }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return render(Page, { props: { data } as any })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  calendarEvents.set([])
  calendarPartial.set(false)
})

describe('/calendar with a partial event list', () => {
  it('says that dates may be missing, until a list comes back whole', async () => {
    vi.stubGlobal('fetch', answer({ success: true, data: [], partial: true }))
    const view = mount()
    await waitFor(() => expect(view.queryByText(NOTE)).not.toBeNull())
    vi.stubGlobal('fetch', answer({ success: true, data: [] }))
    await loadEvents(new Date(), new Date())
    await waitFor(() => expect(view.queryByText(NOTE)).toBeNull())
  })

  it('keeps the dates of a partial list in the store', async () => {
    vi.stubGlobal('fetch', partialWithOneDate())
    await loadEvents(new Date(), new Date())
    expect(get(calendarEvents).map((e) => e.title)).toEqual(['Plenum'])
    expect(get(calendarPartial)).toBe(true)
  })

  it('shows the dates of a partial list beside the sentence', async () => {
    vi.stubGlobal('fetch', partialWithOneDate())
    const view = mount()
    await waitFor(() => expect(view.queryByText(NOTE)).not.toBeNull())
    await waitFor(() => expect(view.queryByText('Plenum')).not.toBeNull())
  })

  it('says nothing for a whole list', async () => {
    const fetched = answer({ success: true, data: [] })
    vi.stubGlobal('fetch', fetched)
    const view = mount()
    await waitFor(() => expect(fetched).toHaveBeenCalled())
    await waitFor(() => expect(view.queryByText(/Lade Kalender/)).toBeNull())
    expect(view.queryByText(NOTE)).toBeNull()
    expect(get(calendarEvents)).toEqual([])
  })
})
