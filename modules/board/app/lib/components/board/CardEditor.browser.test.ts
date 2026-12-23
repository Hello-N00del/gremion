/**
 * The card dialog in real Chromium (Vitest browser mode, the harness of shell.browser.test.ts).
 *
 * Pilot findings: the fields of the dialog must be named by their label in the browser's own accessible
 * name, and the small labels of "Zuständig" and "Fällig am" sit on one line, not at different heights.
 * jsdom cannot measure either, so this runs where layout and the accessibility tree are real.
 */
import '$lib/../app.css'
import '@fontsource/inter/400.css'
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { cdp, page as vpage } from 'vitest/browser'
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
afterEach(async () => {
  cleanup()
  document.body.innerHTML = ''
  document.documentElement.style.removeProperty('--base-font-size')
  await emulateTouch(false)
})

function open(card: CardView = CARD) {
  render(CardEditor, { boardId: 'b1', card, members: MEMBERS, stacks: STACKS, onclose: () => {}, onsaved: () => {} })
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

// With a coarse pointer the text of a field is 16 px or the larger text size setting (app.css, #219). The due date
// shares a row with the assignee, so the whole date must still be readable at every window width.
let measured = 0
afterAll(() => {
  // A guard that measured nothing passes vacuously.
  if (measured === 0) throw new Error('card dialog width cases measured nothing')
})

async function emulateTouch(enabled: boolean) {
  await cdp().send('Emulation.setTouchEmulationEnabled', enabled ? { enabled, maxTouchPoints: 5 } : { enabled })
  await nextFrame()
}

/** The width a text needs in the input's own font. */
function textWidth(input: HTMLInputElement, text: string): number {
  const cs = getComputedStyle(input)
  const probe = document.createElement('span')
  probe.textContent = text
  // Longhands: the computed `font` shorthand can be empty, and the text would be measured in the body font.
  probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font-family:${cs.fontFamily};font-size:${cs.fontSize};font-weight:${cs.fontWeight};letter-spacing:${cs.letterSpacing}`
  document.body.append(probe)
  const w = probe.getBoundingClientRect().width
  probe.remove()
  return w
}

/** The room for text, from the box: an input's clientWidth does not include its padding in every Chromium. */
function contentWidth(input: HTMLInputElement): number {
  const cs = getComputedStyle(input)
  const around = [cs.borderLeftWidth, cs.paddingLeft, cs.paddingRight, cs.borderRightWidth]
  return input.offsetWidth - around.reduce((sum, side) => sum + parseFloat(side), 0)
}

/** 28.08.2028 as the card stores it, and a date in wide digits (Inter's 1 is the narrowest). */
const DUE = '2028-08-28'
const WIDE = '04.04.2044'

async function openWithDue(width: number) {
  await vpage.viewport(width, 800)
  await document.fonts.load('400 16px Inter')
  open({ ...CARD, due_date: DUE })
  await nextFrame()
  await document.fonts.ready
  const input = document.getElementById('card-editor-due') as HTMLInputElement
  expect(input.value).toBe('28.08.2028')
  return input
}

describe('the due date with a coarse pointer stays readable', () => {
  for (const base of [14, 18]) {
    for (const width of [320, 375, 418, 430, 440, 460, 480, 500, 520, 540, 560, 600, 640, 768]) {
      test(`${width} px, base ${base} px: the whole date fits and nothing leaves the dialog`, async () => {
        await emulateTouch(true)
        document.documentElement.style.setProperty('--base-font-size', `${base}px`)
        expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer is coarse').toBe(true)
        expect(getComputedStyle(document.body).fontSize, 'control: the text size setting').toBe(`${base}px`)

        const input = await openWithDue(width)
        expect(parseFloat(getComputedStyle(input).fontSize)).toBeGreaterThanOrEqual(16)
        expect(contentWidth(input) - textWidth(input, input.value), 'room beside the date').toBeGreaterThanOrEqual(8)
        expect(contentWidth(input) - textWidth(input, WIDE), 'room for wide digits').toBeGreaterThanOrEqual(0)

        const body = document.querySelector<HTMLElement>('.dialog-body') as HTMLElement
        const inner = body.getBoundingClientRect().right - parseFloat(getComputedStyle(body).paddingRight)
        const button = input.parentElement?.querySelector('button.cal') as HTMLElement
        for (const el of [input, button]) {
          expect(el.getBoundingClientRect().right, `${el.tagName} inside the dialog`).toBeLessThanOrEqual(inner + 0.5)
        }
        expect(body.scrollWidth, 'no sideways scrolling').toBeLessThanOrEqual(body.clientWidth)
        measured++
      })
    }
  }

  test('with a mouse at 430 px the date field and its button stay side by side, next to the assignee', async () => {
    expect(matchMedia('(pointer: coarse)').matches, 'control: a mouse').toBe(false)
    const input = await openWithDue(430)
    const button = input.parentElement?.querySelector('button.cal') as HTMLElement
    const select = document.querySelector<HTMLElement>('.pair select') as HTMLElement
    expect(getComputedStyle(input).fontSize).toBe('14px')
    expect(Math.abs(button.getBoundingClientRect().top - input.getBoundingClientRect().top)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(select.getBoundingClientRect().top - input.getBoundingClientRect().top)).toBeLessThanOrEqual(1)
    measured++
  })
})
