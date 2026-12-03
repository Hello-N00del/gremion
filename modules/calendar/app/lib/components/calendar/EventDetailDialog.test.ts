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
})
