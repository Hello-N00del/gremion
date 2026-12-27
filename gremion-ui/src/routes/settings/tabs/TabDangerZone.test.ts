import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/svelte'

// F1-FIX-10-K / K2#9: the reset button PATCHed a hard-coded finance/elections
// module set (modules the kernel no longer ships) and only merged; the "Alle
// Daten löschen" dialog collected an admin password for an endpoint that always
// answers 501. Reset is a server action now; the dead wipe dialog is gone.
import TabDangerZone from './TabDangerZone.svelte'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('TabDangerZone.svelte (K2#9)', () => {
  it('has no wipe button or password field for an action that is not implemented', () => {
    const { container } = render(TabDangerZone)
    expect(screen.queryByRole('button', { name: /Alle Daten löschen/ })).toBeNull()
    expect(container.querySelector('input[type="password"]')).toBeNull()
    // the explanation of the real path stays
    expect(container.textContent).toMatch(/auf dem Server/)
    expect(container.textContent).not.toMatch(/CLI/)
  })

  it('resets through the server action, with no module ids in the client request', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    render(TabDangerZone)

    await fireEvent.click(screen.getByRole('button', { name: 'Konfiguration zurücksetzen' }))
    await fireEvent.input(screen.getByLabelText(/Bestätigung/), { target: { value: 'ZURÜCKSETZEN' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Zurücksetzen' }))

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/settings/reset')
    expect(init.method).toBe('POST')
    const sent = typeof init.body === 'string' ? init.body : ''
    expect(sent).not.toMatch(/finance|elections/)
    expect(JSON.parse(sent)).toEqual({ confirm: 'ZURÜCKSETZEN' })
    expect(await screen.findByText('Konfiguration zurückgesetzt.')).toBeTruthy()
  })

  it('shows the server error instead of a success message when the reset fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'Zurücksetzen fehlgeschlagen.' }), { status: 500 })),
    )
    render(TabDangerZone)
    await fireEvent.click(screen.getByRole('button', { name: 'Konfiguration zurücksetzen' }))
    await fireEvent.input(screen.getByLabelText(/Bestätigung/), { target: { value: 'ZURÜCKSETZEN' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Zurücksetzen' }))
    expect(await screen.findByText('Zurücksetzen fehlgeschlagen.')).toBeTruthy()
    expect(screen.queryByText('Konfiguration zurückgesetzt.')).toBeNull()
  })

  // StuRaOS#581: the server leaves a council-switched-off module off and says so in `heldBack`.
  async function resetWith(payload: unknown) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })))
    render(TabDangerZone)
    await fireEvent.click(screen.getByRole('button', { name: 'Konfiguration zurücksetzen' }))
    await fireEvent.input(screen.getByLabelText(/Bestätigung/), { target: { value: 'ZURÜCKSETZEN' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Zurücksetzen' }))
    return await screen.findByText('Konfiguration zurückgesetzt.')
  }

  it('names the modules that stay off after the reset, inside the announced status region', async () => {
    const success = await resetWith({ success: true, data: {}, heldBack: ['calendar'] })
    const region = success.closest('[role="status"]') as HTMLElement
    expect(region).not.toBeNull()
    const notice = region.querySelector('[data-testid="reset-heldback-notice"]') as HTMLElement
    expect(notice).not.toBeNull()
    expect(notice.textContent).toContain('calendar')
    expect(notice.textContent).toMatch(/bleibt ausgeschaltet/)
    expect(notice.textContent).toMatch(/Modulschalter/)
  })

  it('shows no held-back notice when heldBack is empty or missing', async () => {
    const success = await resetWith({ success: true, data: {}, heldBack: [] })
    expect(success.closest('[role="status"]')?.querySelector('[data-testid="reset-heldback-notice"]')).toBeNull()
  })

  it('shows no held-back notice when heldBack is missing', async () => {
    const success = await resetWith({ success: true, data: {} })
    expect(success.closest('[role="status"]')?.querySelector('[data-testid="reset-heldback-notice"]')).toBeNull()
  })

  it('ignores a heldBack value that is not an array of strings, without throwing', async () => {
    const success = await resetWith({ success: true, data: {}, heldBack: { calendar: true } })
    expect(success.closest('[role="status"]')?.querySelector('[data-testid="reset-heldback-notice"]')).toBeNull()
  })

  it('keeps only the string entries of a mixed heldBack array', async () => {
    const success = await resetWith({ success: true, data: {}, heldBack: ['calendar', 7, null, { x: 1 }, ''] })
    const notice = success.closest('[role="status"]')?.querySelector('[data-testid="reset-heldback-notice"]') as HTMLElement
    expect(notice.textContent).toContain('calendar')
    expect(notice.textContent).not.toMatch(/\[object|null|undefined|7/)
  })
})

describe('TabDangerZone.svelte: sign in again', () => {
  it('leaves for /auth/confirm instead of showing an error', async () => {
    const real = window.location
    const assign = vi.fn()
    Object.defineProperty(window, 'location', { configurable: true, value: { assign, pathname: '/settings', search: '?tab=gefahrenzone' } })
    try {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'SIGN_IN_AGAIN' }), { status: 403 })))
      render(TabDangerZone)
      await fireEvent.click(screen.getByRole('button', { name: 'Konfiguration zurücksetzen' }))
      await fireEvent.input(screen.getByLabelText(/Bestätigung/), { target: { value: 'ZURÜCKSETZEN' } })
      await fireEvent.click(screen.getByRole('button', { name: 'Zurücksetzen' }))
      await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/auth/confirm?returnTo=%2Fsettings%3Ftab%3Dgefahrenzone'))
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: real })
    }
  })
})
