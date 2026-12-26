// The register measured in Chromium. On a phone every value of a card uses the card's width, nothing runs out of the
// page, and the search fields and buttons are large enough to touch. In every appearance mode all text of a resolution
// that was not passed can still be read.
import '../../app.css'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage } from 'vitest/browser'
import { COLOUR_MODES, renderedContrast } from '$lib/test/rendered-contrast'
import Page from './+page.svelte'

vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://localhost/beschluesse') } }))
vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve(), goto: () => Promise.resolve() }))

const entry = {
  id: 'r1',
  nr: 'B-2026-001',
  outcome: 'passed',
  result: 'passed',
  text: 'Die Fahrradwerkstatt erhält 500 Euro für neues Werkzeug und eine zweite Werkbank.',
  votesYes: 7,
  votesNo: 1,
  votesAbstain: 0,
  adoptionMode: 'tally',
  meetingDate: '2026-03-01',
  protocolId: 'p1',
  protocolTitle: 'Sitzung im März',
  committeeId: 'c1',
  committeeName: 'Plenum',
  openChallengeCount: 0,
}
const data = {
  beschluesse: [entry],
  found: 120,
  available: 120,
  page: 2,
  pages: 3,
  filters: { q: '', committee: '', result: '', year: '' },
  committees: [{ id: 'c1', name: 'Plenum' }],
  years: ['2026'],
  hasUntallied: false,
  hasMemberRole: true,
  isAdmin: false,
  challenges: [],
  beschluesseUnavailable: false,
  challengesUnavailable: false,
}

const $$ = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector))

afterEach(() => {
  cleanup()
  document.documentElement.className = ''
})

// Every way an entry reads as not passed: with a count, by acclamation and with none.
const notPassed = [
  { ...entry, id: 'r2', nr: 'B-2026-002', outcome: 'rejected', result: 'rejected', votesYes: 6, votesNo: 0 },
  { ...entry, id: 'r3', nr: 'B-2026-003', outcome: 'rejected', result: 'rejected', adoptionMode: 'acclamation' },
  { ...entry, id: 'r4', nr: 'B-2026-004', outcome: 'withdrawn', result: 'withdrawn', votesYes: 0, votesNo: 0, votesAbstain: 0 },
  { ...entry, id: 'r5', nr: 'B-2026-005', outcome: 'untallied', result: 'rejected', votesYes: 0, votesNo: 0, votesAbstain: 0 },
]

/** The elements that draw a text of their own. */
function textElements(root: Element): HTMLElement[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const found = new Set<HTMLElement>()
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) found.add(walker.currentNode.parentElement!)
  return [...found]
}

describe('a resolution that was not passed', () => {
  test.each(COLOUR_MODES)('all its text reads at 4.5:1 and nothing in it looks like success, root classes "%s"', async (mode) => {
    await vpage.viewport(375, 900)
    document.documentElement.className = mode
    render(Page, { props: { data: { ...data, beschluesse: notPassed } as never } })
    const rows = $$('tbody tr')
    expect(rows).toHaveLength(4)
    for (const row of rows) {
      const texts = textElements(row)
      const words = texts.map((el) => el.textContent!.trim()).join('|')
      for (const want of ['B-2026-00', 'Fahrradwerkstatt', 'Sitzung im März', 'Plenum', '01.03.2026']) expect(words).toContain(want)
      for (const el of texts) expect.soft(renderedContrast(el), el.textContent!.trim()).toBeGreaterThanOrEqual(4.5)
      // The column names a card shows above its values.
      const labelled = Array.from(row.querySelectorAll('td[data-label]'))
      expect(labelled).toHaveLength(6)
      for (const cell of labelled) {
        expect(getComputedStyle(cell, '::before').content).not.toBe('none')
        expect.soft(renderedContrast(cell, '::before'), cell.getAttribute('data-label')!).toBeGreaterThanOrEqual(4.5)
      }
      expect(row.querySelector('.pill-success')).toBeNull()
    }
  })
})

describe('the resolution register on a phone', () => {
  test('a value uses the width of its card and nothing runs out of the page', async () => {
    await vpage.viewport(375, 900)
    render(Page, { props: { data: data as never } })
    const card = $$('tbody tr')[0]!.getBoundingClientRect().width
    for (const cell of $$('tbody tr td')) {
      expect.soft(cell.getBoundingClientRect().width, cell.getAttribute('data-label') ?? '').toBeGreaterThanOrEqual(card - 1)
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375)
  })

  test('search fields, the search button, page links and the link to the minutes are 44 px high', async () => {
    await vpage.viewport(375, 900)
    render(Page, { props: { data: data as never } })
    const controls = $$('.filters input, .filters select, .filters button, .pager a, .minutes-link')
    expect(controls).toHaveLength(8)
    for (const el of controls) expect.soft(el.getBoundingClientRect().height, el.outerHTML.slice(0, 60)).toBeGreaterThanOrEqual(44)
  })

  test('the link that resets a search without hits is 44 px high', async () => {
    await vpage.viewport(375, 900)
    render(Page, { props: { data: { ...data, beschluesse: [], found: 0, page: 1, pages: 1 } as never } })
    const links = $$('.empty-state a')
    expect(links).toHaveLength(1)
    expect(links[0]!.getAttribute('href')).toBe('/beschluesse')
    expect(links[0]!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
  })

  test.each([
    ['to the open objections', { isAdmin: true, objectionsNotice: 3 }],
    ['back from them', { isAdmin: true, filters: { ...data.filters, objections: 'open' } }],
  ])("the administrator's link %s is 44 px high", async (_where, over) => {
    await vpage.viewport(375, 900)
    render(Page, { props: { data: { ...data, ...over } as never } })
    const links = $$('.objections-line a')
    expect(links).toHaveLength(1)
    expect(links[0]!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
  })
})
