/**
 * "Edit committee" on a phone (real Chromium): the button and every control of the dialog are 44 px targets, nothing is wider than the screen, Enter
 * saves and Escape closes.
 */
import '../../../../app.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import { tick } from 'svelte'
import { page as vpage, userEvent } from 'vitest/browser'

vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve(), goto: () => Promise.resolve() }))

import Page from './+page.svelte'

let asserted = 0

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
afterAll(() => {
  // A guard that asserted nothing passes vacuously.
  if (asserted === 0) throw new Error('committee edit dialog suite asserted nothing')
})

const LONG = 'Referat für Hochschulpolitik, Nachhaltigkeit und studentische Selbstverwaltung'

async function mount() {
  render(Page, {
    props: {
      data: {
        committee: { id: 'ou-1', name: LONG, description: 'A description that is long enough to take more than one line on a phone.', kind: 'committee', kind_label: null, parent_id: 'top' },
        members: [], roles: [], history: [], resources: [{ subsystem: 'matrix', status: 'ok', last_error: null, made: true }],
        user: { id: 'admin', roles: [] }, isAdmin: true,
        roster: 'kernel', rights: { editRoster: true, editRoles: true, editStructure: true },
        moveParents: [{ id: 'top', name: 'Studierendenrat' }, { id: 'fin', name: LONG }],
      } as never,
    },
  })
  await document.fonts.ready
  await tick()
  return screen.getByRole('button', { name: /bearbeiten|Edit/ }) as HTMLButtonElement
}

// a radio button or a tick box inside its label is hit through the label (lib/test/touch-targets.ts)
const hit = (el: Element) => (el.matches('input[type="radio"], input[type="checkbox"]') ? (el.closest('label') ?? el) : el)

const targets = (elements: Element[], width: number) => {
  for (const el of elements.map(hit)) {
    const box = el.getBoundingClientRect()
    expect(box.height, `${el.tagName} ${el.textContent?.trim()} height`).toBeGreaterThanOrEqual(44)
    expect(box.width, `${el.tagName} width`).toBeGreaterThanOrEqual(44)
    expect(box.right, `${el.tagName} right edge`).toBeLessThanOrEqual(width + 0.5)
    expect(box.left, `${el.tagName} left edge`).toBeGreaterThanOrEqual(-0.5)
  }
}

describe('committee page: edit committee on a phone', () => {
  for (const width of [320, 375]) {
    test(`${width} px: the button and the dialog controls are 44 px targets and stay on the screen`, async () => {
      await vpage.viewport(width, 800)
      const opener = await mount()
      targets([opener], width)
      expect(document.documentElement.scrollWidth, 'the page does not scroll sideways').toBeLessThanOrEqual(width)
      await fireEvent.click(opener)
      const dialog = screen.getByRole('dialog')
      // a new name shows the sentence about the chat room, the tallest state of the dialog
      await fireEvent.input(within(dialog).getByLabelText('Name'), { target: { value: `${LONG} neu` } })
      const controls = Array.from(dialog.querySelectorAll('input, select, button'))
      expect(controls.length, 'control: name, parent, the two visibility choices, cancel and save are there').toBe(6)
      targets(controls, width)
      const typed = dialog.querySelectorAll('input:not([type="radio"]):not([type="checkbox"]), select')
      for (const field of typed) expect(parseFloat(getComputedStyle(field).fontSize)).toBeGreaterThanOrEqual(16)
      expect(dialog.scrollWidth, 'the dialog does not scroll sideways').toBeLessThanOrEqual(dialog.clientWidth)
      // opening a committee adds the sentences about it and the tick that has to be set
      await fireEvent.click(within(dialog).getByRole('radio', { name: /^(Öffentlich|Public)$/ }))
      const yes = within(dialog).getByRole('checkbox', { name: /öffentlich machen|make it public/ })
      targets([yes], width)
      expect(dialog.scrollWidth, 'the dialog with the notice does not scroll sideways').toBeLessThanOrEqual(dialog.clientWidth)
      asserted++
    })
  }

  test('Enter in the name field saves, Escape closes', async () => {
    await vpage.viewport(375, 800)
    const sent: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(init?.body as string))
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    const opener = await mount()
    await fireEvent.click(opener)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await fireEvent.click(opener)
    const field = within(screen.getByRole('dialog')).getByLabelText('Name') as HTMLInputElement
    await userEvent.fill(field, 'Neuer Name')
    field.focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(sent).toEqual([{ name: 'Neuer Name' }]))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    asserted++
  })
})
