// Deleting an event that needs a new sign-in leaves for /auth/confirm and keeps the event.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import EventDetailDialog from './EventDetailDialog.svelte'

let assign: ReturnType<typeof vi.fn>
let fetchSpy: ReturnType<typeof vi.fn>
const realLocation = window.location

beforeEach(() => {
  assign = vi.fn()
  Object.defineProperty(window, 'location', { configurable: true, value: { assign, pathname: '/here', search: '' } })
  fetchSpy = vi.fn(async () => new Response(JSON.stringify({ code: 'SIGN_IN_AGAIN' }), { status: 403 }))
  vi.stubGlobal('fetch', fetchSpy)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
})

const left = () => vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/auth/confirm?returnTo=%2Fhere'))

describe('event delete: sign in again', () => {
  it('leaves for /auth/confirm instead of showing an error', async () => {
    const event = { id: 'ev-1', title: 'Sitzung', description: null, location: null, eventTypeName: null, dtstart: new Date('2027-01-05T17:00:00Z'), dtend: new Date('2027-01-05T18:00:00Z'), allDay: false, readOnly: false, source: 'manual', colour: { primary: '#336699', secondary: '#99ccff' } }
    const onDeleted = vi.fn()
    render(EventDetailDialog, { props: { event: event as never, readonly: false, onClose: vi.fn(), onDeleted } })
    await fireEvent.click(screen.getByRole('button', { name: 'Löschen' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
    await left()
    expect(screen.queryByText(/nicht gelöscht/)).toBeNull()
    expect(onDeleted).not.toHaveBeenCalled()
  })
})
