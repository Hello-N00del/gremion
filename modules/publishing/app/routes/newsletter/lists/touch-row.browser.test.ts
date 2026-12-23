/**
 * The rows that create a distribution list and add a member by hand fit a phone with a coarse pointer (real
 * Chromium), where the text fields have the larger touch text (#219): the button stays on screen, and the member
 * fields keep a usable width by wrapping.
 */
import '../../../app.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { tick } from 'svelte'
import { cdp, page as vpage } from 'vitest/browser'

vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve() }))

import Page from './+page.svelte'
import MembersPage from './[id]/+page.svelte'

let asserted = 0

async function emulateTouch(enabled: boolean) {
  await cdp().send('Emulation.setTouchEmulationEnabled', enabled ? { enabled, maxTouchPoints: 5 } : { enabled })
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
}

afterEach(async () => {
  cleanup()
  document.documentElement.style.removeProperty('--base-font-size')
  await emulateTouch(false)
})
afterAll(() => {
  // A guard that asserted nothing passes vacuously.
  if (asserted === 0) throw new Error('distribution list row suite asserted nothing')
})

describe('distribution lists: the create row with a coarse pointer', () => {
  for (const base of [14, 18]) {
    for (const width of [320, 375]) {
      test(`${width} px, base ${base} px: the button stays inside the row`, async () => {
        await vpage.viewport(width, 800)
        await emulateTouch(true)
        document.documentElement.style.setProperty('--base-font-size', `${base}px`)
        expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer is coarse').toBe(true)
        expect(getComputedStyle(document.body).fontSize, 'control: the text size setting').toBe(`${base}px`)
        render(Page, {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          props: { data: { lists: [] } } as any,
        })
        await document.fonts.ready
        await tick()
        const input = document.querySelector('form input') as HTMLInputElement
        const form = input.closest('form') as HTMLFormElement
        const button = form.querySelector('button') as HTMLButtonElement
        expect(parseFloat(getComputedStyle(input).fontSize), 'field font size').toBeGreaterThanOrEqual(16)
        expect(button.getBoundingClientRect().right, 'button right edge').toBeLessThanOrEqual(
          form.getBoundingClientRect().right + 0.5,
        )
        asserted++
      })
    }
  }
})

function renderMembers() {
  render(MembersPage, {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    props: { data: { list: { id: 1, name: 'Liste' }, members: [] } } as any,
  })
  const form = document.querySelector('form') as HTMLFormElement
  return {
    form,
    fields: Array.from(form.querySelectorAll('input')),
    button: form.querySelector('button') as HTMLButtonElement,
  }
}

describe('distribution list members: the manual add row with a coarse pointer', () => {
  for (const base of [14, 18]) {
    for (const width of [320, 375, 640, 667]) {
      test(`${width} px, base ${base} px: fields and button stay inside the row, fields stay usable`, async () => {
        await vpage.viewport(width, 800)
        await emulateTouch(true)
        document.documentElement.style.setProperty('--base-font-size', `${base}px`)
        expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer is coarse').toBe(true)
        const { form, fields, button } = renderMembers()
        await document.fonts.ready
        await tick()
        expect(getComputedStyle(form).display, 'control: the row is a flex row').toBe('flex')
        expect(fields.length, 'control: both fields are there').toBe(2)
        const row = form.getBoundingClientRect()
        for (const field of fields) {
          expect(parseFloat(getComputedStyle(field).fontSize), 'field font size').toBeGreaterThanOrEqual(16)
          expect(field.getBoundingClientRect().right, 'field right edge').toBeLessThanOrEqual(row.right + 0.5)
          expect(field.getBoundingClientRect().width, 'field width').toBeGreaterThanOrEqual(180)
        }
        expect(button.getBoundingClientRect().right, 'button right edge').toBeLessThanOrEqual(row.right + 0.5)
        asserted++
      })
    }
  }

  test('with a mouse the row does not wrap', async () => {
    await vpage.viewport(768, 800)
    expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer is fine').toBe(false)
    const { form, fields } = renderMembers()
    await tick()
    expect(getComputedStyle(form).flexWrap).toBe('nowrap')
    for (const field of fields) expect(getComputedStyle(field).flexBasis).toBe('0%')
    asserted++
  })
})
