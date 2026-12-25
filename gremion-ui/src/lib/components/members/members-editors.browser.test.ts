// The roles and offices pages in real Chromium at phone width: nothing scrolls sideways, every control of the editors is at
// least a 44 px target and every text field at least 16 px, and the rights are reached and ticked with the keyboard.
import '../../../app.css'
// The fonts the app ships: without them the run measures the fallback fonts of the machine.
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import '@fontsource/archivo-narrow/500.css'
import '@fontsource/archivo-narrow/600.css'
import '@fontsource/jetbrains-mono/400.css'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { page, userEvent } from 'vitest/browser'
import RolesPage from '../../../routes/members/roles/+page.svelte'
import OfficePage from '../../../routes/members/offices/[id]/+page.svelte'

vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn(async () => {}) }))

const right = (key: string, labelDe: string, over: Record<string, unknown> = {}) => ({ key, labelDe, labelEn: labelDe, privileged: false, notYetActive: false, module: 'kernel', ...over })
const RIGHTS = [
  right('idt.membership.manage', 'Mitgliedschaften verwalten und Gremienzugehörigkeiten dauerhaft nachführen', { privileged: true, notYetActive: true }),
  right('idt.members.view', 'Mitglieder sehen'),
]
const LONG = 'Kassenverantwortungsgesamtzuständigkeitsstelle'
const role = { key: 'cr_000000000001', labelDe: LONG, labelEn: LONG, unitId: 'u', privileged: true, rights: ['files.use'], origin: 'customer_defined', state: 'active' }

afterEach(() => cleanup())

async function noSidewaysScroll() {
  void document.body.offsetWidth
  await document.fonts.ready
  // Not document.fonts.check(): it also answers true where no face of that name is registered at all.
  const loaded = [...document.fonts].some((f) => f.family.replace(/["']/g, '') === 'Inter' && f.status === 'loaded')
  expect(loaded, 'control: the shipped body font is loaded').toBe(true)
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
}

const sized = (root: ParentNode) => {
  const rows = [...root.querySelectorAll<HTMLElement>('input[type=checkbox], input[type=radio]')].map((i) => i.closest('label')!)
  expect(rows.length).toBeGreaterThan(0)
  for (const el of [...rows, ...root.querySelectorAll<HTMLElement>('input[type=text], input:not([type]), input[type=number], button')]) {
    const box = el.getBoundingClientRect()
    if (box.width === 0) continue
    expect(box.height, el.outerHTML.slice(0, 120)).toBeGreaterThanOrEqual(43.5)
  }
  for (const el of root.querySelectorAll<HTMLElement>('input:not([type=checkbox]):not([type=radio])')) {
    expect(parseFloat(getComputedStyle(el).fontSize)).toBeGreaterThanOrEqual(16)
  }
}

describe.each([320, 375])('at %i px', (width) => {
  test('the roles page and its create dialog', async () => {
    await page.viewport(width, 700)
    document.documentElement.lang = 'de'
    const r = render(RolesPage, { props: { data: { units: [{ id: 'u', name: LONG }], customerWide: false, selected: 'u', roles: [role], rights: RIGHTS, error: null, warnings: [] } as never } })
    await noSidewaysScroll()
    await page.getByRole('button', { name: 'Neue Rolle', exact: true }).click()
    const dialog = document.querySelector<HTMLElement>('[role=dialog]')!
    sized(dialog)
    await noSidewaysScroll()
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth)
    const box = dialog.getBoundingClientRect()
    expect(box.top).toBeGreaterThanOrEqual(0)
    expect(box.bottom).toBeLessThanOrEqual(window.innerHeight)
    r.unmount()
  })

  test('the list of the unit picker stays on the screen with a long name', async () => {
    await page.viewport(width, 700)
    document.documentElement.lang = 'de'
    render(RolesPage, { props: { data: { units: [{ id: 'u', name: LONG }], customerWide: false, selected: 'u', roles: [role], rights: RIGHTS, error: null, warnings: [] } as never } })
    document.querySelector<HTMLElement>('[role=combobox]')!.focus()
    await userEvent.keyboard('{Enter}')
    await expect.element(page.getByRole('option', { name: LONG })).toBeVisible()
    await noSidewaysScroll()
    const list = document.querySelector<HTMLElement>('[role=listbox]')!.getBoundingClientRect()
    expect(list.left).toBeGreaterThanOrEqual(0)
    expect(list.right).toBeLessThanOrEqual(width)
    // The long name wraps inside its option, and neither mark is squeezed to make room for it.
    const option = document.querySelector<HTMLElement>('[role=option]')!
    expect(option.scrollWidth, 'the name stays inside its option').toBeLessThanOrEqual(option.clientWidth)
    expect(option.querySelector('svg')!.getBoundingClientRect().width, 'check mark').toBe(16)
    expect(document.querySelector('[role=combobox] svg')!.getBoundingClientRect().width, 'arrow of the button').toBe(16)
  })

  test('the office page: targets, text size and the keyboard', async () => {
    await page.viewport(width, 700)
    document.documentElement.lang = 'de'
    const office = { id: 'o', title: LONG, graceDays: 14, holders: 1, holderNames: ['Ada Lovelace'], rights: [] as string[], bundleEmpty: true }
    const r = render(OfficePage, { props: { data: { selected: 'u', office, rights: RIGHTS, error: null } as never } })
    sized(r.container)
    await noSidewaysScroll()
    const first = r.container.querySelector<HTMLInputElement>('input[type=checkbox]')!
    first.focus()
    await userEvent.keyboard(' ')
    expect(first.checked).toBe(true)
    expect(document.activeElement).toBe(first)
    expect(first.matches(':focus-visible')).toBe(true)
  })
})
