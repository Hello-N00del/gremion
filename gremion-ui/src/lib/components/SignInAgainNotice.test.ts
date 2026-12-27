import { describe, it, expect, afterEach, vi } from 'vitest'
import { tick } from 'svelte'
import { get } from 'svelte/store'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import SignInAgainNotice from './SignInAgainNotice.svelte'
import { signInAgainNotice } from '$lib/auth/sign-in-again'
import { m } from '$lib/i18n/paraglide/messages.js'

afterEach(() => {
  cleanup()
  signInAgainNotice.set(false)
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

const show = async () => {
  render(SignInAgainNotice)
  signInAgainNotice.set(true)
  await tick()
}

describe('SignInAgainNotice', () => {
  it('shows nothing until it is asked for, then says that signing in again did not take effect, and can be closed', async () => {
    render(SignInAgainNotice)
    expect(screen.queryByRole('alert')).toBeNull()
    signInAgainNotice.set(true)
    await tick()
    expect(screen.getByRole('alert').textContent).toContain(m['auth.signInAgainNoEffect']())
    await fireEvent.click(screen.getByRole('button', { name: m['auth.signInAgainDismiss']() }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(get(signInAgainNotice)).toBe(false)
  })

  it('offers to sign in again: to the confirm page, and back to this path and query', async () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { pathname: '/polls/1', search: '?tab=2', assign })
    await show()
    await fireEvent.click(screen.getByRole('button', { name: m['auth.signInAgainAction']() }))
    expect(assign).toHaveBeenCalledWith(`/auth/confirm?returnTo=${encodeURIComponent('/polls/1?tab=2')}`)
  })

  it('is marked to be reachable from an open dialog, and takes no focus when it appears', async () => {
    const before = document.body.appendChild(document.createElement('button'))
    before.focus()
    await show()
    expect(screen.getByRole('alert').hasAttribute('data-modal-companion')).toBe(true)
    expect(document.activeElement).toBe(before)
    before.remove()
  })

  it('sits at the bottom, above the safe area, so the top of a dialog stays free', async () => {
    await show()
    const classes = screen.getByRole('alert').className
    expect(classes).toContain('bottom-[calc(1rem_+_env(safe-area-inset-bottom,_0px))]')
    expect(classes).not.toMatch(/(^|\s)top-/)
  })
})
