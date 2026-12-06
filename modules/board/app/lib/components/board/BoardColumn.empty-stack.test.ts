import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import type { CardView } from './types'

vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve() }))

import BoardColumn from './BoardColumn.svelte'

afterEach(() => cleanup())

const CARD: CardView = {
  id: 'c1',
  stack_id: 's3',
  title: 'Plakate drucken',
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
}

// B4: the add button reads "Karte" on screen; a screen-reader user listing the buttons of a board
// hears one "Karte" per stack, so the accessible name names the stack. It keeps the visible word first.
describe('the add-card button', () => {
  it.each(['Offen', 'In Arbeit', 'Erledigt'])('%s: its accessible name says which stack the card goes to', async (name) => {
    render(BoardColumn, { boardId: 'b1', stack: { id: 's1', name }, cards: [] })
    const add = await screen.findByRole('button', { name: `Karte zu ${name} hinzufügen` })
    expect(add.textContent?.trim()).toBe('Karte')
  })

  it('opens a composer whose title field also names the stack', async () => {
    render(BoardColumn, { boardId: 'b1', stack: { id: 's1', name: 'Offen' }, cards: [] })
    await fireEvent.click(await screen.findByRole('button', { name: 'Karte zu Offen hinzufügen' }))
    expect(await screen.findByRole('textbox', { name: 'Titel der neuen Karte in Offen' })).toBeTruthy()
  })
})

// B5: an empty stack used to be an 8 px strip, so a dragged card had almost nothing to land on. The
// drop zone of an empty stack fills the stack and says what to do with it.
describe('an empty stack', () => {
  const zoneOf = (container: HTMLElement) => container.querySelector('.deck-list') as HTMLElement

  it('shows the hint "Karte hierher ziehen" and marks its drop zone to fill the stack', () => {
    const { container } = render(BoardColumn, { boardId: 'b1', stack: { id: 's9', name: 'Offen' }, cards: [] })
    expect(screen.getByText('Karte hierher ziehen')).toBeTruthy()
    expect(zoneOf(container).closest('.deck-list-wrap')?.classList.contains('fill')).toBe(true)
  })

  it('shows neither once the stack holds a card', () => {
    const { container } = render(BoardColumn, { boardId: 'b1', stack: { id: 's3', name: 'Offen' }, cards: [CARD] })
    expect(screen.queryByText('Karte hierher ziehen')).toBeNull()
    expect(zoneOf(container).closest('.deck-list-wrap')?.classList.contains('fill')).toBe(false)
  })

  // The hint and the fill layout judge emptiness the same way: the hint shows only where the drop zone fills
  // the stack (no cards from the server and none in the local drag list). While a card is in flight the
  // local list and the server's cards can disagree, and then the hint must not be left behind.
  const consider = (zone: HTMLElement, items: CardView[]) =>
    zone.dispatchEvent(new CustomEvent('consider', { detail: { items, info: { trigger: 'draggedEntered', id: 'x', source: 'pointer' } } }))

  it('drops the hint while a card is dragged over an empty stack (the zone still fills)', async () => {
    const { container } = render(BoardColumn, { boardId: 'b1', stack: { id: 's9', name: 'Offen' }, cards: [] })
    consider(zoneOf(container), [{ ...CARD, id: 'shadow' }])
    await vi.waitFor(() => expect(container.querySelector('.deck-card')).not.toBeNull())
    expect(zoneOf(container).closest('.deck-list-wrap')?.classList.contains('fill')).toBe(true)
    expect(screen.queryByText('Karte hierher ziehen')).toBeNull()
  })

  it('shows no hint while the only card is dragged out of its stack (the zone does not fill)', async () => {
    const { container } = render(BoardColumn, { boardId: 'b1', stack: { id: 's3', name: 'Offen' }, cards: [CARD] })
    consider(zoneOf(container), [])
    await vi.waitFor(() => expect(container.querySelector('.deck-card')).toBeNull())
    expect(zoneOf(container).closest('.deck-list-wrap')?.classList.contains('fill')).toBe(false)
    expect(screen.queryByText('Karte hierher ziehen')).toBeNull()
  })

  it('takes a dropped card at the first place through the existing drag code', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const { container } = render(BoardColumn, { boardId: 'b1', stack: { id: 's9', name: 'Offen' }, cards: [] })
      zoneOf(container).dispatchEvent(
        new CustomEvent('finalize', { detail: { items: [CARD], info: { trigger: 'droppedIntoZone', id: CARD.id, source: 'pointer' } } }),
      )
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
      expect(url).toBe('/api/board/b1/cards')
      expect(init.method).toBe('PATCH')
      expect(JSON.parse(init.body as string)).toEqual({ cardId: 'c1', stackId: 's9', order: 0 })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
