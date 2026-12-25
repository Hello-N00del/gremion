// "Löschen" in the event details asks before it deletes: an event is gone for everyone who sees the
// calendar, so one click must not be enough.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'
import EventDetailDialog from './EventDetailDialog.svelte'

const EVENT = {
  id: 'ev-1',
  title: 'Sitzung des Rats',
  description: null,
  location: null,
  eventTypeName: null,
  dtstart: new Date('2026-12-03T17:00:00Z'),
  dtend: new Date('2026-12-03T18:00:00Z'),
  allDay: false,
  readOnly: false,
  source: 'manual',
  colour: { primary: '#336699', secondary: '#99ccff' },
}

let fetchSpy: ReturnType<typeof vi.fn>

function mount(extra: Record<string, unknown> = {}) {
  fetchSpy = vi.fn(async () => new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchSpy)
  const onClose = vi.fn()
  const onDeleted = vi.fn()
  render(EventDetailDialog, { props: { event: EVENT as never, readonly: false, onClose, onDeleted, ...extra } })
  return { onClose, onDeleted }
}

afterEach(() => vi.unstubAllGlobals())

describe('event details: delete confirmation', () => {
  it('"Löschen" only asks; nothing is deleted yet', async () => {
    const { onDeleted } = mount()
    await fireEvent.click(screen.getByRole('button', { name: 'Löschen' }))
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(onDeleted).not.toHaveBeenCalled()
    expect(screen.getByText(/nicht rückgängig/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Endgültig löschen' })).toBeTruthy()
  })

  it('the confirmation names the event', async () => {
    mount()
    await fireEvent.click(screen.getByRole('button', { name: 'Löschen' }))
    // The title is also in the dialog header, so only the question itself counts.
    const question = screen.getByText(/nicht rückgängig/)
    expect(question.textContent).toContain('Sitzung des Rats')
    expect(screen.getByRole('dialog').contains(question)).toBe(true)
  })

  it('"Nicht löschen" goes back without deleting', async () => {
    mount()
    await fireEvent.click(screen.getByRole('button', { name: 'Löschen' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Nicht löschen' }))
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Löschen' })).toBeTruthy()
  })

  it('"Endgültig löschen" deletes the event, then reports and closes', async () => {
    const { onClose, onDeleted } = mount()
    await fireEvent.click(screen.getByRole('button', { name: 'Löschen' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
    await waitFor(() => expect(onDeleted).toHaveBeenCalled())
    expect(fetchSpy).toHaveBeenCalledWith('/api/calendar/events/ev-1', { method: 'DELETE' })
    expect(onClose).toHaveBeenCalled()
  })

  it('a refused delete says so and keeps the event', async () => {
    const { onClose, onDeleted } = mount()
    fetchSpy.mockResolvedValue(new Response(null, { status: 500 }))
    await fireEvent.click(screen.getByRole('button', { name: 'Löschen' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
    expect((await screen.findByRole('alert')).textContent).toContain('nicht gelöscht')
    expect(onDeleted).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('an event that is already gone is reported as deleted and closes, without an error', async () => {
    const { onClose, onDeleted } = mount()
    fetchSpy.mockResolvedValue(new Response(null, { status: 404 }))
    await fireEvent.click(screen.getByRole('button', { name: 'Löschen' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
    // onDeleted is the page's reload of the list.
    await waitFor(() => expect(onDeleted).toHaveBeenCalled())
    expect(onClose).toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('event details: edit button', () => {
  it('"Bearbeiten" sits next to "Löschen" for whoever may delete', () => {
    mount()
    expect(screen.getByRole('button', { name: 'Bearbeiten' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Löschen' })).toBeTruthy()
  })

  it('a guest and an automatic event see neither "Bearbeiten" nor "Löschen"', () => {
    mount({ readonly: true })
    expect(screen.queryByRole('button', { name: 'Bearbeiten' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Löschen' })).toBeNull()
  })

  it('an automatic event is not editable', () => {
    mount({ event: { ...EVENT, readOnly: true, source: 'holiday' } as never })
    expect(screen.queryByRole('button', { name: 'Bearbeiten' })).toBeNull()
  })

  it('"Bearbeiten" hands the event to the page and deletes nothing', async () => {
    const onEdit = vi.fn()
    mount({ onEdit })
    await fireEvent.click(screen.getByRole('button', { name: 'Bearbeiten' }))
    expect(onEdit).toHaveBeenCalledWith(EVENT)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('event details: units', () => {
  const units = [
    { key: 'c1', label: 'Fachschaftsrat Physik' },
    { key: 'c2', label: 'Haushaltsausschuss' },
  ]

  it('names the unit(s) the event belongs to, with the tenant label', () => {
    mount({
      event: { ...EVENT, committeeIds: ['c1', 'c2'] } as never,
      committees: units,
      committeesLabel: 'Gremien',
      committeeLabel: 'Gremium',
    })
    const row = screen.getByText('Gremien:').parentElement!
    expect(row.textContent).toContain('Fachschaftsrat Physik')
    expect(row.textContent).toContain('Haushaltsausschuss')
  })

  it('names one unit with the singular label', () => {
    mount({
      event: { ...EVENT, committeeIds: ['c2'] } as never,
      committees: units,
      committeesLabel: 'Gremien',
      committeeLabel: 'Gremium',
    })
    expect(screen.getByText('Gremium:').parentElement!.textContent).toContain('Haushaltsausschuss')
  })

  it('an id the page does not know is not shown as a raw id', () => {
    mount({ event: { ...EVENT, committeeIds: ['c1', 'c-gone'] } as never, committees: units })
    const text = screen.getByRole('dialog').textContent ?? ''
    expect(text).toContain('Fachschaftsrat Physik')
    expect(text).not.toContain('c-gone')
  })

  it('an event without a unit shows no unit row', () => {
    mount({ committees: units })
    expect(screen.queryByText('Gremien:')).toBeNull()
    expect(screen.queryByText('Gremium:')).toBeNull()
  })
})
