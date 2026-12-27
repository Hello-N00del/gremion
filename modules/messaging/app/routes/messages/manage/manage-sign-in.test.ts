// Archiving or deleting a room that needs a new sign-in leaves for /auth/confirm and reports no error.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { toast } from 'svelte-sonner'

vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve() }))
vi.mock('$app/state', () => ({ page: { data: { session: { user: { id: 'a', roles: ['it-admin'] } } } } }))
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import Page from './+page.svelte'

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
  sessionStorage.clear()
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
})

const left = () => vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/auth/confirm?returnTo=%2Fhere'))

const data = {
  matrix: 'reachable',
  units: [{ unitId: 'ou-1', unitName: 'Referat', state: 'aktiv', roomId: '!r:matrix.test' }],
  archivedRooms: [],
}

describe('room administration: sign in again', () => {
  it.each(['archive', 'delete'])('%s leaves for /auth/confirm', async (what) => {
    render(Page, { props: { data } as never })
    await fireEvent.click(screen.getByRole('button', { name: new RegExp(what === 'archive' ? '^Archivieren' : '^Löschen') }))
    await fireEvent.click(screen.getByRole('button', { name: /^Bestätigen/ }))
    await left()
    expect(toast.error).not.toHaveBeenCalled()
  })
})
