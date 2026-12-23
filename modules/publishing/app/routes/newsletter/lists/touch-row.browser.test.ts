/**
 * The row that creates a distribution list fits a phone with a coarse pointer (real Chromium), where the text field
 * has the larger touch text (#219): the field gives way, the button stays on screen.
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
