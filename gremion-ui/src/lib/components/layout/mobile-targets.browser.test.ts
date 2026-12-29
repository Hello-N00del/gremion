/**
 * Touch targets in the shell on a phone: the top bar and the navigation drawer, on the main pages (real Chromium).
 *
 * Operator rule: below 640 px every control has a hit area of at least 44 x 44 CSS px. The page suites mount a page
 * without the shell, so they cannot see the shell's own controls: the breadcrumb link to the start page ("Portal") is
 * visible on the overview and was 16 px high. This suite mounts the real AppShell (the fixture the other shell suites
 * use) at the five main routes and measures everything outside the page content, with the drawer closed and open.
 */
import '../../../app.css'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage } from 'vitest/browser'
import ShellFixture from './fixtures/ShellFixture.svelte'
import { FIXTURE_NAV, nextFrame } from './fixtures/shell-harness'
import { countTargets, undersizedTargets } from '$lib/test/touch-targets'

const pageState = vi.hoisted(() => ({ url: new URL('http://localhost/'), data: {} as Record<string, unknown> }))
vi.mock('$app/state', () => ({ page: pageState }))

const ROUTES = ['/', '/calendar', '/protokolle', '/tasks', '/members']
const COUNTS = { approvals: 3, liveVotes: 0, unread: 5 }
let measured = 0

const inChrome = (el: Element) => el.closest('#main-content') !== null

const MINUTES_LIST = '/members/committees/c/protokolle'
const MINUTES = `${MINUTES_LIST}/42`

async function mount(path: string, width: number, data: Record<string, unknown> = {}) {
  await vpage.viewport(width, 800)
  pageState.url = new URL('http://localhost' + path)
  // the minutes' own number is dropped here, as the route parameter does it in the app
  pageState.data = { instanceState: 'degraded', crumbOverrides: { '42': null }, ...data }
  render(ShellFixture, { props: { nav: FIXTURE_NAV, activeHref: path, counts: COUNTS } })
  await nextFrame()
}

const stopNavigation = (e: MouseEvent) => {
  if (e.target instanceof Element && e.target.closest('a[href]')) e.preventDefault()
}

beforeEach(() => {
  try {
    localStorage.clear()
  } catch {
    /* private mode */
  }
  document.documentElement.className = ''
  document.documentElement.lang = 'de'
  document.addEventListener('click', stopNavigation, true)
})
afterEach(() => {
  cleanup()
  document.removeEventListener('click', stopNavigation, true)
})
afterAll(() => {
  // A guard that measured nothing passes vacuously.
  if (measured === 0) throw new Error('shell mobile target suite measured nothing')
})

describe('the shell below 640 px: every control is a 44 x 44 target', () => {
  for (const width of [375, 320]) {
    for (const path of ROUTES) {
      test(`${width} px, ${path}: top bar`, async () => {
        await mount(path, width)
        const bar = document.querySelector<HTMLElement>('header.topbar')!
        expect(countTargets(bar), 'the bar has controls to measure').toBeGreaterThan(1)
        measured++
        expect(undersizedTargets(bar, { ignore: inChrome })).toEqual([])
      })

      test(`${width} px, ${path}: open navigation drawer`, async () => {
        await mount(path, width)
        document.querySelector<HTMLButtonElement>('.nav-hamburger')!.click()
        await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
        await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')!.getBoundingClientRect().left).toBeGreaterThanOrEqual(0))
        const drawer = document.querySelector<HTMLElement>('[role="dialog"]')!
        expect(countTargets(drawer), 'the drawer has links, actions and legal links').toBeGreaterThan(8)
        measured++
        expect(undersizedTargets(drawer)).toEqual([])
      })
    }
  }

  test('375 px, a minutes page: the link back to the list of minutes is visible and a 44 x 44 target', async () => {
    // The minutes have no name of their own, so the last name in the bar is the list above them.
    await mount(MINUTES, 375, { crumbPages: [MINUTES_LIST] })
    const link = document.querySelector<HTMLElement>(`.crumbs a[href="${MINUTES_LIST}"]`)!
    expect(link.getClientRects().length, 'visible on a phone').toBeGreaterThan(0)
    measured++
    const r = link.getBoundingClientRect()
    expect(r.width).toBeGreaterThanOrEqual(43.99)
    expect(r.height).toBeGreaterThanOrEqual(43.99)
    expect(document.querySelector('header.topbar')!.getBoundingClientRect().height, 'the taller link does not grow the bar').toBeLessThan(58)
  })
})

describe('the shell at 1280 px (positive control)', () => {
  test('the compact desktop bar stays compact', async () => {
    await mount('/calendar', 1280)
    measured++
    const root = document.querySelector<HTMLElement>('.crumbs a.root')!
    expect(root.getBoundingClientRect().height).toBeLessThan(30)
  })
})
