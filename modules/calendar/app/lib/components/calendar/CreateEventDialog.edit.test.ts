// The create form doubles as the edit form: it opens prefilled with the stored event (read fresh from
// the server, never from the occurrence that was clicked), and saves only what the person changed,
// through the leaf's update route. Nothing the form has no control for (publishing, the
// exceptions of a series) may be touched by a save.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('svelte-sonner', () => ({ toast }))

import CreateEventDialog from './CreateEventDialog.svelte'

const MASTER = {
  id: 'ev-1',
  title: 'Sitzung des Rats',
  description: 'Tagesordnung folgt',
  location: 'Raum 1',
  startAt: '2026-12-03T17:00:00.000Z',
  endAt: '2026-12-03T18:00:00.000Z',
  allDay: false,
  eventTypeId: 't1',
  committeeIds: ['c1'],
  recurrence: null as unknown,
}

const SERIES = {
  ...MASTER,
  id: 'ev-s',
  title: 'Plenum',
  startAt: '2026-01-08T17:00:00.000Z',
  endAt: '2026-01-08T18:00:00.000Z',
  recurrence: {
    frequency: 'weekly',
    interval: 1,
    until: '2026-12-31T00:00:00.000Z',
    count: null,
    byday: ['TH'],
    exceptions: ['2026-12-17T00:00:00.000Z'],
  },
}

// What the page hands over: the occurrence that was clicked (a later one for a series).
function clicked(m: { id: string; title: string }, start: string) {
  return {
    id: m.id,
    uid: m.id,
    title: m.title,
    summary: m.title,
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

function localInput(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

let patches: Array<{ url: string; body: Record<string, unknown> }>
let patchResponse: () => Response
let master: unknown
let gets: string[]

beforeEach(() => {
  patches = []
  gets = []
  master = MASTER
  patchResponse = () => json(200, { success: true, data: {} })
  toast.success.mockClear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        patches.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> })
        return patchResponse()
      }
      gets.push(url)
      if (url.startsWith('/api/calendar/events/')) {
        return master === null ? json(404, { success: false, error: 'Not found' }) : json(200, { success: true, data: master })
      }
      if (url.startsWith('/api/calendar/events?')) return json(200, { success: true, data: [] })
      if (url === '/api/calendar/event-types') {
        return json(200, { success: true, data: [{ id: 't1', name: 'Sitzung', color: '#336699' }, { id: 't2', name: 'Fest', color: '#996633' }] })
      }
      if (url === '/api/governance/committees') {
        return json(200, { success: true, data: [{ id: 'c1', name: 'Rat' }, { id: 'c2', name: 'Ausschuss' }] })
      }
      return json(200, { success: true, data: [] })
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function openEdit(m: { id: string; title: string } = MASTER, start = '2026-12-03T17:00:00.000Z') {
  const onClose = vi.fn()
  const onSaved = vi.fn()
  render(CreateEventDialog, { props: { open: true, event: clicked(m, start) as never, onClose, onSaved } })
  await screen.findByDisplayValue(m.title)
  return { onClose, onSaved }
}

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Speichern' }))

describe('edit form: prefill', () => {
  it('opens as "Termin bearbeiten", prefilled from the stored event', async () => {
    await openEdit()
    expect(screen.getByRole('heading', { name: 'Termin bearbeiten' })).toBeTruthy()
    expect((screen.getByLabelText('Titel *') as HTMLInputElement).value).toBe('Sitzung des Rats')
    expect((screen.getByLabelText('Ort') as HTMLInputElement).value).toBe('Raum 1')
    expect((screen.getByLabelText('Beschreibung') as HTMLTextAreaElement).value).toBe('Tagesordnung folgt')
    expect((document.getElementById('ce-start') as HTMLInputElement).value).toBe(localInput(MASTER.startAt))
    expect((document.getElementById('ce-end') as HTMLInputElement).value).toBe(localInput(MASTER.endAt))
    await waitFor(() => expect((screen.getByLabelText('Termin-Typ') as HTMLSelectElement).value).toBe('t1'))
    await waitFor(() => expect((screen.getByLabelText('Rat') as HTMLInputElement).checked).toBe(true))
    expect((screen.getByLabelText('Ausschuss') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByLabelText('Ganztägig') as HTMLInputElement).checked).toBe(false)
  })

  it('reads the stored event by its id', async () => {
    await openEdit()
    expect(gets).toContain('/api/calendar/events/ev-1')
  })

  it('the create form is unchanged: no event, no read, "Termin erstellen"', async () => {
    render(CreateEventDialog, { props: { open: true } })
    expect(screen.getByRole('heading', { name: 'Termin erstellen' })).toBeTruthy()
    expect(gets.some((u) => u.startsWith('/api/calendar/events/'))).toBe(false)
  })

  it('a stored event that cannot be read says so and cannot be saved', async () => {
    master = null
    render(CreateEventDialog, { props: { open: true, event: clicked(MASTER, MASTER.startAt) as never } })
    expect((await screen.findByRole('alert')).textContent).toContain('nicht geladen')
    expect((screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('edit form: saving', () => {
  it('saves the new title through the update route and sends nothing else', async () => {
    const { onSaved, onClose } = await openEdit()
    await fireEvent.input(screen.getByLabelText('Titel *'), { target: { value: 'Sitzung des Rats (verlegt)' } })
    await save()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(patches).toEqual([{ url: '/api/calendar/events/ev-1', body: { title: 'Sitzung des Rats (verlegt)' } }])
    expect(toast.success).toHaveBeenCalledWith('Termin gespeichert')
    expect(onClose).toHaveBeenCalled()
  })

  it('sends place, description, type and units when they change, never isPublic', async () => {
    const { onSaved } = await openEdit()
    await waitFor(() => expect((screen.getByLabelText('Rat') as HTMLInputElement).checked).toBe(true))
    await fireEvent.input(screen.getByLabelText('Ort'), { target: { value: '' } })
    await fireEvent.input(screen.getByLabelText('Beschreibung'), { target: { value: 'Neu' } })
    await fireEvent.change(screen.getByLabelText('Termin-Typ'), { target: { value: 't2' } })
    await fireEvent.click(screen.getByLabelText('Ausschuss'))
    await save()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(patches[0]!.body).toEqual({ location: null, description: 'Neu', eventTypeId: 't2', committeeIds: ['c1', 'c2'] })
    expect(patches[0]!.body).not.toHaveProperty('isPublic')
  })

  it('sends the new times (and only them) when the times change', async () => {
    const { onSaved } = await openEdit()
    await fireEvent.input(document.getElementById('ce-end')!, { target: { value: '03.12.2030 20:30' } })
    await save()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    const body = patches[0]!.body
    expect(Object.keys(body).sort()).toEqual(['endAt', 'startAt'])
    expect(body.endAt).toBe(new Date(2030, 11, 3, 20, 30).toISOString())
  })

  it('an unchanged form sends nothing and just closes', async () => {
    const { onClose, onSaved } = await openEdit()
    await save()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(patches).toEqual([])
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('an end before the start is refused before anything is sent', async () => {
    const { onSaved, onClose } = await openEdit()
    await fireEvent.input(document.getElementById('ce-end')!, { target: { value: '01.01.2020 10:00' } })
    await save()
    expect((await screen.findAllByText('Das Ende darf nicht vor dem Beginn liegen.')).length).toBeGreaterThan(0)
    expect(patches).toEqual([])
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('an empty title is refused before anything is sent', async () => {
    await openEdit()
    await fireEvent.input(screen.getByLabelText('Titel *'), { target: { value: '  ' } })
    await save()
    expect(await screen.findByText('Bitte einen Titel eingeben.')).toBeTruthy()
    expect(patches).toEqual([])
  })

  it('a refusal for missing rights is shown in German and keeps the form open', async () => {
    patchResponse = () => json(403, { success: false, error: 'Forbidden' })
    const { onSaved, onClose } = await openEdit()
    await fireEvent.input(screen.getByLabelText('Titel *'), { target: { value: 'x' } })
    await save()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('nicht bearbeiten')
    expect(alert.textContent).not.toContain('Forbidden')
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('an event that is gone says so in German', async () => {
    patchResponse = () => json(404, { success: false, error: 'Not found' })
    await openEdit()
    await fireEvent.input(screen.getByLabelText('Titel *'), { target: { value: 'x' } })
    await save()
    expect((await screen.findByRole('alert')).textContent).toContain('nicht mehr')
  })

  it('an event that is gone also reloads the list behind the form, which stays open', async () => {
    patchResponse = () => json(404, { success: false, error: 'Not found' })
    const { onSaved, onClose } = await openEdit()
    await fireEvent.input(screen.getByLabelText('Titel *'), { target: { value: 'x' } })
    await save()
    await waitFor(() => expect(gets.filter((u) => u.startsWith('/api/calendar/events?'))).toHaveLength(1))
    expect(screen.getByRole('alert').textContent).toContain('nicht mehr')
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('keeps that sentence when the reload itself fails', async () => {
    patchResponse = () => {
      // Every request after the change attempt fails.
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
      return json(404, { success: false, error: 'Not found' })
    }
    await openEdit()
    await fireEvent.input(screen.getByLabelText('Titel *'), { target: { value: 'x' } })
    await save()
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    await waitFor(() => expect((screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getByRole('alert').textContent).toContain('nicht mehr')
  })

  it('a server answer that is no JSON is a German message, not a parser error', async () => {
    patchResponse = () => new Response('<html>oops</html>', { status: 502 })
    await openEdit()
    await fireEvent.input(screen.getByLabelText('Titel *'), { target: { value: 'x' } })
    await save()
    const text = (await screen.findByRole('alert')).textContent ?? ''
    expect(text).toContain('nicht gespeichert')
    expect(text).not.toMatch(/JSON|Unexpected/)
  })
})

describe('edit form: a series', () => {
  const LATER = '2026-12-10T17:00:00.000Z'

  it('says that the whole series is edited and prefills from the series, not from the occurrence', async () => {
    master = SERIES
    await openEdit(SERIES, LATER)
    expect(screen.getByText(/ganze Serie/)).toBeTruthy()
    expect((document.getElementById('ce-start') as HTMLInputElement).value).toBe(localInput(SERIES.startAt))
    expect((screen.getByLabelText('Wiederholung') as HTMLSelectElement).value).toBe('weekly')
    expect((document.getElementById('ce-until') as HTMLInputElement).value).toBe('31.12.2026')
  })

  it('a single event shows no series note', async () => {
    await openEdit()
    expect(screen.queryByText(/ganze Serie/)).toBeNull()
  })

  it('saving the title of a series sends no times and no recurrence', async () => {
    master = SERIES
    const { onSaved } = await openEdit(SERIES, LATER)
    await fireEvent.input(screen.getByLabelText('Titel *'), { target: { value: 'Plenum neu' } })
    await save()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(patches[0]!.body).toEqual({ title: 'Plenum neu' })
  })

  it('changing the rule keeps the series exceptions and its end day, and sends no times', async () => {
    master = SERIES
    const { onSaved } = await openEdit(SERIES, LATER)
    await fireEvent.input(document.getElementById('ce-interval')!, { target: { value: '2' } })
    await save()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    const body = patches[0]!.body
    expect(Object.keys(body)).toEqual(['recurrence'])
    expect(body.recurrence).toEqual({
      frequency: 'weekly',
      interval: 2,
      until: '2026-12-31T00:00:00.000Z',
      count: null,
      byday: ['TH'],
      exceptions: ['2026-12-17T00:00:00.000Z'],
    })
  })

  it('moving a series sends the times together with the rule, as the update route requires', async () => {
    master = SERIES
    const { onSaved } = await openEdit(SERIES, LATER)
    await fireEvent.input(document.getElementById('ce-start')!, { target: { value: '08.01.2026 19:00' } })
    await fireEvent.input(document.getElementById('ce-end')!, { target: { value: '08.01.2026 20:00' } })
    await save()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    const body = patches[0]!.body
    expect(Object.keys(body).sort()).toEqual(['endAt', 'recurrence', 'startAt'])
    expect((body.recurrence as { exceptions: string[] }).exceptions).toEqual(['2026-12-17T00:00:00.000Z'])
  })
})
