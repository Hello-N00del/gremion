import '../../app.css'
import { describe, test, expect, vi, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'
import { page as vpage } from 'vitest/browser'

/**
 * An empty stack offers its whole column as the drop zone for a dragged card.
 *
 * It used to be an 8 px strip above the add button. Layout cannot be measured in jsdom, hence real
 * Chromium: the empty stack sits between two filled ones, and its drop zone must reach from the
 * stack's head down to its add button, with a clear minimum height even when the neighbours are short.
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

const card = (stack: number, n: number) => ({
  id: `c${stack}-${n}`,
  stack_id: `s${stack}`,
  title: `Karte ${stack}.${n}`,
  description: 'Eine Beschreibung, die ueber zwei Zeilen laufen darf, damit die Karte nicht winzig ist.',
  created_by: null,
  created_at: '2026-11-01T10:00:00Z',
  assignee_id: null,
  assignee_name: null,
  is_mine: false,
  due_date: null,
  label: null,
  sort_order: n,
  protocol_action_item_id: null,
})

function pageData(counts: number[]) {
  return {
    boards: [{ id: 'b1', org_unit_id: 'u1', name: 'Aufgaben', archived: false, org_unit_name: 'Vorstand' }],
    creatable: [],
    archivedCount: 0,
    members: [],
    deck: {
      board: { id: 'b1', org_unit_id: 'u1', name: 'Aufgaben', archived: false, org_unit_name: 'Vorstand' },
      stacks: counts.map((_, i) => ({ id: `s${i}`, name: `Stapel ${i}`, sort_order: i })),
      cards: counts.flatMap((n, i) => Array.from({ length: n }, (_, k) => card(i, k))),
    },
  }
}

async function mount(counts: number[]) {
  await vpage.viewport(1280, 900)
  h.pageData = { brand: {} }
  const host = document.createElement('div')
  host.id = 'board-host'
  host.style.cssText = 'width: 100%; padding: 0 16px; box-sizing: border-box;'
  document.body.append(host)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  render(Page, { props: { data: pageData(counts) } as any, target: host })
  return host
}

afterEach(() => {
  cleanup()
  document.getElementById('board-host')?.remove()
})

describe('task board: the drop zone of an empty stack', () => {
  test.each([
    { name: 'tall neighbours', counts: [5, 0, 4] },
    { name: 'short neighbours', counts: [1, 0, 0] },
    { name: 'no cards at all', counts: [0, 0, 0] },
  ])('$name: reaches from the head to the add button', async ({ counts }) => {
    const host = await mount(counts)
    const stacks = [...host.querySelectorAll<HTMLElement>('.deck-stack')]
    const empties = stacks.filter((_, i) => counts[i] === 0)
    expect(empties.length).toBeGreaterThan(0)
    for (const stack of empties) {
      const zone = stack.querySelector<HTMLElement>('.deck-list')!.getBoundingClientRect()
      const head = stack.querySelector<HTMLElement>('.deck-stack-head')!.getBoundingClientRect()
      const add = stack.querySelector<HTMLElement>('.deck-add')!.getBoundingClientRect()
      expect(zone.height).toBeGreaterThanOrEqual(120)
      // The zone starts under the head and ends where the add button begins (its 8 px margin apart).
      expect(Math.abs(zone.top - head.bottom)).toBeLessThanOrEqual(1)
      expect(add.top - zone.bottom).toBeLessThanOrEqual(9)
      // A pointer low in the stack lands on the zone, not on the hint or the stack's padding.
      const hit = document.elementFromPoint(zone.left + zone.width / 2, zone.bottom - 10)
      expect(hit?.closest('.deck-list')).toBe(stack.querySelector('.deck-list'))
    }
  })

  test('a stack with cards keeps its zone the height of its cards', async () => {
    const host = await mount([2, 0, 0])
    const full = host.querySelector<HTMLElement>('.deck-stack')!
    const list = full.querySelector<HTMLElement>('.deck-list')!
    const lastCard = [...full.querySelectorAll<HTMLElement>('.deck-card')].pop()!
    expect(list.getBoundingClientRect().bottom - lastCard.getBoundingClientRect().bottom).toBeLessThanOrEqual(1)
    expect(full.querySelector('.deck-list-wrap.fill')).toBeNull()
  })
})
