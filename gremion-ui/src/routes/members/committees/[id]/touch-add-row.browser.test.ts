/**
 * The row that searches for a new committee member fits a phone with a coarse pointer (real Chromium), where the
 * search field and the type select have the larger touch text (#219): the row wraps, nothing leaves the panel.
 */
import '../../../../app.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { tick } from 'svelte'
import { cdp, page as vpage } from 'vitest/browser'

vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve(), goto: () => Promise.resolve() }))

import Page from './+page.svelte'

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
  if (asserted === 0) throw new Error('committee add-member row suite asserted nothing')
})

async function openAddRow() {
  render(Page, {
    props: {
      data: {
        committee: { id: 'ou-1', name: 'Committee', description: null },
        members: [],
        roles: [],
        history: [],
        resources: [],
        user: { id: 'admin', roles: [] },
        isAdmin: true,
      } as never,
    },
  })
  await fireEvent.click(screen.getByRole('button', { name: /Add member/ }))
  await document.fonts.ready
  await tick()
  const field = screen.getByPlaceholderText(/Search name or email/) as HTMLInputElement
  const row = field.parentElement as HTMLElement
  return {
    row,
    field,
    select: row.querySelector('select') as HTMLSelectElement,
    button: row.querySelector('button') as HTMLButtonElement,
  }
}

describe('committee page: the add-member row with a coarse pointer', () => {
  for (const base of [14, 18]) {
    for (const width of [320, 375, 500]) {
      test(`${width} px, base ${base} px: field, select and button stay inside the row`, async () => {
        await vpage.viewport(width, 800)
        await emulateTouch(true)
        document.documentElement.style.setProperty('--base-font-size', `${base}px`)
        expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer is coarse').toBe(true)
        const { row, field, select, button } = await openAddRow()
        expect(getComputedStyle(row).display, 'control: the row is a flex row').toBe('flex')
        expect(parseFloat(getComputedStyle(field).fontSize), 'field font size').toBeGreaterThanOrEqual(16)
        const right = row.getBoundingClientRect().right + 0.5
        for (const el of [field, select, button]) {
          expect(el.getBoundingClientRect().right, `${el.tagName} right edge`).toBeLessThanOrEqual(right)
        }
        expect(field.getBoundingClientRect().width, 'search field width').toBeGreaterThanOrEqual(180)
        asserted++
      })
    }
  }

  test('with a mouse the row does not wrap', async () => {
    await vpage.viewport(768, 800)
    expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer is fine').toBe(false)
    const { row, field } = await openAddRow()
    expect(getComputedStyle(row).flexWrap).toBe('nowrap')
    expect(getComputedStyle(field).flexBasis).toBe('0%')
    asserted++
  })
})
