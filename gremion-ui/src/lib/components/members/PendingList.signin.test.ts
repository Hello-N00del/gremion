// Taking an invitation back after an old sign-in: the person goes to /auth/confirm and finds the question again.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import { get } from 'svelte/store'
import PendingList from './PendingList.svelte'
import { signInAgainNotice } from '$lib/auth/sign-in-again'
import { m } from '$lib/i18n/paraglide/messages.js'

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(async () => {}), goto: vi.fn() }))

const row = {
  inviteId: 'i1', name: 'Ada Example', unitId: null, unitName: null, standing: null, roleKeys: [], admin: false,
  access: { standing: null, office: null, roles: [], admin: null }, accountOff: false, state: 'invited', invitedAt: '2026-01-01T00:00:00.000Z',
  expiresAt: null, mayEndAt: null, expired: false, resendCount: 0, errorText: null, invitedBy: { name: null },
}
const mount = () => render(PendingList, { props: { invites: [row], directoryUnavailable: false, truncated: false, error: null, maxResends: 3 } as never })
const real = window.location

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  sessionStorage.clear()
  Object.defineProperty(window, 'location', { configurable: true, value: real })
})

describe('PendingList: sign in again', () => {
  it('forgets the way back once the invitation is taken back', async () => {
    Object.defineProperty(window, 'location', { configurable: true, value: { assign: vi.fn(), pathname: '/members/pending', search: '' } })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: { accountDisabled: false } }), { status: 200 })))
    sessionStorage.setItem('gremion.sign-in-again', 'x')
    mount()
    await fireEvent.click(screen.getByRole('button', { name: m['members.admin.invite.pending.revokeNamed']({ name: 'Ada Example' }) }))
    const buttons = within(screen.getByRole('dialog')).getAllByRole('button')
    await fireEvent.click(buttons[buttons.length - 1]!)
    await waitFor(() => expect(sessionStorage.getItem('gremion.sign-in-again')).toBeNull())
  })

  it('leaves for /auth/confirm and opens the question again on the way back', async () => {
    const assign = vi.fn()
    Object.defineProperty(window, 'location', { configurable: true, value: { assign, pathname: '/members/pending', search: '' } })
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ code: 'SIGN_IN_AGAIN' }), { status: 403 }))
    vi.stubGlobal('fetch', fetchMock)
    mount()
    await fireEvent.click(screen.getByRole('button', { name: m['members.admin.invite.pending.revokeNamed']({ name: 'Ada Example' }) }))
    const dialog = screen.getByRole('dialog')
    const buttons = within(dialog).getAllByRole('button')
    await fireEvent.click(buttons[buttons.length - 1]!)
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/auth/confirm?returnTo=%2Fmembers%2Fpending'))
    cleanup()
    mount()
    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // asked again right after the way back: the page stays, and keeps nothing for a later visit
    const again = within(screen.getByRole('dialog')).getAllByRole('button')
    await fireEvent.click(again[again.length - 1]!)
    await waitFor(() => expect(get(signInAgainNotice)).toBe(true))
    expect(assign).toHaveBeenCalledTimes(1)
    cleanup()
    mount()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
