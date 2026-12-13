// The type list of the event form: the create form asks for the plain list; the edit form of an event that has a
// type asks for it to be kept (the list leaves out "Wahl" while elections is off), shows it selected, and saving
// without a change does not touch the type.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte'

vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import CreateEventDialog from './CreateEventDialog.svelte'

const STORED = {
  id: 'ev-w',
  title: 'Wahl des Vorstands',
  description: null,
  location: null,
  startAt: '2026-12-03T17:00:00.000Z',
  endAt: '2026-12-03T18:00:00.000Z',
  allDay: false,
  eventTypeId: 't3',
  committeeIds: [],
  recurrence: null,
}

const clicked = {
  id: 'ev-w',
  uid: 'ev-w',
  title: STORED.title,
  summary: STORED.title,
  description: null,
  location: null,
  dtstart: new Date(STORED.startAt),
  dtend: new Date(STORED.endAt),
  allDay: false,
  eventTypeId: 't3',
  eventTypeName: 'Wahl',
  committeeIds: [],
  colour: { primary: '#000', secondary: '#000' },
  readOnly: false,
  source: 'manual',
}

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
let urls: string[]
let patches: unknown[]

beforeEach(() => {
  urls = []
  patches = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        patches.push(init.body)
        return json({ success: true, data: {} })
      }
      urls.push(url)
      if (url.startsWith('/api/calendar/event-types')) {
        // what the route answers while elections is off: Wahl only because ?keep= names it
        const kept = url.includes('keep=t3')
        return json({
          success: true,
          data: [{ id: 't1', name: 'Treffen', color: '#3b82f6' }, ...(kept ? [{ id: 't3', name: 'Wahl', color: '#8b5cf6' }] : [])],
        })
      }
      if (url.startsWith('/api/calendar/events/')) return json({ success: true, data: STORED })
      return json({ success: true, data: [] })
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('event form: type list', () => {
  it('the create form asks for the plain list', async () => {
    render(CreateEventDialog, { props: { open: true, onClose: vi.fn() } })
    await screen.findByRole('textbox', { name: 'Beginn' })
    await waitFor(() => expect(urls).toContain('/api/calendar/event-types'))
    expect(urls.some((u) => u.includes('keep='))).toBe(false)
  })

  it('the edit form of an event with a type asks for that type to be kept and shows it selected', async () => {
    render(CreateEventDialog, { props: { open: true, event: clicked as never, onClose: vi.fn(), onSaved: vi.fn() } })
    await screen.findByDisplayValue(STORED.title)
    await waitFor(() => expect(urls).toContain('/api/calendar/event-types?keep=t3'))
    const select = document.getElementById('ce-type') as HTMLSelectElement
    await waitFor(() => expect(select.selectedOptions[0]?.textContent?.trim()).toBe('Wahl'))
  })

  it('saving without a change does not send the type', async () => {
    const onClose = vi.fn()
    render(CreateEventDialog, { props: { open: true, event: clicked as never, onClose, onSaved: vi.fn() } })
    await screen.findByDisplayValue(STORED.title)
    await fireEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(patches).toEqual([])
  })
})
