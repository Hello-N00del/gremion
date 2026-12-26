// Deleting a poll that needs a new sign-in leaves for /auth/confirm and reports no error.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'

const nav = vi.hoisted(() => ({ goto: vi.fn(async () => {}), invalidateAll: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => nav)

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
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
})

const left = () => vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/auth/confirm?returnTo=%2Fhere'))

describe('poll delete: sign in again', () => {
  it('leaves for /auth/confirm and stays on the poll', async () => {
    const poll = { id: 7, configuration: { title: 'Sommerfest', description: '', anonymous: false }, status: { expired: false }, currentUserStatus: { countVotes: 0, isLocked: false }, options: [] }
    const { container } = render(Page, { props: { data: { poll, canManage: true } as never } })
    await fireEvent.click(screen.getByRole('button', { name: 'Umfrage löschen' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
    await left()
    expect(container.textContent).not.toContain('keine Berechtigung')
    expect(nav.goto).not.toHaveBeenCalled()
  })
})
