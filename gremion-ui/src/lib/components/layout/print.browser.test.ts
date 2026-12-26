/**
 * Printing (issue 223), in real Chromium with print media emulated through the DevTools protocol.
 *
 * On paper only the content stays: no navigation, top bar or buttons; the document is as tall as its content, so a
 * long page runs over several sheets; black text on white in both themes; nothing wider than an A4 sheet. The screen
 * cases are the control: with screen media everything is displayed as before.
 */
import '../../../app.css'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage, cdp } from 'vitest/browser'
import PrintFixture from './fixtures/PrintFixture.svelte'
import { FIXTURE_NAV, nextFrame } from './fixtures/shell-harness'
import Resolutions from '../../../routes/beschluesse/+page.svelte'

const pageState = vi.hoisted(() => ({ url: new URL('http://localhost/members'), data: {} as Record<string, unknown> }))
vi.mock('$app/state', () => ({ page: pageState }))
vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve(), goto: () => Promise.resolve() }))

/** A4 at 96 dpi less the 12 mm side margins of app.css' @page rule: 186 mm upright, 273 mm on its side. */
const A4_PORTRAIT = 703
const A4_LANDSCAPE = 1032
const HEIGHT = 900
const BLACK = 'rgb(0, 0, 0)'
const PAPER = ['rgba(0, 0, 0, 0)', 'transparent', 'rgb(255, 255, 255)']

async function media(type: 'print' | 'screen') {
  await cdp().send('Emulation.setEmulatedMedia', { media: type })
  await nextFrame()
}

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!
const $$ = <T extends Element = HTMLElement>(sel: string) => Array.from(document.querySelectorAll<T>(sel))
const shown = (el: Element) => el.checkVisibility({ checkVisibilityCSS: true }) && el.getClientRects().length > 0
const name = (el: Element) =>
  `${el.tagName.toLowerCase()}.${el.getAttribute('class') ?? ''} "${(el.textContent ?? '').trim().slice(0, 30)}"`
const rendered = () => $$('body *').filter((el) => shown(el) && !el.closest('svg, .sr-only'))

async function mount(width: number) {
  await vpage.viewport(width, HEIGHT)
  render(PrintFixture, { props: { nav: FIXTURE_NAV } })
  await nextFrame()
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.className = ''
  document.documentElement.lang = 'de'
})
afterEach(async () => {
  cleanup()
  document.documentElement.className = ''
  // The page is shared with the other browser suites: back to screen media.
  await cdp().send('Emulation.setEmulatedMedia', { media: '' })
})

describe.each([
  ['upright', A4_PORTRAIT],
  ['landscape', A4_LANDSCAPE]
])('A4 %s (%i px), print media', (_, width) => {
  test('the control: print media is emulated', async () => {
    await mount(width)
    expect(matchMedia('print').matches).toBe(false)
    await media('print')
    expect(matchMedia('print').matches).toBe(true)
  })

  test('navigation, top bar, buttons and the rest of the interface are not displayed, content is', async () => {
    await mount(width)
    await media('print')
    const interfaceParts = ['.nav-col', '.topbar', '.nav-hamburger'].flatMap((s) => $$(s)).concat($$('[data-print="hide"]'))
    expect(interfaceParts.length).toBe(22)
    expect(interfaceParts.filter((el) => el.checkVisibility() && el.getClientRects().length > 0 && el.getBoundingClientRect().height > 0).map(name)).toEqual([])
    const content = $$('[data-print="keep"]')
    expect(content.length).toBeGreaterThan(100)
    expect(content.filter((el) => !shown(el)).map(name)).toEqual([])
  })

  test('the document is as tall as its content, and nothing clips or scrolls', async () => {
    await mount(width)
    await media('print')
    const last = $('[data-testid="long-table"] tbody tr:last-child').getBoundingClientRect()
    expect(last.bottom).toBeGreaterThan(3 * HEIGHT)
    expect(document.documentElement.scrollHeight).toBeGreaterThanOrEqual(Math.floor(last.bottom))
    const clipping = rendered()
      .filter((el) => !el.matches('input, textarea, select'))
      .filter((el) => getComputedStyle(el).overflowY !== 'visible' || getComputedStyle(el).overflowX !== 'visible')
    expect(clipping.map(name)).toEqual([])
    for (const sel of ['.app-shell', '.app-main', '[data-testid="scroll-box"]', '[data-testid="long-textarea"]']) {
      expect.soft($(sel).scrollHeight - $(sel).clientHeight, `${sel} holds content back`).toBeLessThanOrEqual(1)
    }
  })

  test('nothing is wider than the page, and truncated text is shown in full', async () => {
    await mount(width)
    await media('print')
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
    expect(
      rendered()
        .filter((el) => el.getBoundingClientRect().right > width + 0.5)
        .map((el) => `${name(el)} right=${el.getBoundingClientRect().right.toFixed(0)}`)
    ).toEqual([])
    const truncated = $$('[data-testid="truncated"]')
    expect(truncated.length).toBe(2)
    for (const el of truncated) {
      expect.soft(el.scrollWidth - el.clientWidth, name(el)).toBeLessThanOrEqual(1)
      expect.soft(getComputedStyle(el).whiteSpace, name(el)).toBe('normal')
    }
    expect($$('.tbl-row > div').filter((el) => el.getBoundingClientRect().width < 60).map(name)).toEqual([])
  })

  test.each([
    ['light', ''],
    ['dark', 'dark'],
    ['dark, colour-blind palette', 'dark cb-by']
  ])('black text on white without shadows or backgrounds: %s theme', async (__, classes) => {
    document.documentElement.className = classes
    await mount(width)
    await media('print')
    const all = [document.documentElement, document.body, ...rendered()]
    const offenders: string[] = []
    for (const el of all) {
      const cs = getComputedStyle(el)
      if (el.textContent?.trim() && cs.color !== BLACK) offenders.push(`${name(el)} color ${cs.color}`)
      // A native control paints itself; every other box leaves the paper white.
      if (!el.matches('input') && !PAPER.includes(cs.backgroundColor)) offenders.push(`${name(el)} background ${cs.backgroundColor}`)
      if (cs.backgroundImage !== 'none' && !el.matches('input, select')) offenders.push(`${name(el)} background image`)
      if (cs.boxShadow !== 'none') offenders.push(`${name(el)} shadow ${cs.boxShadow}`)
      if (cs.opacity !== '1') offenders.push(`${name(el)} opacity ${cs.opacity}`)
    }
    expect(offenders.slice(0, 20)).toEqual([])
    expect(getComputedStyle(document.documentElement).backgroundColor).toBe('rgb(255, 255, 255)')
    expect(getComputedStyle($('[data-testid="content-link"]')).textDecorationLine).toBe('underline')
    // A switch shows its state by colour alone: on paper it is the native checkbox, which shows a tick.
    expect(getComputedStyle($('.set-switch')).appearance).toBe('auto')
  })
})

test('an open navigation drawer is not printed, and its scroll lock does not cut the page off', async () => {
  await mount(A4_PORTRAIT)
  $<HTMLButtonElement>('.nav-hamburger').click()
  await vi.waitFor(() => expect($('.nav-drawer')).toBeTruthy())
  await media('print')
  expect(shown($('.nav-drawer'))).toBe(false)
  expect(shown($('.nav-scrim'))).toBe(false)
  expect(getComputedStyle(document.body).overflowY).toBe('visible')
})

test.each([A4_PORTRAIT, A4_LANDSCAPE])('screen media at %i px: everything is displayed as before', async (width) => {
  document.documentElement.className = 'dark'
  await mount(width)
  await media('screen')
  expect(matchMedia('print').matches).toBe(false)
  expect(shown($('.topbar'))).toBe(true)
  expect(shown($('.nav-col'))).toBe(width === A4_LANDSCAPE)
  expect($$('[data-print="hide"]').filter((el) => !el.matches('[data-print="hide"]:empty') && el.getClientRects().length === 0).map(name)).toEqual([])
  expect($('.app-shell').getBoundingClientRect().height).toBe(HEIGHT)
  expect(getComputedStyle($('.app-shell')).overflowY).toBe('hidden')
  expect(getComputedStyle($('.app-main')).overflowY).toBe('auto')
  expect(getComputedStyle($('[data-testid="scroll-box"]')).overflowY).toBe('auto')
  expect(getComputedStyle($('p[data-testid="truncated"]')).whiteSpace).toBe('nowrap')
  expect(getComputedStyle($('.tbl-row')).gridTemplateColumns.split(' ')[0]).toBe('130px')
  expect(getComputedStyle($('.set-switch')).appearance).toBe('none')
  expect(getComputedStyle($('h1')).color).not.toBe(BLACK)
})

describe('the resolution list on an upright A4 sheet', () => {
  const RESOLUTION = 'Der Vorstand beschließt, die Mittel für die Einführungswoche freizugeben und bis Semesterende abzurechnen.'
  const data = {
    isAdmin: false,
    challenges: [],
    challengesUnavailable: false,
    beschluesseUnavailable: false,
    found: 120,
    available: 120,
    page: 2,
    pages: 3,
    filters: { q: '', committee: '', result: '', year: '' },
    committees: [{ id: 'c1', name: 'Vorstand' }],
    years: ['2026'],
    hasUntallied: false,
    hasMemberRole: true,
    beschluesse: [1, 2].map((i) => ({
      id: `r${i}`,
      nr: `B-2026-00${i}`,
      outcome: i === 1 ? 'passed' : 'rejected',
      result: 'passed',
      protocolId: 'p1',
      globalNr: `B-2026-00${i}`,
      sequenceNr: i,
      text: RESOLUTION,
      protocolTitle: 'Protokoll der Sitzung des Vorstands',
      committeeId: 'c1',
      committeeName: 'Vorstand',
      meetingDate: '2026-12-01',
      adoptionMode: 'vote',
      votesYes: 5,
      votesNo: 1,
      votesAbstain: 0,
      openChallengeCount: i - 1
    }))
  }

  test('every resolution is printed in full, inside the page, without its button', async () => {
    await vpage.viewport(A4_PORTRAIT, HEIGHT)
    render(Resolutions, { props: { data: data as never } })
    await media('print')
    const texts = $$('.res-text')
    expect(texts.length).toBe(2)
    for (const el of texts) {
      expect.soft(el.textContent).toBe(RESOLUTION)
      expect.soft(el.scrollWidth - el.clientWidth, 'resolution text cut off').toBeLessThanOrEqual(1)
      expect.soft(el.getBoundingClientRect().width, 'resolution column').toBeGreaterThan(100)
      expect.soft(el.getBoundingClientRect().height, 'wraps over several lines').toBeGreaterThan(30)
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(A4_PORTRAIT)
    expect(rendered().filter((el) => el.getBoundingClientRect().right > A4_PORTRAIT + 0.5).map(name)).toEqual([])
    expect($$('button').filter(shown).map(name)).toEqual([])
    // Neither the search nor the links to other pages belong on paper.
    expect($$('form.filters, .pager').filter(shown).map(name)).toEqual([])
    // The result is printed in words: paper has one ink only.
    expect($$('tbody .marks').map((el) => el.textContent?.trim())).toEqual(['✓ Angenommen', '✗ Abgelehnt'])
    // The open objection keeps its words; the pill's colour alone said nothing on paper.
    expect($$('.pill-warn').filter(shown).map((el) => el.textContent?.trim())).toEqual(['Einspruch offen'])
  })
})
