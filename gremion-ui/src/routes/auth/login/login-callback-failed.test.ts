// /auth/login?error=callback is where a failed sign-in callback lands (lib/server/auth/callback-recovery.ts).
// It must NOT bounce straight back to the identity provider on mount: with a live single sign-on session
// and a cause that persists, that would be an endless silent redirect loop. It shows a short German
// notice and a button instead; the button restarts the sign-in with the same-origin guard applied.
const { mockPage } = vi.hoisted(() => ({
  mockPage: { url: new URL('http://localhost/auth/login'), data: {} as Record<string, unknown> }
}))
const { signIn } = vi.hoisted(() => ({ signIn: vi.fn() }))

vi.mock('$app/state', () => ({ page: mockPage }))
vi.mock('@auth/sveltekit/client', () => ({ signIn }))

import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/svelte'
import Page from './+page.svelte'

beforeEach(() => signIn.mockReset())

describe('/auth/login?error=callback', () => {
  test('does not sign in on mount and shows the German notice', () => {
    mockPage.url = new URL('http://localhost/auth/login?error=callback')
    const { getByRole, container } = render(Page)
    expect(signIn).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Anmeldung unterbrochen')
    expect(getByRole('button').textContent).toContain('Erneut anmelden')
  })

  test('the notice does not put the blame on the visitor and says what to do when it repeats', () => {
    mockPage.url = new URL('http://localhost/auth/login?error=callback')
    const { container } = render(Page)
    expect(container.textContent).not.toContain('zu lange offen')
    expect(container.textContent).toContain('Besteht das Problem weiter')
  })

  test('the button restarts the sign-in at the wanted same-origin page', () => {
    mockPage.url = new URL('http://localhost/auth/login?error=callback&callbackUrl=%2Ffinance')
    const { getByRole } = render(Page)
    getByRole('button').click()
    expect(signIn).toHaveBeenCalledWith('keycloak', { callbackUrl: '/finance' })
  })

  test('a foreign callbackUrl falls back to /', () => {
    mockPage.url = new URL('http://localhost/auth/login?error=callback&callbackUrl=https%3A%2F%2Fevil.example%2F')
    const { getByRole } = render(Page)
    getByRole('button').click()
    expect(signIn).toHaveBeenCalledWith('keycloak', { callbackUrl: '/' })
  })

  test('without the parameter the page still signs in on mount (unchanged)', () => {
    mockPage.url = new URL('http://localhost/auth/login')
    render(Page)
    expect(signIn).toHaveBeenCalledTimes(1)
  })
})
