// Offices on the committee page with the roster in the kernel (user management): who can be chosen, what a refusal says, and the trip to the second factor
// and back, which keeps what was typed and never sends anything by itself.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/svelte'

const nav = vi.hoisted(() => ({ invalidateAll: vi.fn(async () => {}), goto: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => nav)

import Page from './+page.svelte'

type Call = { url: string; method: string; body: any }
let calls: Call[] = []
let responder: (c: Call) => { status: number; body: unknown }
const navigate = vi.fn()

const UNIT = '00000000-0000-7000-8000-000000000001'
const member = (id: string, displayName: string, type = 'elected') => ({
  id: `m-${id}`, org_unit_id: UNIT, user_keycloak_id: id, membership_type: type,
  term_start: null, term_end: null, voting: true, joined_at: '2026-01-01T00:00:00.000Z', displayName,
})
const role = (id: string, name: string, elected: boolean, holder: { id: string; displayName: string } | null = null) => ({
  id, org_unit_id: UNIT, name, election_method: 'manual', is_elected: elected, grace_period_days: 14,
  currentAssignment: holder
    ? { id: `a-${id}`, role_id: id, user_keycloak_id: holder.id, start_date: '2026-01-01', end_date: '2030-01-01', status: 'active', displayName: holder.displayName }
    : null,
})
const DATA = {
  committee: { id: UNIT, name: 'Vorstand', description: null },
  members: [member('u-anna', 'Anna Berger'), member('u-ben', 'Ben Hoffmann', 'unelected')],
  roles: [role('r-vors', 'Vorsitz', true), role('r-proto', 'Protokoll', false), role('r-fin', 'Finanzen', true, { id: 'u-anna', displayName: 'Anna Berger' })],
  history: [],
  resources: [],
  user: { id: 'admin', roles: [] },
  isAdmin: true,
}
const KERNEL = { roster: 'kernel', rights: { editRoster: true, editRoles: true } }
const mount = (over: Record<string, unknown> = KERNEL) => render(Page, { props: { data: { ...DATA, ...over }, navigate } as never })
const rowOf = (text: string) => screen.getByText(text).closest('tr')!
const openAssign = async (office: string) => {
  await fireEvent.click(within(rowOf(office)).getByRole('button', { name: /Amt zuweisen/ }))
  return screen.getByRole('dialog')
}
const holders = (dialog: HTMLElement) => Array.from((within(dialog).getByLabelText('Mitglied') as HTMLSelectElement).options).map((o) => o.value)
async function assignBen(office = 'Protokoll') {
  const dialog = await openAssign(office)
  await fireEvent.change(within(dialog).getByLabelText('Mitglied'), { target: { value: 'u-ben' } })
  await fireEvent.click(within(dialog).getByRole('button', { name: 'Zuweisen' }))
  return dialog
}

beforeEach(() => {
  sessionStorage.clear()
  navigate.mockClear()
  nav.invalidateAll.mockClear()
  calls = []
  responder = () => ({ status: 200, body: {} })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const call: Call = { url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null }
      calls.push(call)
      const r = responder(call)
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('assign dialog', () => {
  it('an elected office offers elected members only, another office every current member', async () => {
    mount()
    const dialog = await openAssign('Vorsitz')
    expect(holders(dialog)).toEqual(['', 'u-anna'])
    expect(dialog.textContent).toContain('Nur gewählte Mitglieder')
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))
    expect(holders(await openAssign('Protokoll'))).toEqual(['', 'u-anna', 'u-ben'])
  })

  it('with the roster in the app the dialog offers every member, as before', async () => {
    mount({})
    expect(holders(await openAssign('Vorsitz'))).toEqual(['', 'u-anna', 'u-ben'])
  })

  it.each([
    ['holder_not_replaceable', 409, /Nachfolge eingetragen/],
    ['holder_not_elected', 422, /durch Wahl besetzt/],
    ['holder_not_member', 422, /kein Mitglied/],
    ['election_unknown', 422, /Wahl gehört nicht/],
  ])('a refusal %s is said in words', async (code, status, text) => {
    responder = () => ({ status, body: { success: false, code, error: code } })
    mount()
    const dialog = await assignBen()
    await waitFor(() => expect(dialog.textContent).toMatch(text))
    expect(dialog.textContent).not.toContain(code)
  })

  it('links each office to its rights for a person who may edit them, and not otherwise', () => {
    mount()
    expect(within(rowOf('Protokoll')).getByRole('link', { name: 'Rechte: Protokoll' }).getAttribute('href')).toBe(`/members/offices/r-proto?unit=${UNIT}`)
    document.body.innerHTML = ''
    mount({ roster: 'kernel', rights: { editRoster: true, editRoles: false } })
    expect(screen.queryByRole('link', { name: /^Rechte/ })).toBeNull()
  })
})

describe('the second factor', () => {
  const stepUp = () => ({ status: 401, body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 } })

  it('leaves for it with what was typed, comes back into the filled dialog and sends only on a new confirmation', async () => {
    responder = stepUp
    const first = mount()
    await assignBen()
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(`/auth/step-up?returnTo=${encodeURIComponent(`/members/committees/${UNIT}`)}`))
    first.unmount()
    calls = []
    mount()
    const dialog = await screen.findByRole('dialog')
    expect((within(dialog).getByLabelText('Mitglied') as HTMLSelectElement).value).toBe('u-ben')
    expect(calls).toHaveLength(0)
    responder = () => ({ status: 201, body: { success: true, data: { id: 'a-new' }, groupsReconciled: true } })
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Zuweisen' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body.userKeycloakId).toBe('u-ben'))
  })

  it('does not go a second time when it comes back without the confirmation', async () => {
    responder = stepUp
    const first = mount()
    await assignBen()
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1))
    first.unmount()
    mount()
    const dialog = await screen.findByRole('dialog')
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Zuweisen' }))
    await waitFor(() => expect(dialog.textContent).toContain('nicht angekommen'))
    expect(navigate).toHaveBeenCalledTimes(1)
  })

  it('keeps the reason of a removal from office', async () => {
    responder = stepUp
    const first = mount()
    await fireEvent.click(within(rowOf('Finanzen')).getByRole('button', { name: 'Abberufen' }))
    await fireEvent.input(within(screen.getByRole('dialog')).getByLabelText(/Grund/), { target: { value: 'Rücktritt' } })
    await fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Abberufen' }))
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1))
    first.unmount()
    mount()
    const dialog = await screen.findByRole('dialog')
    expect((within(dialog).getByLabelText(/Grund/) as HTMLTextAreaElement).value).toBe('Rücktritt')
  })
})

describe('ending offices from the committee page', () => {
  const past = (days: number): string => {
    const d = new Date()
    d.setUTCDate(d.getUTCDate() - days)
    return d.toISOString().slice(0, 10)
  }
  const inGrace = () => [
    { ...role('r-fin', 'Finanzen', true, { id: 'u-anna', displayName: 'Anna Berger' }), currentAssignment: { id: 'a-fin', role_id: 'r-fin', user_keycloak_id: 'u-anna', start_date: '2025-01-01', end_date: past(3), status: 'grace', displayName: 'Anna Berger' } },
    role('r-proto', 'Protokoll', false, { id: 'u-ben', displayName: 'Ben Hoffmann' }),
  ]

  it('a term in grace can be ended now: one reason, that one office, at once', async () => {
    responder = () => ({ status: 200, body: { success: true, data: { tenures: [] } } })
    mount({ ...KERNEL, roles: inGrace() })
    await fireEvent.click(within(rowOf('Finanzen')).getByRole('button', { name: 'Jetzt beenden: Finanzen' }))
    const dialog = screen.getByRole('dialog')
    await fireEvent.change(within(dialog).getByLabelText('Grundlage'), { target: { value: 'decision' } })
    await fireEvent.input(within(dialog).getByLabelText('Grund (Pflicht)'), { target: { value: 'Ende der Amtszeit' } })
    await fireEvent.click(within(dialog).getByRole('button', { name: '1 Amt beenden' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls).toHaveLength(1)
    expect(calls[0]!.body).toEqual({ tenureIds: ['a-fin'], now: true, basis: { kind: 'decision', note: 'Ende der Amtszeit' } })
    expect(nav.invalidateAll).toHaveBeenCalled()
  })

  it('offers every held office for ending together', async () => {
    mount({ ...KERNEL, roles: inGrace() })
    await fireEvent.click(screen.getByRole('button', { name: 'Ämter beenden' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('Anna Berger · Finanzen')
    expect(dialog.textContent).toContain('Ben Hoffmann · Protokoll')
  })

  it('with the roster in the app, or without the right, nothing of it is there', () => {
    mount({ roles: inGrace() })
    expect(screen.queryByRole('button', { name: /Ämter beenden|Jetzt beenden/ })).toBeNull()
    expect(document.querySelector('[data-term-state]')).toBeNull()
    document.body.innerHTML = ''
    mount({ roster: 'kernel', rights: { editRoster: false, editRoles: false }, roles: inGrace() })
    expect(screen.queryByRole('button', { name: /Ämter beenden|Jetzt beenden/ })).toBeNull()
    expect(document.querySelector('[data-term-state="grace"]')).toBeTruthy()
  })
})
