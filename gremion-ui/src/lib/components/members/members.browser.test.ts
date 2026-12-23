import '../../../app.css'
// The member administration at 375 px: every control is a 44 px target, every field has 16 px text (no zoom on focus), nothing scrolls sideways and
// the controls are reached by keyboard.
import { describe, test, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import { tick } from 'svelte'
import { page as vpage, userEvent } from 'vitest/browser'

vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn() }))

import AdminLevelPanel from './AdminLevelPanel.svelte'
import BulkEndDialog from './BulkEndDialog.svelte'
import GrantPanel from './GrantPanel.svelte'
import TermBadge from './TermBadge.svelte'
import VotingToggle from './VotingToggle.svelte'
import CommitteePage from '../../../routes/members/committees/[id]/+page.svelte'
import GroupMemberSetting from '../../../routes/members/committees/[id]/GroupMemberSetting.svelte'

const LONG = 'Kommission für Studium, Lehre und die Verwaltung studentischer Angelegenheiten'

beforeEach(async () => {
  document.documentElement.lang = 'de'
  await vpage.viewport(375, 812)
})
afterEach(() => cleanup())

const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0

function expectSized(root: ParentNode, selector = 'button, select, textarea, input:not([type="checkbox"]):not([tabindex="-1"]), a[href]') {
  const controls = Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(visible)
  expect(controls.length).toBeGreaterThan(0)
  for (const el of controls) {
    const name = `${el.tagName} ${el.textContent?.trim().slice(0, 30) || el.id}`
    expect(Math.round(el.getBoundingClientRect().height), name).toBeGreaterThanOrEqual(44)
    // a button's text may be smaller; a field's text below 16 px would make a phone zoom into it
    const field = /^(SELECT|TEXTAREA|INPUT)$/.test(el.tagName)
    expect(field ? parseFloat(getComputedStyle(el).fontSize) : 16, name).toBeGreaterThanOrEqual(16)
  }
}
const expectNoSideScroll = () => expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375)

const grant = { id: 'g1', key: 'idt.audit.read', labelDe: LONG, labelEn: LONG, unitId: 'u1', unitName: LONG, grantedBy: LONG, grantedBySystem: false, validFrom: '2026-01-02T00:00:00Z', validUntil: null, canRevoke: true }

describe('member administration at 375 px', () => {
  test('the bulk end dialog', async () => {
    render(BulkEndDialog, { props: { holders: [{ tenureId: 't1', office: LONG, name: LONG }, { tenureId: 't2', office: 'Kasse', name: 'Ada' }], preselected: ['t1'], onClose: () => {}, onDone: () => {}, onStepUp: () => {} } })
    await tick()
    const dialog = document.querySelector('[role="dialog"]')!
    expectSized(dialog)
    for (const box of dialog.querySelectorAll('input[type="checkbox"]')) expect(box.closest('label')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(dialog.getBoundingClientRect().height).toBeLessThanOrEqual(812)
    expectNoSideScroll()
  })

  test('the term badge with its end-now button, the vote form, the rights and the admin roles', async () => {
    const past = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
    render(TermBadge, { props: { plannedEndOn: past, graceDays: 14, name: LONG, onEndNow: () => {} } })
    const vote = render(VotingToggle, { props: { membershipId: 'm1', voting: false, unitName: LONG, canManage: true, onChanged: () => {}, onStepUp: () => {} } })
    await fireEvent.click(vote.getByRole('button', { name: /^Stimmrecht geben/ }))
    render(GrantPanel, { props: { grants: [grant], truncated: true, onChanged: () => {}, onStepUp: () => {} } })
    render(AdminLevelPanel, { props: { handle: 'ada', admins: [grant], appoint: { council: true, units: [{ id: 'u2', name: LONG }] }, onChanged: () => {}, onStepUp: () => {} } })
    await tick()
    expect(document.querySelector('[data-term-state="grace"] button')).toBeTruthy()
    expectSized(document.body)
    expectNoSideScroll()
  })

  test('the setting of a group', async () => {
    const view = render(GroupMemberSetting, { props: { unitId: 'u1', current: null, ownRoles: [{ key: 'cr_000000000001', labelDe: LONG, labelEn: LONG, rights: [{ labelDe: LONG, labelEn: LONG }] }], onSaved: () => {}, onStepUp: () => {} } })
    await fireEvent.change(view.getByLabelText('Mitglieder dieser Gruppe dürfen'), { target: { value: 'cr_000000000001' } })
    await tick()
    expectSized(view.container)
    expect(view.getByRole('button', { name: 'Speichern' })).toBeTruthy()
    expectNoSideScroll()
  })

  test('a button is reached with the keyboard and shows its focus', async () => {
    const view = render(GrantPanel, { props: { grants: [grant], truncated: false, onChanged: () => {}, onStepUp: () => {} } })
    await userEvent.tab()
    const button = view.getByRole('button', { name: /^Entziehen/ })
    expect(document.activeElement).toBe(button)
    expect(getComputedStyle(button).boxShadow).not.toBe('none')
  })

  test('the committee page on the kernel roster: the roster fits the screen and shows who votes', async () => {
    const data = {
      committee: { id: 'c1', name: 'Vorstand', description: null },
      members: [
        { id: 'm1', user_keycloak_id: 'u1', membership_type: 'elected', voting: true, displayName: 'Maximiliane Beispielhausen-Musterfrau' },
        { id: 'm2', user_keycloak_id: 'u2', membership_type: 'unelected', voting: false, displayName: 'Alan Turing' },
      ],
      roles: [
        { id: 'r1', name: 'Stellvertretende Vorsitzende', is_elected: true, grace_period_days: 14, currentAssignment: { id: 't1', user_keycloak_id: 'u1', end_date: '2020-01-01', status: 'grace', displayName: 'Maximiliane Beispielhausen-Musterfrau' } },
      ],
      history: [], resources: [], user: { id: 'a', roles: [] }, isAdmin: true, roster: 'kernel', rights: { editRoster: true, editRoles: true },
    }
    const view = render(CommitteePage, { props: { data: data as never } })
    await tick()
    const table = view.container.querySelector('table')!
    expect(table.scrollWidth).toBeLessThanOrEqual(table.parentElement!.clientWidth)
    for (const row of table.querySelectorAll('tbody tr')) expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(375)
    for (const text of ['Stimmberechtigt', 'Ohne Stimmrecht']) {
      const cell = Array.from(table.querySelectorAll('td')).find((td) => td.textContent?.trim() === text)!
      expect(cell && visible(cell), text).toBeTruthy()
      expect(cell.getBoundingClientRect().right).toBeLessThanOrEqual(375)
    }
    expectNoSideScroll()
  })
})

describe('the committee page controls of the kernel roster at 375 px', () => {
  test('the add panel and the row controls are 44 px targets with 16 px fields', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{ id: 'u9', firstName: 'Mia', lastName: 'Neu', email: 'mia@example.org' }] }), { status: 200 })))
    const data = {
      committee: { id: 'c1', name: 'Vorstand', description: null },
      members: [{ id: 'm1', user_keycloak_id: 'u1', membership_type: 'elected', voting: true, displayName: 'Ada' }],
      roles: [{ id: 'r1', name: 'Vorsitz', is_elected: true, grace_period_days: 14, currentAssignment: null }],
      history: [], resources: [], user: { id: 'a', roles: [] }, isAdmin: false, roster: 'kernel', rights: { editRoster: true, editRoles: true },
    }
    const view = render(CommitteePage, { props: { data: data as never } })
    await fireEvent.click(view.getByRole('button', { name: /Mitglied hinzufügen/ }))
    await fireEvent.input(view.getByPlaceholderText(/Name oder E-Mail/), { target: { value: 'mia' } })
    await fireEvent.click(view.getByRole('button', { name: 'Suchen' }))
    await fireEvent.change(view.getByLabelText('Stellung'), { target: { value: 'elected' } })
    await vi.waitFor(() => view.getByRole('button', { name: /^\+ Hinzufügen$/ }))
    expect(view.container.querySelector('#add-basis-kind')).toBeTruthy()
    expectSized(view.container.querySelector('tbody')!)
    expectSized(view.container.querySelector('#add-standing')!.closest('div')!)
    expectNoSideScroll()
    vi.unstubAllGlobals()
  })
})
