// @vitest-environment node
//
// locale-en unit, WCAG 3.1.2: the top bar's controls carry the chrome's language when it differs
// from the page's. The instance badge keeps its German wording ("INSTANZ · ...", a label the
// catalogue does not reach), so inside the link that is marked English for its title the text is
// marked German instead of being read with English pronunciation.
import { describe, expect, test, vi } from 'vitest'
import { render } from 'svelte/server'

vi.mock('$app/environment', () => ({ browser: false, building: false, dev: true, version: 'test' }))
vi.mock('$app/navigation', () => ({ goto: vi.fn() }))
vi.mock('$app/state', () => ({
  page: { url: new URL('https://pilot.test/settings'), data: { instanceState: 'degraded' }, route: { id: '/settings' }, params: {} }
}))
// The unit project resolves Svelte's client build, where onMount is refused outside a component.
vi.mock('svelte', async (importOriginal) => ({ ...(await importOriginal<typeof import('svelte')>()), onMount: () => {} }))
vi.hoisted(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    }
  })
})

import TopBar from './TopBar.svelte'
import { paraglideMiddleware } from '../../i18n/paraglide/server.js'
import { defineCustomServerStrategy } from '../../i18n/paraglide/runtime.js'
import { GREMION_STRATEGY, type Locale } from '../../i18n/locale'
import { fragmentsOf } from '../../i18n/lang-marks.testkit'

const localeOf = new WeakMap<Request, Locale>()
defineCustomServerStrategy(GREMION_STRATEGY, { getLocale: (request) => (request ? localeOf.get(request) : undefined) })

async function topbar(locale: Locale, lang?: string): Promise<string> {
  const request = new Request('https://pilot.test/settings')
  localeOf.set(request, locale)
  const response = await paraglideMiddleware(request, () => new Response(render(TopBar, { props: { nav: [], lang } }).body))
  return await response.text()
}

describe('top bar language marks', () => {
  // fu22-english-complete: the badge text is a catalogue message (topbar.instanceState, the state labels
  // instance.<state>.label) too, so it reads English inside the link marked English; nothing in it is German.
  test('en: the instance badge is English for its title and for its text, and carries no German mark', async () => {
    const html = await topbar('en', 'en')
    expect(html).toMatch(/<a href="\/systemstatus"[^>]*\blang="en"[^>]*title="Provisioning &amp; convergence/)
    expect(html).toMatch(/<span class="inst-txt[^"]*">INSTANCE · Limited<\/span>/)
    expect(html).not.toMatch(/INSTANZ/)
  })

  test('en: the search button, theme toggle and logout carry lang="en"', async () => {
    const html = await topbar('en', 'en')
    expect(html.match(/lang="en"/g)?.length ?? 0).toBeGreaterThanOrEqual(4)
  })

  test('en: the breadcrumb label is marked English, the section names follow the bar (English), the brand stays German', async () => {
    const fragments = fragmentsOf(await topbar('en', 'en'))
    const label = fragments.find((f) => f.where.endsWith('[aria-label]') && f.where.startsWith('<nav.crumbs'))
    expect(label, 'the breadcrumb nav label is rendered').toBeDefined()
    expect(label!.lang).toBe('en')
    // fu22-english-complete: the route folder names come from the catalogue (crumbs.<segment>) in the bar's language.
    expect(fragments.find((f) => f.text === 'Settings'), 'the section name is English').toBeDefined()
    expect(fragments.find((f) => f.text === 'Einstellungen'), 'no German section name').toBeUndefined()
    expect(fragments.find((f) => f.where === '<a.root>')?.lang).toBe('de')
  })

  test('same language as the page: the breadcrumbs carry no lang of their own', async () => {
    const html = await topbar('de', undefined)
    expect(html).toMatch(/<nav class="crumbs[^"]*"[^>]*>/)
    expect(html.match(/<nav class="crumbs[^"]*"[^>]*>/)![0]).not.toContain('lang=')
    expect(fragmentsOf(html).find((f) => f.text === 'Einstellungen')?.lang).toBe('de')
  })
})
