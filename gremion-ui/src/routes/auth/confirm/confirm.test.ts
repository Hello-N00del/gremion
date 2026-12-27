import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/svelte'

const signIn = vi.fn()
vi.mock('@auth/sveltekit/client', () => ({ signIn: (...a: unknown[]) => signIn(...a) }))

import Page from './+page.svelte'
import { load } from './+page.server'

const props = (returnTo: string) => ({ props: { data: { returnTo } } }) as unknown as { props: never }

beforeEach(() => signIn.mockReset())

describe('confirm page', () => {
  test('asks Keycloak for a fresh password sign-in, without an acr value', () => {
    render(Page, props('/members/committees'))
    expect(signIn).toHaveBeenCalledWith('keycloak', { callbackUrl: '/members/committees' }, { prompt: 'login', max_age: '0' })
  })

  test('says what happens, addressing the person with "du"', () => {
    const { container } = render(Page, props('/'))
    const text = container.textContent ?? ''
    expect(text).toContain('Bitte bestätige mit deinem Passwort')
    expect(text).toContain('Danach versuchst du es noch einmal.')
  })
})

describe('confirm load', () => {
  const run = (qs: string) =>
    load({ url: new URL(`http://localhost/auth/confirm${qs}`), locals: {} } as never) as Promise<{ returnTo: string }>

  test('keeps a same-origin path', async () => {
    expect((await run('?returnTo=/members%3Fx%3D1')).returnTo).toBe('/members?x=1')
    expect((await run('')).returnTo).toBe('/')
  })

  test('falls back to / for every off-site form', async () => {
    for (const evil of ['//evil.com', 'https://evil.com', '/%5Cevil.com', '/%09/evil.com', '/.//evil.com', '/%252f/evil.com']) {
      expect((await run(`?returnTo=${evil}`)).returnTo, evil).toBe('/')
    }
  })
})
