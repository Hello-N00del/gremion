/**
 * The two term dates of the assign-office dialog stay readable with a coarse pointer (real Chromium, Inter loaded as
 * in the app), where the date text is the larger touch text (#219): the empty field's format hint and a typed date
 * fit, and the calendar button wraps below a field that has no room beside it.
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
import { DateTimeFieldDe } from '$lib/components/ui/date-field'

let asserted = 0

async function emulateTouch(enabled: boolean) {
  await cdp().send('Emulation.setTouchEmulationEnabled', enabled ? { enabled, maxTouchPoints: 5 } : { enabled })
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
}

/** A touch device at one of the text size settings, both asserted so no case can pass on the wrong device. */
async function onTouch(base: number) {
  await emulateTouch(true)
  document.documentElement.style.setProperty('--base-font-size', `${base}px`)
  expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer is coarse').toBe(true)
  expect(getComputedStyle(document.body).fontSize, 'control: the text size setting').toBe(`${base}px`)
}

afterEach(async () => {
  cleanup()
  document.getElementById('field-host')?.remove()
  document.documentElement.style.removeProperty('--base-font-size')
  document.documentElement.lang = ''
  await emulateTouch(false)
})
afterAll(() => {
  // A guard that asserted nothing passes vacuously.
  if (asserted === 0) throw new Error('assign-office term date suite asserted nothing')
})

async function openAssignDialog() {
  await document.fonts.load('400 14px Inter')
  await document.fonts.load('400 16px Inter')
  render(Page, {
    props: {
      data: {
        committee: { id: 'ou-1', name: 'Committee', description: null },
        members: [{ id: 'm-1', user_keycloak_id: 'u-1', membership_type: 'elected', displayName: 'Member' }],
        roles: [{ id: 'r-1', name: 'Office', election_method: 'elected', currentAssignment: null }],
        history: [],
        resources: [],
        user: { id: 'admin', roles: [] },
        isAdmin: true,
      } as never,
    },
  })
  await fireEvent.click(screen.getByRole('button', { name: /Assign office|Amt zuweisen/ }))
  await document.fonts.ready
  await tick()
}

function field(id: string): HTMLInputElement {
  const el = document.getElementById(id)
  if (!(el instanceof HTMLInputElement)) throw new Error(`#${id} is not an input`)
  return el
}

/** The width a text needs in the input's own font. */
function textWidth(input: HTMLInputElement, text: string): number {
  const cs = getComputedStyle(input)
  const probe = document.createElement('span')
  probe.textContent = text
  // Longhands: the computed `font` shorthand can be empty, and the text would be measured in the body font.
  probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font-family:${cs.fontFamily};font-size:${cs.fontSize};font-weight:${cs.fontWeight};font-style:${cs.fontStyle};letter-spacing:${cs.letterSpacing};font-feature-settings:${cs.fontFeatureSettings};font-variant-numeric:${cs.fontVariantNumeric}`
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

/** Inter's digits differ in width and 1 is the narrowest: a typed date in wide digits. */
const WIDE_DATE = '04.04.2044'

describe('assign-office dialog with a coarse pointer: both term dates stay readable', () => {
  for (const lang of ['de', 'en']) {
    for (const base of [14, 18]) {
      for (const width of [320, 640, 1024]) {
        test(`${lang}, ${width} px, base ${base} px: the format hint and a typed date fit`, async () => {
          await vpage.viewport(width, 800)
          await onTouch(base)
          document.documentElement.lang = lang
          await openAssignDialog()
          for (const id of ['assign-start', 'assign-end']) {
            const input = field(id)
            expect(parseFloat(getComputedStyle(input).fontSize), `${id} font size`).toBeGreaterThanOrEqual(16)
            expect(input.placeholder, `${id} control: it has a format hint`).not.toBe('')
            for (const text of [input.placeholder, WIDE_DATE]) {
              expect(contentWidth(input) - textWidth(input, text), `${id} room for ${text}`).toBeGreaterThanOrEqual(0)
            }
            const row = input.parentElement as HTMLElement
            const right = row.getBoundingClientRect().right + 0.5
            expect(input.getBoundingClientRect().right, `${id} inside its row`).toBeLessThanOrEqual(right)
            const button = row.querySelector('button') as HTMLButtonElement
            expect(button.getBoundingClientRect().right, `${id} button inside its row`).toBeLessThanOrEqual(right)
            asserted++
          }
        })
      }
    }
  }

  test('with a mouse the row does not wrap and the field takes what the button leaves', async () => {
    await vpage.viewport(768, 800)
    expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer is fine').toBe(false)
    await openAssignDialog()
    const input = field('assign-start')
    expect(getComputedStyle(input.parentElement as HTMLElement).flexWrap).toBe('nowrap')
    expect(getComputedStyle(input).flexBasis).toBe('0%')
    expect(getComputedStyle(input).minWidth).toBe('0px')
    asserted++
  })

  test('in a box narrower than the field asks for, the field does not poke out of it', async () => {
    await vpage.viewport(800, 600)
    await onTouch(18)
    const host = document.createElement('div')
    host.id = 'field-host'
    host.style.cssText = 'width:90px'
    document.body.append(host)
    render(DateTimeFieldDe, { target: host, props: { id: 'solo', label: 'Start', dateOnly: true } })
    await tick()
    expect(field('solo').getBoundingClientRect().right).toBeLessThanOrEqual(host.getBoundingClientRect().right + 0.5)
    asserted++
  })
})
