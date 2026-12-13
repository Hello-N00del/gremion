/**
 * The card dialog in real Chromium (Vitest browser mode, the harness of shell.browser.test.ts).
 *
 * Pilot findings: the fields of the dialog must be named by their label in the browser's own accessible
 * name, and the small labels of "Zuständig" and "Fällig am" sit on one line, not at different heights.
 * jsdom cannot measure either, so this runs where layout and the accessibility tree are real.
 */
import '$lib/../app.css'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page as vpage } from 'vitest/browser'
import CardEditor from './CardEditor.svelte'
import type { CardView, MemberOption, StackOption } from './types'

const MEMBERS: MemberOption[] = [
  { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Adler' },
  { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Bert Berg' },
]
const STACKS: StackOption[] = [
  { id: 's1', name: 'Offen', end: 1 },
  { id: 's2', name: 'Erledigt', end: 0 },
]
const CARD: CardView = {
  id: 'c1',
  stack_id: 's1',
  title: 'Plakate drucken',
  description: 'DIN A2, 40 Stück',
  due_date: '2026-12-01',
  label: null,
  sort_order: 0,
  protocol_action_item_id: null,
  created_by: null,
  created_at: new Date('2026-11-01T10:00:00Z'),
  assignee_name: 'Anna Adler',
  assignee_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  is_mine: false,
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))

beforeEach(() => {
  document.documentElement.lang = 'de'
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

function open() {
  render(CardEditor, { boardId: 'b1', card: CARD, members: MEMBERS, stacks: STACKS, onclose: () => {}, onsaved: () => {} })
}

describe('the card dialog in a real browser', () => {
  test('every field is named by its label', async () => {
    open()
    await nextFrame()
    await expect.element(vpage.getByRole('textbox', { name: 'Titel', exact: true })).toBeVisible()
    await expect.element(vpage.getByRole('textbox', { name: 'Beschreibung', exact: true })).toBeVisible()
    await expect.element(vpage.getByRole('combobox', { name: 'Zuständig', exact: true })).toBeVisible()
    await expect.element(vpage.getByRole('textbox', { name: 'Fällig am', exact: true })).toBeVisible()
    await expect.element(vpage.getByRole('combobox', { name: 'Verschieben nach', exact: true })).toBeVisible()
  })

  test('the labels of Zuständig and Fällig am sit at the same height', async () => {
    await vpage.viewport(1024, 800)
    open()
    await nextFrame()
    const labelTop = (text: string) => {
      const el = [...document.querySelectorAll<HTMLElement>('.lbl')].find((l) => l.textContent?.trim() === text)
      if (!el) throw new Error(`label ${text} not found`)
      return el.getBoundingClientRect().top
    }
    expect(Math.abs(labelTop('Zuständig') - labelTop('Fällig am'))).toBeLessThanOrEqual(0.5)
  })
})
