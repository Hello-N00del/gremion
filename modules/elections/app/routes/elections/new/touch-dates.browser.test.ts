/**
 * Step 4 of the election wizard with a coarse pointer (real Chromium): the start and end fields have the larger
 * touch text (#219). They stand side by side only where both fit; otherwise the second goes below the first.
 * The page stands in the app shell's content column, and no step of the wizard widens it on a phone.
 */
import '../../../app.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { tick } from 'svelte'
import { cdp, page as vpage } from 'vitest/browser'

vi.mock('$app/navigation', () => ({ goto: () => Promise.resolve() }))

/** Long words as a title, a committee or a person can have them. */
const LONG = 'Kassenverantwortungsgesamtzuständigkeitsstelle'
const LONG_EMAIL = 'maximiliane-friederike.beispielmann@studierende.example.org'

import Page from './+page.svelte'
import ElectionsNotice from '$lib/components/elections-notice/ElectionsNotice.svelte'
import { contentRight, shellMain } from '$lib/test/shell-main'

let asserted = 0

async function emulateTouch(enabled: boolean) {
  await cdp().send('Emulation.setTouchEmulationEnabled', enabled ? { enabled, maxTouchPoints: 5 } : { enabled })
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ user_keycloak_id: 'u1', email: LONG_EMAIL, name: LONG }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})
afterEach(async () => {
  cleanup()
  shell?.remove()
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('lang')
  document.documentElement.style.removeProperty('--base-font-size')
  await emulateTouch(false)
})
afterAll(() => {
  // A guard that asserted nothing passes vacuously.
  if (asserted === 0) throw new Error('election schedule suite asserted nothing')
})

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const NEXT = /^(Next|Weiter)/
const next = () => fireEvent.click(screen.getByRole('button', { name: NEXT }))

// Spelled out: the lint of a module's own files does not resolve $lib, and the helper's return type is `any` there.
let shell: { main: HTMLElement; remove: () => void } | undefined

/** Fills in the wizard up to the last asked step; `onStep` sees each step on the way. */
async function walkWizard(last: number, onStep: (step: number) => void = () => {}) {
  shell = shellMain()
  // As the elections layout does: the scope notice, then the page.
  render(ElectionsNotice, { target: shell.main })
  render(Page, { target: shell.main, props: { data: { committees: [{ id: 'c1', name: LONG }] } as never } })
  const at = async (step: number) => {
    await document.fonts.ready
    await tick()
    onStep(step)
    return step === last
  }
  await fireEvent.input(byId('title'), { target: { value: LONG } })
  await fireEvent.input(byId('shortName'), { target: { value: 'election' } })
  await fireEvent.change(byId('committee'), { target: { value: 'c1' } })
  if (await at(1)) return
  await next()
  await fireEvent.input(byId('q-0'), { target: { value: 'Who?' } })
  for (const [i, answer] of Array.from(document.querySelectorAll('.wiz-ans-row input')).entries()) {
    await fireEvent.input(answer, { target: { value: `Option ${i + 1}` } })
  }
  if (await at(2)) return
  await next()
  await vi.waitFor(() => expect(screen.getByRole('button', { name: NEXT })).toBeEnabled())
  if (await at(3)) return
  await next()
  await fireEvent.input(byId('startsAt'), { target: { value: '2044-12-24T20:30' } })
  await fireEvent.input(byId('endsAt'), { target: { value: '2044-12-31T20:30' } })
  if (await at(4)) return
  await next()
  await at(5)
}

async function openScheduleStep() {
  await walkWizard(4)
  const start = byId<HTMLInputElement>('startsAt')
  const end = byId<HTMLInputElement>('endsAt')
  return { start, end, row: start.closest('.wiz-row2') as HTMLElement }
}

/** The width the field needs to show all of its parts at its current text size. */
function neededWidth(field: HTMLInputElement): number {
  // Without the max-width of the touch rules, which would cap the measure at the room the field already has.
  field.style.width = 'max-content'
  field.style.maxWidth = 'none'
  const width = field.getBoundingClientRect().width
  field.style.removeProperty('width')
  field.style.removeProperty('max-width')
  return width
}

describe('election wizard: the schedule fields with a coarse pointer', () => {
  for (const base of [14, 18]) {
    // 830 px: the side rail is back beside the card.
    for (const width of [320, 375, 500, 540, 640, 830, 1024]) {
      test(`${width} px, base ${base} px: the fields stay inside the card and are not squeezed`, async () => {
        await vpage.viewport(width, 800)
        await emulateTouch(true)
        document.documentElement.style.setProperty('--base-font-size', `${base}px`)
        expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer is coarse').toBe(true)
        const { start, end, row } = await openScheduleStep()
        const card = row.closest('.wiz-card') as HTMLElement
        // The card must stay on the page (fields that cannot shrink widen it), and the fields inside the card.
        const page = card.closest('.wiz') as HTMLElement
        const pageRight = page.getBoundingClientRect().right - parseFloat(getComputedStyle(page).paddingRight)
        expect(card.getBoundingClientRect().right, 'card right edge').toBeLessThanOrEqual(pageRight + 0.5)
        // Beside the card, a widened card pushes the side rail off the page while its own edge stays inside.
        const rail = page.querySelector('.wiz-rail') as HTMLElement
        expect(rail.getBoundingClientRect().right, 'side rail right edge').toBeLessThanOrEqual(pageRight + 0.5)
        const content = card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight) - 1
        const stacked = end.getBoundingClientRect().top >= start.getBoundingClientRect().bottom
        for (const field of [start, end]) {
          expect(parseFloat(getComputedStyle(field).fontSize), 'field font size').toBeGreaterThanOrEqual(16)
          expect(field.getBoundingClientRect().right, 'field right edge').toBeLessThanOrEqual(content + 0.5)
          expect(field.getBoundingClientRect().width, 'field width').toBeGreaterThanOrEqual(neededWidth(field) - 0.5)
        }
        const gap = parseFloat(getComputedStyle(row).columnGap)
        const bothFit = neededWidth(start) + gap + neededWidth(end) <= row.getBoundingClientRect().width + 0.05
        expect(stacked, 'side by side exactly where the row holds both').toBe(!bothFit)
        asserted++
      })
    }
  }

  // 830 px: the side rail stands beside the card, and the steps are held in one line again.
  const SCREENS = [[320, true], [375, true], [412, true], [320, false], [375, false], [830, false]] as const
  // German words are the longer ones, on the buttons, the step names and the headings.
  for (const [lang, [width, touch]] of ['de', 'en'].flatMap((l) => SCREENS.map((screen) => [l, screen] as const))) {
    test(`${lang}, ${width} px, ${touch ? 'coarse' : 'fine'} pointer: no step of the wizard is wider than the shell's content`, async () => {
      document.documentElement.lang = lang
      await vpage.viewport(width, 800)
      await emulateTouch(touch)
      const seen: number[] = []
      await walkWizard(5, (step) => {
        const main = shell!.main
        const right = contentRight(main)
        expect(main.scrollWidth, `step ${step}: the content column does not scroll sideways`).toBeLessThanOrEqual(main.clientWidth)
        const card = main.querySelector('.wiz-card')!
        expect(card.getBoundingClientRect().right, `step ${step}: card right edge`).toBeLessThanOrEqual(right + 0.5)
        for (const field of card.querySelectorAll('input, select, textarea')) {
          expect(field.getBoundingClientRect().right, `step ${step}: ${field.id || field.tagName} right edge`).toBeLessThanOrEqual(right + 0.5)
        }
        seen.push(step)
      })
      expect(seen, 'control: every step was measured').toEqual([1, 2, 3, 4, 5])
      expect(screen.getByRole('button', { name: lang === 'de' ? 'Zurück' : 'Back' }), 'control: the wizard speaks the language').toBeInTheDocument()
      asserted++
    })
  }

  test('with a mouse on a wide screen the two fields stand side by side', async () => {
    await vpage.viewport(1024, 800)
    expect(matchMedia('(pointer: coarse)').matches, 'control: the pointer is fine').toBe(false)
    const { start, end } = await openScheduleStep()
    expect(end.getBoundingClientRect().top).toBe(start.getBoundingClientRect().top)
    asserted++
  })
})
