// The notice over an open dialog, as the app renders both: the keyboard reaches it, and Escape still closes the dialog.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { createRawSnippet, tick } from 'svelte'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import Dialog from '$lib/components/ui/dialog/dialog.svelte'
import SignInAgainNotice from './SignInAgainNotice.svelte'
import { signInAgainNotice } from '$lib/auth/sign-in-again'
import { m } from '$lib/i18n/paraglide/messages.js'

afterEach(() => {
  cleanup()
  signInAgainNotice.set(false)
})

describe('SignInAgainNotice over a dialog', () => {
  it('keeps the focus where it is, is reached with Tab, and Escape closes the dialog', async () => {
    const onClose = vi.fn()
    const children = createRawSnippet(() => ({ render: () => '<button type="button">delete</button>' }))
    render(SignInAgainNotice)
    render(Dialog, { props: { open: true, onClose, children, 'aria-label': 'x' } })
    await Promise.resolve()
    const inDialog = screen.getByRole('button', { name: 'delete' })
    expect(document.activeElement).toBe(inDialog)

    signInAgainNotice.set(true)
    await tick()
    expect(document.activeElement).toBe(inDialog)

    await fireEvent.keyDown(inDialog, { key: 'Tab' })
    const again = screen.getByRole('button', { name: m['auth.signInAgainAction']() })
    expect(document.activeElement).toBe(again)

    await fireEvent.keyDown(again, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
