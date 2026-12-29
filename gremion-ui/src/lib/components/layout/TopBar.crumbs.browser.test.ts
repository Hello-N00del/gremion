/**
 * The top bar's path in the real shell (real Chromium): a long path gives way before the search field does, nothing
 * overflows on a narrow screen, and a link can be told from the current page.
 */
import '../../../app.css'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage, userEvent } from 'vitest/browser'
import ShellFixture from './fixtures/ShellFixture.svelte'
import { FIXTURE_NAV, nextFrame } from './fixtures/shell-harness'
import { NAV_CLASS_EXPANDED, TOPBAR_LIVE_MAX_WIDTH } from './nav-constants'

const pageState = vi.hoisted(() => ({ url: new URL('http://localhost/'), data: {} as Record<string, unknown> }))
vi.mock('$app/state', () => ({ page: pageState }))

const LONG = 'Ausschuss für studentische Angelegenheiten und Hochschulpolitik'
const COMMITTEE = '/members/committees/c'
const MINUTES_NEW = `${COMMITTEE}/protokolle/new`
const MINUTES_DATA = {
  crumbOverrides: { committees: null, c: LONG },
  crumbPages: ['/members', COMMITTEE, `${COMMITTEE}/protokolle`],
}
// Ten folders below the documents, each with a long name.
const FOLDERS = Array.from({ length: 10 }, (_, i) => `Sitzungsunterlagen-${i}`)
const DEEP = `/files/${FOLDERS.join('/')}`
const DEEP_DATA = { crumbPages: ['/files', ...FOLDERS.slice(0, -1).map((_, i) => `/files/${FOLDERS.slice(0, i + 1).join('/')}`)] }

let measured = 0

async function mount(path: string, width: number, data: Record<string, unknown>, withModules = false) {
  await vpage.viewport(width, 800)
  pageState.url = new URL('http://localhost' + path)
  pageState.data = { instanceState: 'degraded', ...data }
  render(ShellFixture, { props: { nav: FIXTURE_NAV, activeHref: path, withModules } })
  await nextFrame()
}

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const names = () => [...document.querySelectorAll<HTMLElement>('.crumbs li > :not(.sep)')]
const shown = (el: Element) => el.getClientRects().length > 0
const cut = (el: HTMLElement) => el.scrollWidth > el.clientWidth + 1

/** Everything visible in the bar ends inside the bar, and the page does not scroll sideways. */
function overflow(): string[] {
  const bar = $('header.topbar').getBoundingClientRect()
  const out = [...document.querySelectorAll<HTMLElement>('header.topbar *')]
    .filter((el) => shown(el) && !el.closest('.sr-only, .inst-txt') && el.getBoundingClientRect().right > bar.right + 0.5)
    .map((el) => `${el.tagName}.${el.className}`)
  if (document.documentElement.scrollWidth > window.innerWidth) out.push('the page scrolls sideways')
  return out
}

beforeEach(() => {
  try {
    localStorage.clear()
  } catch {
    /* private mode */
  }
  document.documentElement.className = ''
  document.documentElement.lang = 'de'
})
afterEach(cleanup)
afterAll(() => {
  // A guard that measured nothing passes vacuously.
  if (measured === 0) throw new Error('top bar path suite measured nothing')
})

describe('a long path in the top bar', () => {
  test('850 px: the search field keeps a usable width, the names in the middle are cut, the current page is whole', async () => {
    await mount(MINUTES_NEW, 850, MINUTES_DATA)
    measured++
    expect($('.topbar .search').getBoundingClientRect().width).toBeGreaterThanOrEqual(179.5)
    expect(cut($('.topbar .search .k')), 'the shortcut hint is whole').toBe(false)
    const long = $(`.crumbs a[href="${COMMITTEE}"]`)
    expect(cut(long), 'the long committee name is cut').toBe(true)
    expect(getComputedStyle(long).textOverflow).toBe('ellipsis')
    expect(long.title).toBe(LONG)
    expect(long.textContent).toBe(LONG)
    const current = $('.crumbs [aria-current="page"]')
    expect(shown(current) && !cut(current), 'the current page reads whole').toBe(true)
    expect(current.getBoundingClientRect().height, 'on one line').toBeLessThan(30)
    expect($('header.topbar').getBoundingClientRect().height, 'the bar does not grow').toBeLessThan(58)
    expect(overflow()).toEqual([])
  })

  test('850 px, a long name on the current page: it wraps and reads whole, nothing leaves the bar', async () => {
    await mount(COMMITTEE, 850, MINUTES_DATA)
    measured++
    const current = $('.crumbs [aria-current="page"]')
    expect(current.textContent).toBe(LONG)
    expect(cut(current)).toBe(false)
    expect($('.topbar .search').getBoundingClientRect().width).toBeGreaterThanOrEqual(179.5)
    expect(overflow()).toEqual([])
  })

  for (const width of [768, 850, 1024]) {
    test(`${width} px, ten folders deep: nothing leaves the bar and every name keeps some width`, async () => {
      await mount(DEEP, width, DEEP_DATA)
      measured++
      expect(overflow()).toEqual([])
      expect($('.topbar .search').getBoundingClientRect().width).toBeGreaterThanOrEqual(179.5)
      expect(names().filter(shown).filter((el) => el.getBoundingClientRect().width < 12).map((el) => el.textContent)).toEqual([])
    })
  }

  test('1280 px: a short path is not cut and the search field has its full width', async () => {
    await mount('/members/committees/c', 1280, { crumbOverrides: { committees: null, c: 'Finanzausschuss' }, crumbPages: ['/members'] })
    measured++
    expect(names().filter(shown).filter(cut)).toEqual([])
    expect($('.topbar .search').getBoundingClientRect().width).toBeGreaterThanOrEqual(259.5)
  })

  for (const width of [320, 375, 767]) {
    test(`${width} px: only the current page is named and nothing overflows`, async () => {
      await mount(COMMITTEE, width, MINUTES_DATA)
      measured++
      const visible = [...document.querySelectorAll('.crumbs li *')].filter(shown).map((el) => el.textContent!.trim())
      expect(visible).toEqual([LONG])
      expect(overflow()).toEqual([])
    })
  }
})

describe('the fullest bar: the menu expanded, every slot filled and the instance badge', () => {
  for (const width of [768, 850, 1024]) {
    test(`${width} px: nothing leaves the bar, and path and search field both keep some room`, async () => {
      document.documentElement.classList.add(NAV_CLASS_EXPANDED)
      await mount(MINUTES_NEW, width, MINUTES_DATA, true)
      measured++
      expect(document.documentElement.classList.contains(NAV_CLASS_EXPANDED), 'the menu stayed expanded').toBe(true)
      expect($('.nav-col').getBoundingClientRect().width).toBeGreaterThan(150)
      expect(overflow()).toEqual([])
      expect($('.crumbs').getBoundingClientRect().width).toBeGreaterThanOrEqual(70)
      // the fixture fills the body switcher too: at 768 px little is left, but more than the field's bare icon (22 px)
      expect($('.topbar .search').getBoundingClientRect().width).toBeGreaterThanOrEqual(50)
      expect($('header.topbar').getBoundingClientRect().height).toBeLessThan(100)
      // the fixture's call label is longer than the slot's cap
      expect($('[data-topbar-slot="liveCall"]').getBoundingClientRect().width).toBeLessThanOrEqual(TOPBAR_LIVE_MAX_WIDTH + 0.5)
    })
  }
})

describe('a link in the path', () => {
  for (const theme of ['light', 'dark']) {
    test(`${theme}: at rest it differs from the current page by weight; with keyboard focus it is underlined and ringed`, async () => {
      document.documentElement.classList.toggle('dark', theme === 'dark')
      await mount(MINUTES_NEW, 1280, MINUTES_DATA)
      measured++
      const link = $<HTMLAnchorElement>(`.crumbs a[href="${COMMITTEE}"]`)
      const current = $('.crumbs [aria-current="page"]')
      expect(Number(getComputedStyle(current).fontWeight)).toBeGreaterThan(Number(getComputedStyle(link).fontWeight))
      expect(getComputedStyle(link).textDecorationLine).toBe('none')
      $<HTMLAnchorElement>('.crumbs a[href="/members"]').focus()
      await userEvent.tab()
      expect(document.activeElement).toBe(link)
      const style = getComputedStyle(link)
      expect(style.textDecorationLine).toBe('underline')
      expect(style.outlineStyle).toBe('solid')
      expect(parseFloat(style.outlineWidth)).toBeGreaterThanOrEqual(2)
      // no ancestor between the link and the bar clips the ring
      for (let el = link.parentElement; el && !el.matches('header.topbar'); el = el.parentElement) {
        expect(getComputedStyle(el).overflow, el.className).toBe('visible')
      }
    })
  }
})
