// @vitest-environment node
//
// The top bar's path as markup: a list in a labelled nav, links where a name leads somewhere, the page's own name
// as the current one.
import { JSDOM } from 'jsdom'
import { describe, expect, test, vi } from 'vitest'
import { render } from 'svelte/server'

vi.mock('$app/environment', () => ({ browser: false, building: false, dev: true, version: 'test' }))
vi.mock('$app/navigation', () => ({ goto: vi.fn() }))
const state = vi.hoisted(() => ({
  page: { url: new URL('https://pilot.test/'), data: {} as Record<string, unknown>, route: { id: '/' as string }, params: {} as Record<string, string> },
}))
vi.mock('$app/state', () => ({ page: state.page }))
// The unit project resolves Svelte's client build, where onMount is refused outside a component.
vi.mock('svelte', async (importOriginal) => ({ ...(await importOriginal<typeof import('svelte')>()), onMount: () => {} }))
vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0 })
})

import TopBar from './TopBar.svelte'

const ID = '0b0f6c1e-6d0a-4f0e-9a43-0f7f6f1f2a10'
const committee = `/members/committees/${ID}`

/** The path's nav of the bar at this address, parsed. */
function bar(pathname: string, routeId: string, params: Record<string, string> = {}, data: Record<string, unknown> = {}) {
  Object.assign(state.page, { url: new URL(`https://pilot.test${pathname}`), route: { id: routeId }, params, data })
  const { window } = new JSDOM(render(TopBar, { props: { nav: [] } }).body) as unknown as { window: Window }
  const host = window.document
  return host.querySelector('nav.crumbs')!
}

/** Per list item: the name, where it leads (null: text) and its aria-current. */
const items = (nav: Element) =>
  [...nav.querySelectorAll('ol > li')].map((li) => {
    const name = li.querySelector('a, span:not(.sep)')!
    return [name.textContent!.trim(), name.getAttribute('href'), name.getAttribute('aria-current')]
  })

describe('the top bar path as markup', () => {
  test('a committee page leads back to the members and the start page; the committee is the current page', () => {
    const nav = bar(committee, '/members/committees/[id]', { id: ID }, {
      crumbOverrides: { committees: null, [ID]: 'Finanzausschuss' },
      crumbPages: ['/members'],
    })
    expect(nav.getAttribute('aria-label')).toBeTruthy()
    const [root, ...rest] = items(nav)
    expect(root!.slice(1)).toEqual(['/', null])
    expect(rest).toEqual([
      ['Mitglieder', '/members', null],
      ['Finanzausschuss', null, 'page'],
    ])
  })

  test('the separators are hidden from screen readers and each name carries its full text as title', () => {
    const nav = bar(committee, '/members/committees/[id]', { id: ID }, {
      crumbOverrides: { committees: null, [ID]: 'Ein Gremium mit einem sehr langen Namen' },
      crumbPages: ['/members'],
    })
    const separators = [...nav.querySelectorAll('.sep')]
    expect(separators.map((s) => s.getAttribute('aria-hidden'))).toEqual(['true', 'true'])
    expect(nav.querySelector('[aria-current="page"]')!.getAttribute('title')).toBe('Ein Gremium mit einem sehr langen Namen')
    expect(nav.querySelector('a[href="/members"]')!.getAttribute('title')).toBe('Mitglieder')
  })

  test('on the dashboard the first name is the current page, not a link', () => {
    const nav = bar('/', '/')
    expect(nav.querySelectorAll('a')).toHaveLength(0)
    expect(items(nav)).toHaveLength(1)
    expect(items(nav)[0]!.slice(1)).toEqual([null, 'page'])
  })

  test('a name without an address stays text', () => {
    const nav = bar('/content/lists', '/content/lists')
    expect(items(nav).slice(1)).toEqual([
      ['Inhalte', null, null],
      ['Verteilerlisten', null, 'page'],
    ])
  })

  test('the links are ordinary in-app links, so a page that warns before leaving still does', () => {
    const nav = bar(committee, '/members/committees/[id]', { id: ID }, { crumbPages: ['/members'] })
    const links = [...nav.querySelectorAll('a')]
    expect(links).toHaveLength(2)
    // SvelteKit's router takes such a click and runs beforeNavigate; these attributes would hand it to the browser.
    expect(links.flatMap((a) => a.getAttributeNames().filter((n) => n.startsWith('data-sveltekit') || n === 'target' || n === 'rel'))).toEqual([])
  })
})
