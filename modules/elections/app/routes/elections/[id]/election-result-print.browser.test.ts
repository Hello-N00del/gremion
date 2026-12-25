import '../../../app.css'
// A printed election result (issue 223), real Chromium with print media: on an upright and a landscape A4 sheet
// every answer stands with its count, inside the sheet, black, and no link or button of the page is printed.
import { describe, test, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'
import { tick } from 'svelte'
import { page as vpage, cdp } from 'vitest/browser'

vi.mock('$env/dynamic/public', () => ({ env: {} }))

import Page from './+page.svelte'

/** A4 at 96 dpi less the 12 mm side margins of app.css' @page rule, as in print.browser.test.ts. */
const SHEETS = [
  ['upright', 703],
  ['landscape', 1032],
] as const

const ANSWERS = [
  'Liste für eine verlässliche Finanzierung der Fachschaften, der Beratungsangebote und des Semestertickets an allen Standorten',
  'Unabhängige Studierende',
  // A list name written as one word, longer than a sheet is wide.
  'Hochschulgruppenbündnis'.repeat(6),
]
const TALLY = [128, 64, 0]

const election = {
  uuid: 'e1', name: 'Wahl zum Studierendenparlament', shortName: 'stupa', description: 'Wahl der Listen.', lifecycle: 'closed',
  votingStartsAt: '2026-10-01T08:00:00Z', votingEndsAt: '2026-10-08T16:00:00Z', frozenAt: '2026-09-30T12:00:00Z',
  numCastVotes: 192, calendarLinked: true,
}
const data = {
  election,
  voters: [
    { uuid: 'v1', name: 'Kim Beispiel', voter_login_id: 'kim.beispiel', cast_at: '2026-10-02T09:00:00Z' },
    { uuid: 'v2', name: 'Alex Muster', voter_login_id: null, cast_at: null },
  ],
  isAdmin: true,
  questions: [],
  publicKey: null,
  result: { questions: [{ question: 'Welche Liste soll im Studierendenparlament vertreten sein?', answers: ANSWERS, tally: TALLY, num_tallied: 192 }] },
}

const $$ = <T extends Element = HTMLElement>(sel: string) => Array.from(document.querySelectorAll<T>(sel))
const shown = (el: Element) => el.checkVisibility({ checkVisibilityCSS: true }) && el.getClientRects().length > 0
const name = (el: Element) => `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}"`

async function media(type: 'print' | 'screen' | '') {
  await cdp().send('Emulation.setEmulatedMedia', { media: type })
}

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(async () => {
  cleanup()
  // The page is shared with the other browser suites: back to screen media.
  await media('')
})

async function print(width: number) {
  await vpage.viewport(width, 900)
  render(Page, { props: { data: data as never } })
  await tick()
  await media('print')
}

describe.each(SHEETS)('a closed election on an A4 sheet, %s (%i px)', (_, width) => {
  test('every answer is printed with its count, in black', async () => {
    await print(width)
    expect(matchMedia('print').matches).toBe(true)
    const rows = $$('[aria-labelledby="result-heading"] li')
    expect(rows.length).toBe(ANSWERS.length)
    rows.forEach((row, i) => {
      const [label, count] = Array.from(row.querySelectorAll('span'))
      expect.soft(label.textContent).toBe(ANSWERS[i])
      expect.soft(count.textContent).toBe(String(TALLY[i]))
      for (const el of [label, count]) {
        expect.soft(shown(el), name(el)).toBe(true)
        expect.soft(getComputedStyle(el).color, name(el)).toBe('rgb(0, 0, 0)')
      }
    })
  })

  test('nothing is wider than the sheet', async () => {
    await print(width)
    expect(
      $$('body *')
        .filter((el) => shown(el) && !el.closest('svg, .sr-only') && el.getBoundingClientRect().right > width + 0.5)
        .map((el) => `${name(el)} right=${el.getBoundingClientRect().right.toFixed(0)}`),
    ).toEqual([])
    // A box that ends inside the sheet can still have text running out of it.
    expect($$('li span').filter((el) => el.scrollWidth > el.clientWidth + 1).map(name)).toEqual([])
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
  })

  test('neither the link back to the list nor any button is printed', async () => {
    await print(width)
    expect($$('a, button').filter(shown).map(name)).toEqual([])
  })
})

test('the control: on screen the link back to the list is there', async () => {
  await vpage.viewport(703, 900)
  render(Page, { props: { data: data as never } })
  await tick()
  await media('screen')
  expect($$('a[href="/elections"]').filter(shown).length).toBe(1)
})
