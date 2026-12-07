import '../../app.css'
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage } from 'vitest/browser'
import { countTargets, countTextControls, smallTextControls, undersizedTargets } from '$lib/test/touch-targets'

/**
 * Touch targets on the task page at phone width (real Chromium).
 *
 * Operator rule: below 640 px every control has a hit area of at least 44 x 44 CSS px. The pilot test pass
 * found one to three controls on the main pages under 40 x 40 at 375 px. The board is mounted with several
 * boards, label chips and cards (the most controls it shows), with a column's composer open, and as the empty
 * state that offers to create one. Text controls (the committee select, the composer) are also 16 px or more.
 * At 1280 px the compact desktop controls stay as they were (positive control).
 */
const h = vi.hoisted(() => ({ pageData: {} as Record<string, unknown> }))
vi.mock('$app/state', () => ({
  page: {
    url: new URL('http://localhost/tasks'),
    get data() {
      return h.pageData
    },
  },
}))
vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve(), goto: () => Promise.resolve() }))

import Page from './+page.svelte'

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
let measured = 0

const BOARD = { id: 'b1', org_unit_id: 'u1', name: 'Aufgaben', archived: false, org_unit_name: 'Vorstand' }

function cards(stack: number) {
  const base = {
    stack_id: `s${stack}`,
    description: null,
    created_by: null,
    created_at: '2026-11-01T10:00:00Z',
    assignee_id: null,
    is_mine: false,
  }
  return [
    { ...base, id: `c${stack}-plain`, title: 'Plakate drucken', due_date: null, label: null, sort_order: 0, protocol_action_item_id: null, assignee_name: null },
    { ...base, id: `c${stack}-full`, title: 'Raumanfrage stellen', due_date: '2026-11-20', label: 'Verwaltung', sort_order: 1, protocol_action_item_id: 'a1', assignee_name: 'Kim Beispiel', is_mine: true },
  ]
}

const STACKS = ['Offen', 'In Arbeit', 'Erledigt']
const FULL = {
  boards: [
    BOARD,
    { id: 'b2', org_unit_id: 'u2', name: 'Fest', archived: false, org_unit_name: 'Referat Kultur' },
  ],
  creatable: [
    { id: 'u3', name: 'Referat Sport' },
    { id: 'u4', name: 'Referat Finanzen' },
  ],
  archivedCount: 1,
  members: [{ id: 'm1', name: 'Kim Beispiel' }],
  deck: {
    board: BOARD,
    stacks: STACKS.map((name, i) => ({ id: `s${i}`, name, sort_order: i })),
    cards: STACKS.flatMap((_, i) => cards(i)),
  },
}
const EMPTY = { boards: [], creatable: [{ id: 'u3', name: 'Referat Sport' }, { id: 'u4', name: 'Referat Finanzen' }], archivedCount: 0, members: [], deck: null }
const EMPTY_ONE = { ...EMPTY, creatable: [{ id: 'u3', name: 'Referat Sport' }] }

function mountPage(data: Record<string, unknown>): HTMLElement {
  h.pageData = { brand: {} }
  const host = document.createElement('div')
  host.id = 'board-host'
  // a phone page keeps a gutter around the content; the shell does that in the app
  host.style.cssText = 'width: 100%; padding: 0 16px; box-sizing: border-box;'
  document.body.append(host)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  render(Page, { props: { data } as any, target: host })
  return host
}

afterEach(() => {
  cleanup()
  document.getElementById('board-host')?.remove()
})
afterAll(() => {
  // A guard that measured nothing passes vacuously.
  if (measured === 0) throw new Error('task board mobile target suite measured nothing')
})

const CASES = [
  { name: 'board with cards, labels and several boards', data: FULL, expectSome: '.deck-card' },
  { name: 'empty state with a choice of committees', data: EMPTY, expectSome: '.empty-state' },
  { name: 'empty state with one committee', data: EMPTY_ONE, expectSome: '.empty-state' },
]

describe('task page below 640 px: every control is a 44 x 44 target', () => {
  for (const width of [375, 320]) {
    for (const c of CASES) {
      test(`${width} px, ${c.name}`, async () => {
        await vpage.viewport(width, 800)
        const host = mountPage(c.data)
        await frame()
        expect(host.querySelector(c.expectSome), 'the page rendered what this case is about').not.toBeNull()
        expect(countTargets(host)).toBeGreaterThan(0)
        measured++
        expect(undersizedTargets(host)).toEqual([])
        expect(smallTextControls(host)).toEqual([])
      })
    }
    test(`${width} px, board with the composer of a column open`, async () => {
      await vpage.viewport(width, 800)
      const host = mountPage(FULL)
      await frame()
      host.querySelector<HTMLButtonElement>('.deck-add')!.click()
      await vi.waitFor(() => expect(host.querySelector('.deck-compose textarea')).not.toBeNull())
      await frame()
      expect(countTextControls(host), 'the composer textarea is measured').toBeGreaterThan(0)
      measured++
      expect(undersizedTargets(host)).toEqual([])
      expect(smallTextControls(host)).toEqual([])
    })
  }
  test('375 px, empty state: the committee select is measured and is 16 px', async () => {
    await vpage.viewport(375, 800)
    const host = mountPage(EMPTY)
    await frame()
    expect(host.querySelector('.create-select'), 'the select is there').not.toBeNull()
    expect(countTextControls(host)).toBeGreaterThan(0)
    measured++
    expect(smallTextControls(host)).toEqual([])
  })
})

describe('task page from 640 px: the create select keeps its desktop height', () => {
  test('700 px: 40 px, not the 44 px of a phone', async () => {
    await vpage.viewport(700, 800)
    const host = mountPage(EMPTY)
    await frame()
    measured++
    expect(host.querySelector('.create-select')!.getBoundingClientRect().height).toBeLessThan(43)
  })
})

describe('task page at 1280 px (positive control)', () => {
  test('the compact desktop controls stay compact', async () => {
    await vpage.viewport(1280, 800)
    const host = mountPage(FULL)
    await frame()
    measured++
    // the rule is for phones: if this stopped being true the desktop look changed
    expect(undersizedTargets(host).length).toBeGreaterThan(0)
  })
})
