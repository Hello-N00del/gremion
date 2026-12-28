// The drag and drop library speaks to screen readers in the person's language: its instructions, and what it
// announces while a card is moved with the keyboard.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/svelte'
import type { CardView } from './types'

vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve() }))

import BoardColumn from './BoardColumn.svelte'

const card = (id: string, title: string): CardView => ({
  id,
  stack_id: 's1',
  title,
  description: null,
  due_date: null,
  label: null,
  sort_order: 0,
  protocol_action_item_id: null,
  created_by: null,
  created_at: new Date('2026-11-01T10:00:00Z'),
  assignee_name: null,
  assignee_id: null,
  is_mine: false,
})

const WORDS = {
  de: {
    active: 'Geh mit Tab zu einer Karte und drück die Leertaste oder die Eingabetaste, um sie zu verschieben.',
    off: 'Die Karten in dieser Liste lassen sich gerade nicht verschieben.',
    started: 'Karte aufgenommen. Verschiebe sie mit den Pfeiltasten in der Spalte.',
    startedAcross: 'Karte aufgenommen. Verschiebe sie mit den Pfeiltasten in der Spalte, oder geh mit Tab zu einer anderen Spalte.',
    position: 'Karte auf Position 2 verschoben.',
    start: 'Karte an den Anfang der Spalte verschoben.',
    end: 'Karte an das Ende der Spalte verschoben.',
    dropped: 'Karte abgelegt.',
  },
  en: {
    active: 'Tab to a card and press the space bar or Enter to move it.',
    off: 'The cards in this list cannot be moved right now.',
    started: 'Card picked up. Use the arrow keys to move it within the column.',
    startedAcross: 'Card picked up. Use the arrow keys to move it within the column, or Tab to another column to move it there.',
    position: 'Card moved to position 2.',
    start: 'Card moved to the start of the column.',
    end: 'Card moved to the end of the column.',
    dropped: 'Card put down.',
  },
}

const said = () => document.getElementById('dnd-action-aria-alert')?.textContent
const hidden = (id: string) => document.getElementById(id)?.textContent

function column(id: string, cards: CardView[]) {
  const { container } = render(BoardColumn, { boardId: 'b1', stack: { id, name: 'Offen' }, cards })
  return container.querySelector('.deck-list') as HTMLElement
}

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 }))))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.documentElement.lang = ''
})

describe.each(['de', 'en'] as const)('a board column, screen readers, language %s', (locale) => {
  beforeEach(() => {
    document.documentElement.lang = locale
  })

  it('gives the instructions of the list in that language', async () => {
    column('s1', [card('c1', 'Plakate drucken')])
    await vi.waitFor(() => expect(hidden('dnd-zone-active')).toBe(WORDS[locale].active))
    expect(hidden('dnd-zone-drag-disabled')).toBe(WORDS[locale].off)
  })

  it('announces a keyboard move: pick up, move, put down', async () => {
    const list = column('s1', [card('c1', 'Plakate drucken'), card('c2', 'Raum buchen')])
    const first = () => list.children[0] as HTMLElement
    await vi.waitFor(() => expect(first().tabIndex).toBe(0))
    first().focus()
    await fireEvent.keyDown(first(), { key: 'Enter' })
    expect(said()).toBe(WORDS[locale].started)
    await fireEvent.keyDown(first(), { key: 'ArrowDown' })
    expect(said()).toBe(WORDS[locale].position)
    await fireEvent.keyDown(list.children[1] as HTMLElement, { key: 'Escape' })
    await vi.waitFor(() => expect(said()).toBe(WORDS[locale].dropped))
  })

  it('announces a move into another column', async () => {
    const from = column('s1', [card('c1', 'Plakate drucken')])
    const to = column('s2', [card('c2', 'Raum buchen')])
    const first = from.children[0] as HTMLElement
    await vi.waitFor(() => expect(first.tabIndex).toBe(0))
    first.focus()
    await fireEvent.keyDown(first, { key: 'Enter' })
    expect(said()).toBe(WORDS[locale].startedAcross)
    await fireEvent.focus(to)
    expect([WORDS[locale].start, WORDS[locale].end]).toContain(said())
    await fireEvent.keyDown(window, { key: 'Escape' })
  })
})
