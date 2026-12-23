/**
 * The schedule field of the content editor on a narrow touch screen (real Chromium): with the larger touch text
 * (#219) the field and its calendar button stay inside the card, and a full date and time stays readable.
 */
import '../../../app.css'
import '@fontsource/inter/400.css'
import { afterAll, afterEach, describe, expect, test } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { tick } from 'svelte'
import { cdp, page as vpage } from 'vitest/browser'

import DateTimeDe from './DateTimeDe.svelte'

let asserted = 0

async function emulateTouch(enabled: boolean) {
  await cdp().send('Emulation.setTouchEmulationEnabled', enabled ? { enabled, maxTouchPoints: 5 } : { enabled })
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
}

afterEach(async () => {
  cleanup()
  document.getElementById('field-card')?.remove()
  document.documentElement.style.removeProperty('--base-font-size')
  await emulateTouch(false)
})
afterAll(() => {
  // A guard that asserted nothing passes vacuously.
  if (asserted === 0) throw new Error('schedule field suite asserted nothing')
})

/** The field as the editor places it: a page with 16 px padding, a preview card, a wrapping flex row. */
async function mount() {
  const host = document.createElement('div')
  host.id = 'field-card'
  host.style.padding = '0 16px'
  host.innerHTML =
    '<div style="border:1px solid;padding:12px 14px"><div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px"></div></div>'
  document.body.appendChild(host)
  const sched = host.firstElementChild!.firstElementChild as HTMLElement
  render(DateTimeDe, { target: sched, props: { value: '28.08.2028 14:30', label: 'Zeitpunkt' } })
  await document.fonts.ready
  await tick()
  return {
    sched,
    field: sched.querySelector('input[type="text"]') as HTMLInputElement,
    button: sched.querySelector('button') as HTMLButtonElement,
  }
}

describe('content editor: the schedule field with a coarse pointer', () => {
  for (const base of [14, 18]) {
    for (const width of [320, 340, 360]) {
      test(`${width} px, base ${base} px: field and button stay inside the card, the value is readable`, async () => {
        await vpage.viewport(width, 800)
        await emulateTouch(true)
        document.documentElement.style.setProperty('--base-font-size', `${base}px`)
        expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer is coarse').toBe(true)
        const { sched, field, button } = await mount()
        expect(parseFloat(getComputedStyle(field).fontSize), 'field font size').toBeGreaterThanOrEqual(16)
        const right = sched.getBoundingClientRect().right + 0.5
        expect(field.getBoundingClientRect().right, 'field right edge').toBeLessThanOrEqual(right)
        expect(button.getBoundingClientRect().right, 'button right edge').toBeLessThanOrEqual(right)
        expect(field.scrollWidth, 'the value is not cut off').toBeLessThanOrEqual(field.clientWidth)
        asserted++
      })
    }
  }

  test('with a mouse the button stays beside the field', async () => {
    await vpage.viewport(320, 800)
    expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer is fine').toBe(false)
    const { field, button } = await mount()
    expect(getComputedStyle(field.parentElement!).flexWrap).toBe('nowrap')
    expect(button.getBoundingClientRect().left).toBeGreaterThan(field.getBoundingClientRect().right)
    asserted++
  })
})
