// The committee page on the kernel roster (user management): a person is added with a standing that is chosen on purpose, the request names the vote and,
// where the vote is given, what it is based on, and the roster shows who votes. While the roster is still kept in the app the page looks and sends as it
// did before.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/svelte'

const nav = vi.hoisted(() => ({ invalidateAll: vi.fn(async () => {}), goto: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => nav)

import Page from './+page.svelte'

type Call = { url: string; method: string; body: any }
let calls: Call[] = []
let responder: (c: Call) => { status: number; body: unknown }

function stubFetch() {
  calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const call: Call = { url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null }
      calls.push(call)
      const r = responder(call)
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } })
    }),
  )
}

const UNIT = '00000000-0000-7000-8000-000000000001'
const member = (id: string, displayName: string, over: Record<string, unknown> = {}) => ({
  id: `m-${id}`, org_unit_id: UNIT, user_keycloak_id: id, membership_type: 'elected',
  term_start: null, term_end: null, voting: true, joined_at: '2026-01-01T00:00:00.000Z', displayName, ...over,
})

function pageData(over: Record<string, unknown> = {}) {
  return {
    committee: { id: UNIT, name: 'Vorstand', description: null },
    members: [member('u-anna', 'Anna Berger'), member('u-ben', 'Ben Hoffmann', { membership_type: 'unelected', voting: false })],
    roles: [],
    history: [],
    resources: [],
    user: { id: 'admin', roles: [] },
    isAdmin: true,
    ...over,
  }
}
const KERNEL = { roster: 'kernel', rights: { editRoster: true, editRoles: true } }

const mountApp = (over: Record<string, unknown> = {}) => render(Page, { props: { data: pageData(over) as never } })
const mountKernel = (over: Record<string, unknown> = {}) => mountApp({ ...KERNEL, ...over })
const rows = () => Array.from(document.querySelectorAll('tbody tr')).map((tr) => tr.textContent?.replace(/\s+/g, ' ').trim() ?? '')
const rowOf = (name: string) => screen.getByText(name).closest('tr')!

const FOUND = { status: 200, body: { data: [{ id: 'u-mia', firstName: 'Mia', lastName: 'Neu', email: 'mia@example.org' }] } }
const CREATED = { status: 201, body: { success: true, data: { report: { overall: 'ok' } } } }
// the panel searches the app's member search, or this committee's own lookup on the kernel roster
const isSearch = (c: Call) => c.url.startsWith('/api/users?') || c.url.startsWith(`/members/committees/${UNIT}/candidates?`)
// this committee's own lookup answers the handle and the display name only
const CANDIDATES = { status: 200, body: { data: [{ id: 'u-mia', name: 'Mia Neu' }] } }
const found = (c: Call) => (c.url.startsWith('/api/users?') ? FOUND : CANDIDATES)
const answerAdd = (add: { status: number; body: unknown }) => (responder = (c: Call) => (isSearch(c) ? found(c) : add))

async function openAndSearch() {
  await fireEvent.click(screen.getByRole('button', { name: /Mitglied hinzufügen/ }))
  await fireEvent.input(screen.getByPlaceholderText(/Name oder E-Mail/), { target: { value: 'mia' } })
  await fireEvent.click(screen.getByRole('button', { name: 'Suchen' }))
  return await screen.findByRole('button', { name: /^\+ Hinzufügen$/ })
}
const standingSelect = () => screen.getByLabelText('Stellung') as HTMLSelectElement
const chooseStanding = (value: string) => fireEvent.change(standingSelect(), { target: { value } })
const chooseBasis = (value: string) => fireEvent.change(screen.getByLabelText('Grundlage'), { target: { value } })
const posted = () => calls.find((c) => c.method === 'POST')!

beforeEach(() => {
  nav.invalidateAll.mockClear()
  sessionStorage.clear()
  stubFetch()
  responder = () => ({ status: 200, body: {} })
})
afterEach(() => vi.unstubAllGlobals())

describe('committee page, roster in the app: as before', () => {
  it('offers the three membership types and sends exactly the fields it sent', async () => {
    answerAdd(CREATED)
    mountApp()
    const add = await openAndSearch()
    expect(screen.queryByLabelText('Stellung')).toBeNull()
    expect(screen.queryByLabelText('Grundlage')).toBeNull()
    expect(calls.filter(isSearch).map((c) => c.url)).toEqual(['/api/users?search=mia&slim=true&max=10'])
    await fireEvent.click(add)
    await waitFor(() => expect(posted()).toBeDefined())
    expect(posted().body).toEqual({ userKeycloakId: 'u-mia', membershipType: 'unelected', termStart: null, termEnd: null })
  })

  it('shows no voting column and none of the new controls', () => {
    mountApp({ roles: [{ id: 'r1', org_unit_id: UNIT, name: 'Vorsitz', election_method: 'manual', is_elected: true, grace_period_days: 14, currentAssignment: null }] })
    expect(screen.queryByRole('columnheader', { name: 'Stimmrecht' })).toBeNull()
    expect(screen.queryByRole('link', { name: /Rechte/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Ämter beenden/ })).toBeNull()
  })
})

describe('committee page, roster in the kernel: the standing is chosen on purpose', () => {
  it('offers three standings, none chosen, and nothing can be added before one is', async () => {
    answerAdd(CREATED)
    mountKernel()
    const add = await openAndSearch()
    const values = Array.from(standingSelect().options).map((o) => o.value)
    expect(values).toEqual(['', 'elected', 'voting', 'non_voting'])
    expect(standingSelect().value).toBe('')
    expect((add as HTMLButtonElement).disabled).toBe(true)
  })

  it('elected member: not submittable without a basis; with one it sends the vote and the basis', async () => {
    answerAdd(CREATED)
    mountKernel()
    const add = (await openAndSearch()) as HTMLButtonElement
    await chooseStanding('elected')
    expect(add.disabled).toBe(true)
    await chooseBasis('election')
    await fireEvent.input(screen.getByLabelText('Notiz (freiwillig)'), { target: { value: ' Wahl im Mai ' } })
    expect(add.disabled).toBe(false)
    await fireEvent.click(add)
    await waitFor(() => expect(posted()).toBeDefined())
    expect(posted().body).toEqual({ userKeycloakId: 'u-mia', membershipType: 'elected', voting: true, termStart: null, termEnd: null, basis: { kind: 'election', note: 'Wahl im Mai' } })
  })

  it('voting member: sends the vote; a basis only when one is chosen', async () => {
    answerAdd(CREATED)
    mountKernel()
    const add = await openAndSearch()
    await chooseStanding('voting')
    await fireEvent.click(add)
    await waitFor(() => expect(posted()).toBeDefined())
    expect(posted().body).toEqual({ userKeycloakId: 'u-mia', membershipType: 'unelected', voting: true, termStart: null, termEnd: null })
  })

  it('non-voting participant: sends voting false and no basis, and the new row shows that the person does not vote', async () => {
    answerAdd(CREATED)
    mountKernel()
    const add = await openAndSearch()
    await chooseStanding('non_voting')
    expect(screen.queryByLabelText('Grundlage')).toBeNull()
    await fireEvent.click(add)
    await waitFor(() => expect(rows().join('|')).toContain('Mia Neu'))
    expect(posted().body).toEqual({ userKeycloakId: 'u-mia', membershipType: 'unelected', voting: false, termStart: null, termEnd: null })
    expect(within(rowOf('Mia Neu')).getByText('Ohne Stimmrecht')).toBeTruthy()
  })

  it('an e-mail address in the note or a reference that is no id keeps the button closed', async () => {
    answerAdd(CREATED)
    mountKernel()
    const add = (await openAndSearch()) as HTMLButtonElement
    await chooseStanding('elected')
    await chooseBasis('paper')
    await fireEvent.input(screen.getByLabelText('Notiz (freiwillig)'), { target: { value: 'siehe mia@example.org' } })
    expect(add.disabled).toBe(true)
    expect(document.body.textContent).toContain('keine E-Mail-Adresse')
    await fireEvent.input(screen.getByLabelText('Notiz (freiwillig)'), { target: { value: '' } })
    await fireEvent.input(screen.getByLabelText('Verweis (freiwillig)'), { target: { value: 'abc' } })
    expect(add.disabled).toBe(true)
  })

  it('the roster has a voting column that says it in words', () => {
    mountKernel()
    expect(screen.getByRole('columnheader', { name: 'Stimmrecht' })).toBeTruthy()
    expect(within(rowOf('Anna Berger')).getByText('Stimmberechtigt')).toBeTruthy()
    expect(within(rowOf('Ben Hoffmann')).getByText('Ohne Stimmrecht')).toBeTruthy()
  })

  it.each([
    ['voting_required', 422, /stimmberechtigt ist/],
    ['basis_required', 422, /Grundlage/],
    ['term_end_past', 422, /Vergangenheit/],
    ['self_grant', 403, /Dir selbst/],
    ['same_day_restart', 409, /ab morgen/],
  ])('a refusal %s is said in words, never as the code', async (code, status, text) => {
    answerAdd({ status, body: { success: false, code, error: code } })
    mountKernel()
    const add = await openAndSearch()
    await chooseStanding('voting')
    await fireEvent.click(add)
    await waitFor(() => expect(document.body.textContent).toMatch(text))
    expect(document.body.textContent).not.toContain(code)
    expect(rows().join('|')).not.toContain('Mia Neu')
  })

  it('an unknown outcome says to look before repeating and sends nothing again by itself', async () => {
    answerAdd({ status: 502, body: { success: false, code: 'outcome_unknown', error: 'outcome_unknown', outcomeUnknown: true } })
    mountKernel()
    const add = await openAndSearch()
    await chooseStanding('voting')
    await fireEvent.click(add)
    await waitFor(() => expect(document.body.textContent).toMatch(/nicht sicher/))
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
  })

  it('a kept end date is said as a warning after the add', async () => {
    answerAdd({ status: 201, body: { success: true, data: { report: { overall: 'ok' } }, warnings: [{ code: 'term_end_kept', detail: 'membership' }] } })
    mountKernel()
    const add = await openAndSearch()
    await chooseStanding('non_voting')
    await fireEvent.click(add)
    await waitFor(() => expect(document.body.textContent).toMatch(/Enddatum/))
  })

  it('a committee admin without the realm role gets the roster controls from the right, not from the role', () => {
    mountKernel({ isAdmin: false })
    expect(screen.getByRole('button', { name: /Mitglied hinzufügen/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /löschen/i })).toBeNull()
  })

  it('searches people through this committee, so its admin without the realm role can add them', async () => {
    // the app's member search answers a committee admin 403; a person found without an address shows no id in its place
    responder = (c) =>
      c.url.startsWith('/api/users')
        ? { status: 403, body: { success: false, error: 'Forbidden' } }
        : isSearch(c)
          ? { status: 200, body: { data: [{ id: 'u-mia', name: 'Mia Neu' }, { id: 'u-bare', name: '' }] } }
          : CREATED
    mountKernel({ isAdmin: false })
    await fireEvent.click(screen.getByRole('button', { name: /Mitglied hinzufügen/ }))
    await fireEvent.input(screen.getByPlaceholderText(/Name oder E-Mail/), { target: { value: 'mia' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Suchen' }))
    const adds = await screen.findAllByRole('button', { name: /^\+ Hinzufügen$/ })
    expect(calls.filter(isSearch).map((c) => c.url)).toEqual([`/members/committees/${UNIT}/candidates?search=mia&max=5`])
    const panel = adds[0]!.closest('ul')!.textContent ?? ''
    expect(panel).toContain('Mia Neu')
    expect(panel).toContain('Name nicht verfügbar')
    expect(panel).not.toContain('u-mia')
    expect(panel).not.toContain('u-bare')
  })

  it('without the right there are no roster controls, whatever the realm role', () => {
    mountKernel({ rights: { editRoster: false, editRoles: false } })
    expect(screen.queryByRole('button', { name: /Mitglied hinzufügen/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Entfernen/ })).toBeNull()
  })
})
