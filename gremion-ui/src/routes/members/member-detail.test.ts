// The member slide-over on the kernel roster: an administrator gets the person's memberships, terms and rights beside what every reader sees. Without the
// administration data the page is the one it was.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/svelte'

const h = vi.hoisted(() => ({ search: '', goto: vi.fn(async () => {}), invalidateAll: vi.fn(async () => {}) }))
vi.mock('$app/state', () => ({
  page: {
    get url() {
      return new URL(`http://x/members${h.search}`)
    },
    data: {},
  },
}))
vi.mock('$app/navigation', () => ({ goto: h.goto, invalidateAll: h.invalidateAll }))

import Page from './+page.svelte'

const day = (offset: number): string => {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}
const person = (id: string, name: string) => ({ id, name, email: `${id}@example.org`, enabled: true, roles: ['Mitglied'], scopes: [], memberships: [], placed: true })
const tenure = (over: Record<string, unknown>) => ({
  id: 't1', unitId: 'u1', unitName: 'Vorstand', office: 'Vorsitz', startsOn: '2025-01-01', plannedEndOn: null, endedOn: null, graceDays: 14, live: true, closed: false, canEnd: true, ...over,
})
const DETAIL = {
  handle: 'mira',
  memberships: [{ id: 'm1', unitId: 'u1', unitName: 'Vorstand', voting: true, canManage: true }],
  tenures: [
    tenure({ id: 't1', office: 'Vorsitz', plannedEndOn: day(-3) }),
    tenure({ id: 't2', office: 'Kasse', startsOn: day(5), live: false }),
    tenure({ id: 't3', office: 'Protokoll', endedOn: day(-40), live: false, closed: true, canEnd: false }),
  ],
  grants: [],
  admins: [],
  appoint: { council: false, units: [] },
  truncated: false,
}
const data = (over: Record<string, unknown> = {}) => ({ members: [person('mira', 'Mira Kowalski'), person('jo', 'Jo Beispiel')], isAdmin: false, ...over })
const ADMIN = { roster: 'kernel', memberAdmin: true, memberDetail: DETAIL }
const mount = (over: Record<string, unknown>, navigate = vi.fn()) => render(Page, { props: { data: data(over), navigate } as never })
const panel = () => screen.getByRole('complementary', { name: 'Mitglied-Detail' })
const open = (name: string) => fireEvent.click(screen.getByRole('button', { name: new RegExp(name) }))

let calls: { url: string; method: string; body: any }[] = []
let answer: { status: number; body: unknown }

beforeEach(() => {
  h.search = ''
  h.goto.mockClear()
  h.invalidateAll.mockClear()
  sessionStorage.clear()
  calls = []
  answer = { status: 200, body: { success: true, data: {} } }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null })
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } })
    }),
  )
  vi.stubGlobal('alert', vi.fn())
})
afterEach(() => vi.unstubAllGlobals())

describe('member slide-over', () => {
  it('without administration data it is the panel it was: nothing new, and the address is left alone', async () => {
    mount({})
    await open('Mira Kowalski')
    expect(panel().textContent).not.toMatch(/Einzelne Rechte|Verwaltungsrollen|Stimmrecht|Ämter und Amtszeiten/)
    expect(h.goto).not.toHaveBeenCalled()
  })

  it('with the roster in the kernel but no administration the address is left alone too', async () => {
    mount({ roster: 'kernel' })
    await open('Mira Kowalski')
    expect(h.goto).not.toHaveBeenCalled()
  })

  it('an administrator choosing a person asks for their data through the address', async () => {
    mount({ roster: 'kernel', memberAdmin: true, memberDetail: null })
    await open('Jo Beispiel')
    expect(h.goto).toHaveBeenCalledWith('/members?member=jo', expect.objectContaining({ replaceState: true, noScroll: true, keepFocus: true }))
  })

  it('says so when nothing about the terms and rights of the chosen person can be shown', async () => {
    const none = 'Ämter und Rechte dieser Person werden hier nicht angezeigt.'
    h.search = '?member=mira'
    mount({ roster: 'kernel', memberAdmin: true, memberDetail: null })
    expect(panel().textContent).toContain(none)
    // the page's data still belong to the person chosen before
    await open('Jo Beispiel')
    expect(panel().textContent).not.toContain(none)
  })

  it('does not list a parked record as an office the person held', async () => {
    h.search = '?member=mira'
    const parked = tenure({ id: 't9', office: 'Abgestellt', startsOn: '1900-01-01', endedOn: '1900-01-01', live: false, closed: true, canEnd: false })
    mount({ ...ADMIN, memberDetail: { ...DETAIL, tenures: [...DETAIL.tenures, parked] } })
    await open('Mira Kowalski')
    expect(panel().textContent).toContain('Protokoll')
    expect(panel().textContent).not.toContain('Abgestellt')
    expect(panel().textContent).not.toContain('1900')
  })

  it('shows terms with their state, the vote per committee, individual rights and admin roles', async () => {
    h.search = '?member=mira'
    mount(ADMIN)
    const text = panel().textContent!
    expect(text).toContain('Ämter und Amtszeiten')
    expect(within(panel()).getByText('Nachlaufzeit')).toBeTruthy()
    expect(within(panel()).getByText('Noch nicht begonnen')).toBeTruthy()
    expect(within(panel()).getByText('Beendet')).toBeTruthy()
    expect(text).toContain('Stimmberechtigt')
    expect(within(panel()).getByRole('region', { name: 'Einzelne Rechte' })).toBeTruthy()
    expect(within(panel()).getByRole('region', { name: 'Verwaltungsrollen' })).toBeTruthy()
  })

  it('shows the change of the own vote disabled, with the reason', async () => {
    h.search = '?member=mira'
    mount({ ...ADMIN, memberDetail: { ...DETAIL, memberships: [{ id: 'm1', unitId: 'u1', unitName: 'Vorstand', voting: true, canManage: false, ownVote: true }] } })
    const button = within(panel()).getByRole('button', { name: 'Stimmrecht entziehen: Vorstand' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(document.getElementById(button.getAttribute('aria-describedby')!)!.textContent).toContain('Das eigene Stimmrecht')
  })

  it('a term not yet begun can be withdrawn and one in grace ended now, an ended one neither', async () => {
    h.search = '?member=mira'
    mount(ADMIN)
    expect(within(panel()).getByRole('button', { name: 'Jetzt beenden: Vorsitz' })).toBeTruthy()
    await fireEvent.click(within(panel()).getByRole('button', { name: 'Zurückziehen: Kasse' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('Mira Kowalski · Kasse')
    await fireEvent.change(within(dialog).getByLabelText('Grundlage'), { target: { value: 'decision' } })
    await fireEvent.input(within(dialog).getByLabelText('Grund (Pflicht)'), { target: { value: 'Nachfolge zurückgezogen' } })
    await fireEvent.click(within(dialog).getByRole('button', { name: '1 Amt beenden' }))
    await waitFor(() => expect(h.invalidateAll).toHaveBeenCalled())
    expect(calls[0]!.body).toEqual({ tenureIds: ['t2'], now: true, basis: { kind: 'decision', note: 'Nachfolge zurückgezogen' } })
    expect(within(panel()).queryByRole('button', { name: /Protokoll/ })).toBeNull()
  })

  it('goes to the second factor with what was typed and returns to the same person', async () => {
    h.search = '?member=mira'
    answer = { status: 401, body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 } }
    const navigate = vi.fn()
    const first = mount(ADMIN, navigate)
    await fireEvent.click(within(panel()).getByRole('button', { name: 'Stimmrecht entziehen: Vorstand' }))
    await fireEvent.click(within(panel()).getByRole('button', { name: 'Speichern' }))
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(`/auth/step-up?returnTo=${encodeURIComponent('/members?member=mira')}`))
    first.unmount()
    calls = []
    mount(ADMIN, navigate)
    expect(await screen.findByRole('button', { name: 'Speichern' })).toBeTruthy()
    expect(calls).toHaveLength(0)
  })

  it('a detail that could not be read says so', async () => {
    h.search = '?member=mira'
    mount({ roster: 'kernel', memberAdmin: true, memberDetail: null, detailFailed: true })
    expect(panel().textContent).toContain('konnten nicht geladen werden')
    expect(panel().textContent).not.toContain('nicht angezeigt')
  })
})

describe('account switch', () => {
  const toggle = async (over: Record<string, unknown>) => {
    mount({ isAdmin: true, ...over })
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Konto aktiv: Mira Kowalski' }))
  }
  it('says why the kernel roster refused', async () => {
    answer = { status: 409, body: { success: false, error: 'last_council_admin', code: 'last_council_admin' } }
    await toggle({ roster: 'kernel' })
    await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringContaining('Außer dieser Person')))
  })

  it('keeps the sentence it had while the roster is in the app', async () => {
    answer = { status: 403, body: { success: false, error: 'x' } }
    await toggle({})
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Status der Person konnte nicht geändert werden.'))
  })
})

describe('the account switch', () => {
  const box = (name: string) => screen.queryByRole('checkbox', { name: new RegExp(name) }) as HTMLInputElement | null

  it('is disabled with the reason for the own account and for an account above the reader', () => {
    mount({ isAdmin: true, members: [{ ...person('mira', 'Mira Kowalski'), locked: 'own' }, { ...person('jo', 'Jo Beispiel'), locked: 'rank' }, person('li', 'Li Frei')] })
    expect([box('Mira')!.disabled, box('Jo')!.disabled, box('Li')!.disabled]).toEqual([true, true, false])
    const reason = (name: string) => document.getElementById(box(name)!.getAttribute('aria-describedby') ?? '')?.textContent
    expect(reason('Mira')).toContain('Das eigene Konto kann nicht geändert werden')
    expect(reason('Jo')).toContain('Keine Berechtigung für dieses Konto')
    expect(box('Li')!.getAttribute('aria-describedby')).toBeNull()
  })

  it('is not offered where the server says the right is missing', () => {
    mount({ isAdmin: true, mayToggle: false })
    expect(box('Mira')).toBeNull()
  })
})

describe('the initials beside a name', () => {
  // a namesake's mark is part of the name (lib/server/members/person-mark.ts) and is no word of it
  it('are those of the name, never of the mark behind it', () => {
    mount({ members: [person('a', 'Mira (#K7QD)'), person('b', 'Jo Beispiel (#M2PX)')] })
    const initials = [...document.querySelectorAll('.member-list .mav')].map((n) => n.textContent)
    expect(initials).toEqual(['M', 'JB'])
  })
})

describe('a person whose address the reader is not told', () => {
  it('has a name and nothing in the address’s place, in the list and in the panel', async () => {
    const { container } = render(Page, { props: { data: { members: [{ ...person('mira', 'Mira Kowalski'), email: null }], isAdmin: false } } as never })
    expect(container.querySelector('.member-email')).toBeNull()
    await open('Mira Kowalski')
    expect(panel()).toBeTruthy()
    expect(container.querySelector('.member-email')).toBeNull()
  })
})
