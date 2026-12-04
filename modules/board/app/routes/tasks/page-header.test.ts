import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'

// The header line under "Aufgaben" says what each number counts. It used to end on "N offen für dich",
// which read as "N of these cards are open" when two cards were open and only one of them was the
// member's. Each number now names the thing it counts.
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/tasks'), data: {} } }))
vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve(), goto: () => Promise.resolve() }))

import Page from './+page.svelte'

afterEach(() => cleanup())

const card = (id: string, stack: string, over: Record<string, unknown> = {}) => ({
  id,
  stack_id: stack,
  title: `Karte ${id}`,
  description: null,
  due_date: null,
  label: null,
  sort_order: 0,
  protocol_action_item_id: null,
  created_by: null,
  created_at: '2026-11-01T10:00:00Z',
  assignee_name: null,
  assignee_id: null,
  is_mine: false,
  ...over,
})

function header(cards: ReturnType<typeof card>[]): string {
  const data = {
    boards: [{ id: 'b1', org_unit_id: 'o1', name: 'Plenum', archived: false, org_unit_name: 'StuRa' }],
    creatable: [],
    archivedCount: 0,
    boardDenied: false,
    members: [],
    deck: {
      board: { id: 'b1', org_unit_id: 'o1', name: 'Plenum', archived: false, org_unit_name: 'StuRa' },
      stacks: [
        { id: 's1', name: 'Offen', sort_order: 0 },
        { id: 's2', name: 'Erledigt', sort_order: 1 },
      ],
      cards,
    },
  }
  const { container } = render(Page, { data } as never)
  return (container.querySelector('.page-sub')?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

describe('the board header', () => {
  it('names what it counts: two open cards, one of them assigned to the member', () => {
    const line = header([card('1', 's1', { is_mine: true }), card('2', 's1')])
    expect(line).toContain('2 Karten · 1 dir zugewiesen')
    expect(line).not.toContain('offen für dich')
  })

  it('reads the singular for exactly one card, and counts none as none', () => {
    const one = header([card('1', 's1')])
    expect(one).toContain('1 Karte · 0 dir zugewiesen')
    expect(one).not.toContain('1 Karten')
  })

  // B2: the header shows open work. A card in a done stack ("Erledigt") is neither open nor open for the member.
  it('does not count cards in a done stack, neither as cards nor as assigned to the member', () => {
    const line = header([
      card('1', 's1', { is_mine: true }),
      card('2', 's1'),
      card('3', 's2', { is_mine: true }),
      card('4', 's2'),
    ])
    expect(line).toContain('2 Karten · 1 dir zugewiesen')
  })

  it('reads zero when every card is done', () => {
    const line = header([card('1', 's2', { is_mine: true })])
    expect(line).toContain('0 Karten · 0 dir zugewiesen')
  })
})
