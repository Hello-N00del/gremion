// @vitest-environment jsdom
//
// The roles and offices pages shown to an English reader: no German word may come out of a page or its dialogs (the data below
// is English words only). Mounted in the browser build, as english-render.modules.test.ts does: the select and dialog
// primitives set a context a server render of this project refuses.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import RolesPage from './+page.svelte'
import RolePage from './[key]/+page.svelte'
import OfficesPage from '../offices/+page.svelte'
import OfficePage from '../offices/[id]/+page.svelte'
import { fragmentsOf } from '$lib/i18n/lang-marks.testkit'
import { containsGermanOrStem } from '$lib/i18n/german-words.testkit'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn() }))

const right = { key: 'idt.membership.manage', labelDe: 'Manage memberships', labelEn: 'Manage memberships', privileged: true, notYetActive: true, module: 'kernel' }
const role = (over: Record<string, unknown>) => ({ key: 'cr_000000000001', labelDe: 'Cash desk', labelEn: 'Cash desk', unitId: 'u', privileged: true, rights: ['files.use'], origin: 'customer_defined', state: 'active', ...over })
const office = (over: Record<string, unknown>) => ({ id: 'o', title: 'Treasurer', graceDays: 14, holders: 1, holderNames: ['Ada Lovelace'], rights: [], bundleEmpty: true, ...over })
const units = [{ id: 'u', name: 'Plenary' }]
const base = { units, selected: 'u', rights: [right], error: null, warnings: [] }

const AREAS: Array<[string, unknown, Record<string, unknown>, string | null]> = [
  ['roles list and new role', RolesPage, { ...base, customerWide: true, roles: [role({}), role({ key: 'chair', labelDe: 'Chair', labelEn: 'Chair', origin: 'vendor_default', unitId: null }), role({ key: 'cr_b', state: 'retired' })] }, 'New role'],
  ['roles, none to manage', RolesPage, { ...base, units: [], customerWide: false, selected: null, roles: [] }, null],
  ['role, editable, retire question', RolePage, { selected: 'u', role: role({}), rights: [right], error: null }, 'Retire'],
  ['role, built in', RolePage, { selected: 'u', role: role({ origin: 'vendor_default' }), rights: [right], error: null }, null],
  ['offices list and new office', OfficesPage, { ...base, offices: [office({}), office({ id: 'p', holders: 0, holderNames: [], bundleEmpty: false })] }, 'New office'],
  ['offices, none', OfficesPage, { ...base, offices: [] }, null],
  ['office', OfficePage, { selected: 'u', office: office({}), rights: [right], error: null }, null],
]

const germanIn = (locale: 'de' | 'en'): string[] =>
  fragmentsOf(document.body.innerHTML, locale)
    .map((f) => f.text)
    .filter((text) => containsGermanOrStem(text))

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
})

describe('English requests show no German from the roles and offices pages', () => {
  test.each(AREAS)('%s', async (_name, component, data, open) => {
    document.documentElement.lang = 'en'
    render(component as never, { props: { data } as never })
    // the dialog is part of what is read: open it where the page has one
    if (open !== null) await fireEvent.click(screen.getByRole('button', { name: open }))
    expect(screen.queryAllByRole('dialog')).toHaveLength(open === null ? 0 : 1)
    expect(document.body.textContent!.length).toBeGreaterThan(20)
    expect(germanIn('en')).toEqual([])
  })

  test('the probe sees German when the same page is shown to a German reader', () => {
    document.documentElement.lang = 'de'
    render(OfficesPage as never, { props: { data: { ...base, offices: [] } } as never })
    expect(germanIn('de').length).toBeGreaterThan(0)
  })
})
