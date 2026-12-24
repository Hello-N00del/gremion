import '../../app.css'
// The pages of the member area on a phone (375 px, real Chromium): every control is a 44 px target, every text field has 16 px text (no zoom on focus),
// and nothing scrolls sideways. The panels and the editors have their own suites; this one measures whole pages and their dialogs.
import { describe, test, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import { tick } from 'svelte'
import { page as vpage } from 'vitest/browser'

vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn() }))
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/members'), data: {} } }))

import MembersPage from './+page.svelte'
import CommitteePage from './committees/[id]/+page.svelte'
import NewCommitteePage from './committees/new/+page.svelte'
import OfficesPage from './offices/+page.svelte'
import RolePage from './roles/[key]/+page.svelte'

const LONG = 'Kommission für Studium, Lehre und die Verwaltung studentischer Angelegenheiten'

beforeEach(async () => {
  document.documentElement.lang = 'de'
  await vpage.viewport(375, 812)
})
afterEach(() => cleanup())

const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0 && !el.closest('.sr-only')
const CONTROLS = 'button, select, textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([tabindex="-1"]), a[href]'

/** The controls that are too small, as readable lines: an empty list is a pass. */
function undersized(root: ParentNode): string[] {
  const controls = Array.from(root.querySelectorAll<HTMLElement>(CONTROLS)).filter(visible)
  expect(controls.length).toBeGreaterThan(0)
  return controls.flatMap((el) => {
    const name = `${el.tagName} ${el.textContent?.trim().slice(0, 30) || el.getAttribute('aria-label') || el.id}`
    const height = Math.round(el.getBoundingClientRect().height)
    const field = /^(SELECT|TEXTAREA|INPUT)$/.test(el.tagName)
    const font = parseFloat(getComputedStyle(el).fontSize)
    return [...(height < 44 ? [`${name}: ${height} px high`] : []), ...(field && font < 16 ? [`${name}: ${font} px text`] : [])]
  })
}
const sideScroll = () => Math.max(0, document.documentElement.scrollWidth - 375)

const person = (id: string, name: string) => ({ id, name, email: `${id}@example.org`, enabled: true, roles: ['Mitglied'], scopes: [], memberships: [], placed: true })

describe('the member area at 375 px', () => {
  test('the member list with its links to the invite pages', async () => {
    render(MembersPage, { props: { data: { members: [person('mira', 'Maximiliane Beispielhausen-Musterfrau')], isAdmin: true, roster: 'kernel', canInvite: true } as never } })
    await tick()
    expect(undersized(document.body)).toEqual([])
    expect(sideScroll()).toBe(0)
  })

  // every administrator's list has a locked switch (their own account), and its reason must not take the width of the row
  test.each([375, 768, 1280])('a member list with locked account switches keeps every row readable at %i px', async (width) => {
    await vpage.viewport(width, 812)
    document.body.style.padding = '0 16px'
    const members = [
      person('mira', 'Maximiliane Beispielhausen-Musterfrau'),
      { ...person('jo', 'Jo Beispiel'), locked: 'own' },
      { ...person('li', 'Li Frei'), locked: 'rank' },
    ]
    const view = render(MembersPage, { props: { data: { members, isAdmin: true, roster: 'kernel' } as never } })
    await tick()
    const rows = Array.from(view.container.querySelectorAll<HTMLElement>('.member-row'))
    expect(rows).toHaveLength(3)
    for (const row of rows) {
      const box = (selector: string) => row.querySelector(selector)!.getBoundingClientRect()
      expect(box('.member-name').width).toBeGreaterThanOrEqual(40)
      expect(box('.member-main').width).toBeGreaterThanOrEqual(44)
      // the switch and its label stand beside the person, never over them
      expect(box('.toggle').left).toBeGreaterThanOrEqual(box('.member-main').right)
    }
    const reasons = Array.from(view.container.querySelectorAll('[id*="-lock-"]'))
    expect(reasons).toHaveLength(2)
    for (const reason of reasons) {
      const toggle = reason.closest('.member-row')!.querySelector('.toggle')!
      expect(reason.getBoundingClientRect().top).toBeGreaterThanOrEqual(toggle.getBoundingClientRect().bottom)
    }
    expect(Math.max(0, document.documentElement.scrollWidth - width)).toBe(0)
    document.body.style.padding = ''
  })

  const committee = () => ({
    committee: { id: 'c1', name: LONG, description: LONG },
    members: [{ id: 'm1', user_keycloak_id: 'u1', membership_type: 'elected', voting: true, displayName: 'Maximiliane Beispielhausen-Musterfrau' }],
    roles: [
      { id: 'r1', name: 'Vorsitz', is_elected: false, grace_period_days: 14, currentAssignment: null },
      { id: 'r2', name: 'Stellvertretende Vorsitzende', is_elected: false, grace_period_days: 14, currentAssignment: { id: 't2', user_keycloak_id: 'u1', end_date: '2030-01-01', status: 'active', displayName: 'Maximiliane Beispielhausen-Musterfrau' } },
    ],
    history: [], resources: [{ subsystem: 'chat', status: 'failed', last_error: null }],
    user: { id: 'a', roles: [] }, isAdmin: true, roster: 'kernel', rights: { editRoster: true, editRoles: true },
  })

  test('the committee page, the whole of it', async () => {
    const view = render(CommitteePage, { props: { data: committee() as never } })
    await tick()
    expect(undersized(view.container)).toEqual([])
    expect(sideScroll()).toBe(0)
  })

  test.each([
    ['the removal of a member', /^Entfernen:/],
    ['the deletion of the committee', /löschen/],
    ['the removal from office', /^Abberufen$/],
    ['the assignment of an office', /^Amt zuweisen$/],
  ])('the dialog of %s', async (_what, name) => {
    const view = render(CommitteePage, { props: { data: committee() as never } })
    await fireEvent.click(view.getAllByRole('button', { name })[0]!)
    await tick()
    const dialog = document.querySelector('[role="dialog"]')!
    expect(undersized(dialog)).toEqual([])
    expect(sideScroll()).toBe(0)
  })

  test('the form of a new committee', async () => {
    const view = render(NewCommitteePage, { props: { data: { kinds: [{ key: 'committee', label: 'Referat', allowedParentKinds: ['council'] }], parents: [{ id: 'p1', name: LONG, kind: 'council' }], roster: 'kernel' } as never, form: null } })
    await tick()
    expect(undersized(view.container)).toEqual([])
    expect(sideScroll()).toBe(0)
  })

  const right = { key: 'idt.members.view', labelDe: LONG, labelEn: LONG, privileged: false, notYetActive: false, module: 'kernel' }
  const office = { id: 'o1', seatId: 'o1', unitId: 'u1', title: LONG, graceDays: 14, state: 'active', roleKey: 'ofc_1', rights: ['idt.members.view'], bundleEmpty: false, holders: 1, holderNames: ['Maximiliane Beispielhausen-Musterfrau'] }

  test('the list of offices', async () => {
    const view = render(OfficesPage, { props: { data: { units: [{ id: 'u1', name: LONG }], selected: 'u1', offices: [office], rights: [right], error: null, warnings: [] } as never } })
    await tick()
    expect(undersized(view.container)).toEqual([])
    expect(sideScroll()).toBe(0)
  })

  test('the page of one role', async () => {
    const role = { key: 'cr_000000000001', labelDe: LONG, labelEn: LONG, scope: 'unit', unitId: 'u1', state: 'active', rights: ['idt.members.view'], grantable: true, privileged: false, custom: true, holders: 0 }
    const view = render(RolePage, { props: { data: { selected: 'u1', role, rights: [right], error: null } as never } })
    await tick()
    expect(undersized(view.container)).toEqual([])
    expect(sideScroll()).toBe(0)
  })
})
