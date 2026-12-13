// The step-up page under the OTP-or-deny realm flow (wiki page Sign-in-and-rights <https://github.com/Hello-N00del/gremion/wiki/Sign-in-and-rights> "The realm flow is OTP-or-deny"):
// Keycloak never enrols a TOTP inside the step-up; a user without a second factor is REFUSED, and the
// gremion login theme's error page sends that refusal back here as ?error=no-second-factor
// (services/kernel-api/test/keycloak/stepup-deny.int.test.ts proves that half on a real Keycloak).
// The page must then say so plainly, link Settings > Profil (where the app starts the Keycloak
// one-time-code setup; the Keycloak account console is not used), and NOT bounce into Keycloak
// again (that would be refused again).
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/svelte'

const signIn = vi.fn()
vi.mock('@auth/sveltekit/client', () => ({ signIn: (...a: unknown[]) => signIn(...a) }))

import Page from './+page.svelte'
import { load } from './+page.server'

type Data = { returnTo: string; secondFactorMissing: boolean }
const props = (over: Partial<Data> = {}) =>
  ({ props: { data: { returnTo: '/finance', secondFactorMissing: false, ...over } } }) as unknown as { props: never }
const hrefs = (c: HTMLElement) => Array.from(c.querySelectorAll('a')).map((a) => a.getAttribute('href'))

beforeEach(() => signIn.mockReset())

describe('step-up page', () => {
  test('requests loa2 from Keycloak', () => {
    render(Page, props())
    expect(signIn).toHaveBeenCalledWith('keycloak', { callbackUrl: '/finance' }, { acr_values: 'loa2', max_age: '300' })
  })

  test('the refusal notice (?error=no-second-factor) is plain, links Settings > Profil and does NOT bounce back into Keycloak', () => {
    const { container } = render(Page, props({ secondFactorMissing: true }))
    expect(signIn).not.toHaveBeenCalled()
    const text = container.textContent ?? ''
    expect(text).toMatch(/Zweiter Faktor erforderlich/)
    expect(text).toMatch(/Authenticator/)
    expect(text).toMatch(/Zwei-Faktor-Code neu einrichten/)
    expect(hrefs(container)).toContain('/settings/profil')
    expect(hrefs(container)).toContain('/finance')
  })

  test('links nothing of the Keycloak account console', () => {
    const { container } = render(Page, props({ secondFactorMissing: true }))
    expect(hrefs(container).filter((h) => /\/account(\/|$|\?)/.test(h ?? ''))).toEqual([])
  })
})

describe('step-up load', () => {
  const run = (qs: string) =>
    load({ url: new URL(`http://localhost/auth/step-up${qs}`), locals: {} } as never) as Promise<Record<string, unknown>>

  test('flags the refusal notice only for error=no-second-factor', async () => {
    expect((await run('?error=no-second-factor')).secondFactorMissing).toBe(true)
    expect((await run('')).secondFactorMissing).toBe(false)
    expect((await run('?error=other')).secondFactorMissing).toBe(false)
  })

  test('hands no account-console url to the page', async () => {
    expect(await run('')).not.toHaveProperty('accountUrl')
  })

  test('keeps the open-redirect guard on returnTo', async () => {
    expect((await run('?returnTo=//evil.com')).returnTo).toBe('/')
    expect((await run('?returnTo=/finance')).returnTo).toBe('/finance')
    expect((await run('?returnTo=/finance%3Fx%3D1%23a')).returnTo).toBe('/finance?x=1#a')
  })

  test('returnTo is a link on the notice: backslash and control-character variants that resolve off-site fall back to /', async () => {
    for (const evil of ['/%5Cevil.com', '/%5C%09/evil.com', '/%09/evil.com', 'https://evil.com', '%5C%5Cevil.com']) {
      expect((await run(`?error=no-second-factor&returnTo=${evil}`)).returnTo, evil).toBe('/')
    }
  })

  test('the guard checks the normalised path it returns: dot segments that collapse to a protocol-relative path fall back to /', async () => {
    for (const evil of ['/.//evil.com', '/%2e//evil.com', '/..//evil.com', '/a/..//evil.com']) {
      expect((await run(`?returnTo=${evil}`)).returnTo, evil).toBe('/')
    }
    expect((await run('?returnTo=/a/../finance')).returnTo).toBe('/finance')
  })

  test('encoded slashes in the path (decoded once by the query parser) fall back to /', async () => {
    for (const evil of ['/%252f/evil.com', '/%252F/evil.com', '/%255c/evil.com', '/a/%252f%252fevil.com']) {
      expect((await run(`?returnTo=${evil}`)).returnTo, evil).toBe('/')
    }
  })
})
