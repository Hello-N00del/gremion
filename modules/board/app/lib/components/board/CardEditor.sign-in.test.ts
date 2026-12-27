// Deleting a card that needs a new sign-in leaves for /auth/confirm and reports no error.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import CardEditor from './CardEditor.svelte'

let assign: ReturnType<typeof vi.fn>
let fetchSpy: ReturnType<typeof vi.fn>
const realLocation = window.location

beforeEach(() => {
  assign = vi.fn()
  Object.defineProperty(window, 'location', { configurable: true, value: { assign, pathname: '/here', search: '' } })
  fetchSpy = vi.fn(async () => new Response(JSON.stringify({ code: 'SIGN_IN_AGAIN' }), { status: 403 }))
  vi.stubGlobal('fetch', fetchSpy)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
})

const left = () => vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/auth/confirm?returnTo=%2Fhere'))

const card = { id: 'c1', stack_id: 's1', title: 'Plakate', description: null, due_date: null, label: null, sort_order: 0, protocol_action_item_id: null, created_by: 'u2', created_at: new Date(), assignee_name: null, assignee_id: null, is_mine: false }

describe('card delete: sign in again', () => {
  it('leaves for /auth/confirm instead of showing an error', async () => {
    const onsaved = vi.fn()
    render(CardEditor, { boardId: 'b1', card, members: [], stacks: [{ id: 's1', name: 'Offen', end: 0 }], onclose: vi.fn(), onsaved })
    await fireEvent.click(screen.getByRole('button', { name: 'Karte löschen' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
    await left()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onsaved).not.toHaveBeenCalled()
  })

  it('its dialog lets Tab reach what belongs to it from outside, and Escape still closes it', async () => {
    const companion = document.body.appendChild(document.createElement('div'))
    companion.setAttribute('data-modal-companion', '')
    const again = companion.appendChild(document.createElement('button'))
    const onclose = vi.fn()
    render(CardEditor, { boardId: 'b1', card, members: [], stacks: [{ id: 's1', name: 'Offen', end: 0 }], onclose, onsaved: vi.fn() })
    const controls = [...screen.getByRole('dialog').querySelectorAll<HTMLElement>('button:not([disabled]), input, select, textarea')]
    controls.at(-1)!.focus()
    await fireEvent.keyDown(controls.at(-1)!, { key: 'Tab' })
    expect(document.activeElement).toBe(again)
    await fireEvent.keyDown(again, { key: 'Escape' })
    expect(onclose).toHaveBeenCalledTimes(1)
    companion.remove()
  })
})

