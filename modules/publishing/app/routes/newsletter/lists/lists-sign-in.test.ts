// Deleting a list or a member that needs a new sign-in leaves for /auth/confirm and reports no error.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'

vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve() }))

import ListsPage from './+page.svelte'
import MembersPage from './[id]/+page.svelte'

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
const toConfirm = '/auth/confirm?returnTo=%2Fhere'

describe('distribution lists: sign in again', () => {
  it('deleting a list leaves for /auth/confirm', async () => {
    vi.stubGlobal('confirm', () => true)
    const { container } = render(ListsPage, { props: { data: { lists: [{ id: 1, name: 'Verteiler', memberCount: 1 }] } } as never })
    await fireEvent.click(screen.getByRole('button', { name: 'Löschen' }))
    await left()
    expect(container.textContent).not.toContain('konnte nicht')
  })

  it('removing a member leaves for /auth/confirm', async () => {
    render(MembersPage, { props: { data: { list: { id: 1, name: 'V' }, members: [{ id: 2, email: 'a@example.org', name: null, source: 'manual' }] } } as never })
    await fireEvent.click(screen.getByRole('button', { name: 'Entfernen' }))
    await left()
    expect(assign).toHaveBeenCalledWith(toConfirm)
  })
})
