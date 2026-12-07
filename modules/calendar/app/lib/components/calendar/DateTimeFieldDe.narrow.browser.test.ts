import '../../../app.css'
import '@fontsource/inter/400.css'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'
import { tick } from 'svelte'
import { page as vpage } from 'vitest/browser'

/**
 * The date fields of the calendar dialog on narrow screens (real Chromium, Inter loaded as in the app).
 *
 * Pilot test pass: the dialog clipped the time ("20:0") at about 660 px. The field row carried the class name
 * `row`, which the global stylesheet also defines for list rows (14 px side padding, a bottom border, a hover
 * fill), so the text field lost 28 px of its width. Required: the full "TT.MM.JJJJ HH:MM" is visible at every
 * width from 320 px up, with room to spare for a classic scrollbar and wider digit forms; below 640 px the field
 * and its calendar button are 44 px touch targets and the text is 16 px (operator rule).
 */
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('svelte-sonner', () => ({ toast }))

import CreateEventDialog from './CreateEventDialog.svelte'
import DateTimeFieldDe from './DateTimeFieldDe.svelte'

const PREFILL = new Date(2026, 10, 11, 20, 0)
let asserted = 0

beforeEach(() => {
  document.documentElement.lang = 'de'
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify({ success: true, data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    ),
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.getElementById('field-host')?.remove()
})
afterAll(() => {
  // A guard that asserted nothing passes vacuously.
  if (asserted === 0) throw new Error('date field narrow suite asserted nothing')
})

async function mountDialog() {
  await document.fonts.load('400 14px Inter')
  await document.fonts.load('400 16px Inter')
  render(CreateEventDialog, { props: { open: true, prefillDate: PREFILL } })
  await tick()
  await document.fonts.ready
  await tick()
}

function field(id: string): HTMLInputElement {
  const el = document.getElementById(id)
  if (!(el instanceof HTMLInputElement)) throw new Error(`#${id} is not an input`)
  return el
}

/** The width the input's own text needs, measured with the input's font. */
function textWidth(input: HTMLInputElement): number {
  const cs = getComputedStyle(input)
  const probe = document.createElement('span')
  probe.textContent = input.value
  probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${cs.font};letter-spacing:${cs.letterSpacing};font-feature-settings:${cs.fontFeatureSettings};font-variant-numeric:${cs.fontVariantNumeric}`
  document.body.append(probe)
  const w = probe.getBoundingClientRect().width
  probe.remove()
  return w
}

function contentWidth(input: HTMLInputElement): number {
  const cs = getComputedStyle(input)
  return input.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
}

/** Room that must be left beside the text: half of a classic 17 px scrollbar, plus a little for font differences. */
const SPARE = 16

describe('calendar dialog date fields: the whole value is visible', () => {
  for (const width of [320, 375, 500, 639, 640, 660, 700, 768, 1280]) {
    test(`${width} px: start and end show TT.MM.JJJJ HH:MM with room to spare`, async () => {
      await vpage.viewport(width, 800)
      await mountDialog()
      for (const id of ['ce-start', 'ce-end']) {
        const input = field(id)
        expect(input.value).toBe(id === 'ce-start' ? '11.11.2026 20:00' : '11.11.2026 21:00')
        expect(input.scrollWidth, `${id} scrollWidth`).toBeLessThanOrEqual(input.clientWidth)
        expect(contentWidth(input) - textWidth(input), `${id} room beside the text`).toBeGreaterThanOrEqual(SPARE)
        asserted++
      }
      // all-day: the date alone
      field('ce-allday').click()
      await tick()
      for (const id of ['ce-start', 'ce-end']) {
        expect(contentWidth(field(id)) - textWidth(field(id)), `${id} all-day room`).toBeGreaterThanOrEqual(SPARE)
      }
    })
  }

  test('the field row is not a list row: no side padding, no border, no hover fill from the global .row rule', async () => {
    await vpage.viewport(660, 800)
    await mountDialog()
    const row = field('ce-start').parentElement as HTMLElement
    const cs = getComputedStyle(row)
    expect(cs.paddingLeft).toBe('0px')
    expect(cs.paddingRight).toBe('0px')
    expect(cs.borderBottomWidth).toBe('0px')
    asserted++
  })

  test('a hint under the field does not put a line under the row', async () => {
    await vpage.viewport(660, 800)
    await mountDialog()
    const input = field('ce-start')
    input.value = 'bald'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    expect(document.getElementById('ce-start-hint')).not.toBeNull()
    expect(getComputedStyle(input.parentElement as HTMLElement).borderBottomWidth).toBe('0px')
    asserted++
  })
})

describe('calendar dialog date fields below 640 px: touch targets and 16 px text', () => {
  for (const width of [320, 375, 639]) {
    test(`${width} px: the text field and the calendar button are 44 px tall, the button 44 wide, the text 16 px`, async () => {
      await vpage.viewport(width, 800)
      await mountDialog()
      for (const id of ['ce-start', 'ce-end']) {
        const input = field(id)
        const button = input.parentElement?.querySelector('button.cal') as HTMLElement
        expect(button).not.toBeNull()
        expect(input.getBoundingClientRect().height, `${id} height`).toBeGreaterThanOrEqual(44)
        expect(parseFloat(getComputedStyle(input).fontSize), `${id} font size`).toBeGreaterThanOrEqual(16)
        const b = button.getBoundingClientRect()
        expect(b.width, `${id} button width`).toBeGreaterThanOrEqual(44)
        expect(b.height, `${id} button height`).toBeGreaterThanOrEqual(44)
        asserted++
      }
    })
  }

  test('at 660 px the compact desktop field stays (positive control)', async () => {
    await vpage.viewport(660, 800)
    await mountDialog()
    const input = field('ce-start')
    expect(input.getBoundingClientRect().height).toBeLessThan(44)
    expect(parseFloat(getComputedStyle(input).fontSize)).toBeLessThan(16)
    asserted++
  })
})

describe('the field alone in a narrow box', () => {
  test.each([180, 200, 260])('%i px wide: the picker button wraps below the field rather than squeezing the text', async (box) => {
    await vpage.viewport(800, 600)
    const host = document.createElement('div')
    host.id = 'field-host'
    host.style.cssText = `width:${box}px`
    document.body.append(host)
    await document.fonts.load('400 14px Inter')
    render(DateTimeFieldDe, { target: host, props: { id: 'solo', label: 'Beginn', value: '2026-11-11T20:00' } })
    await tick()
    await document.fonts.ready
    const input = field('solo')
    expect(input.scrollWidth).toBeLessThanOrEqual(input.clientWidth)
    expect(contentWidth(input) - textWidth(input)).toBeGreaterThanOrEqual(SPARE)
    // the button never pokes out of the box
    const button = host.querySelector('button.cal') as HTMLElement
    expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(host.getBoundingClientRect().right + 0.5)
    asserted++
  })
})
