// The committee page on the kernel roster (user management), around a write: the next person starts with an empty standing and basis, a success forgets the
// trip to the second factor, a request that fails says so, and the search of the panel asks for at least three characters.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'

const nav = vi.hoisted(() => ({ invalidateAll: vi.fn(async () => {}), goto: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => nav)

import Page from './+page.svelte'

type Call = { url: string; method: string }
let calls: Call[] = []
let responder: (c: Call) => { status: number; body: unknown }
const navigate = vi.fn()

const UNIT = '00000000-0000-7000-8000-000000000001'
const DATA = {
  committee: { id: UNIT, name: 'Vorstand', description: null },
  members: [{ id: 'm-anna', org_unit_id: UNIT, user_keycloak_id: 'u-anna', membership_type: 'elected', term_start: null, term_end: null, voting: true, joined_at: '2026-01-01T00:00:00.000Z', displayName: 'Anna Berger' }],
  roles: [{ id: 'r-vors', org_unit_id: UNIT, name: 'Vorsitz', election_method: 'manual', is_elected: true, grace_period_days: 14, currentAssignment: null }],
  history: [],
  resources: [],
  user: { id: 'admin', roles: [] },
  isAdmin: true,
}
const KERNEL = { roster: 'kernel', rights: { editRoster: true, editRoles: true } }
const mount = (over: Record<string, unknown> = KERNEL) => render(Page, { props: { data: { ...DATA, ...over }, navigate } as never })

const PEOPLE = [{ id: 'u-mia', name: 'Mia Neu' }, { id: 'u-jo', name: 'Jo Beispiel' }]
const isSearch = (c: Call) => c.url.startsWith(`/members/committees/${UNIT}/candidates?`) || c.url.startsWith('/api/users?')
const CREATED = { status: 201, body: { success: true, data: { report: { overall: 'ok' } } } }
const STEP_UP = { status: 401, body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 } }
const answerAdd = (add: { status: number; body: unknown }) => (responder = (c) => (isSearch(c) ? { status: 200, body: { data: PEOPLE } } : add))

const term = () => screen.getByPlaceholderText(/Name oder E-Mail/) as HTMLInputElement
async function search(value = 'neu') {
  if (screen.queryByPlaceholderText(/Name oder E-Mail/) === null) await fireEvent.click(screen.getByRole('button', { name: /Mitglied hinzufügen/ }))
  await fireEvent.input(term(), { target: { value } })
  await fireEvent.click(screen.getByRole('button', { name: 'Suchen' }))
}
const addButtons = async () => (await screen.findAllByRole('button', { name: /^\+ Hinzufügen$/ })) as HTMLButtonElement[]
const standing = () => screen.getByLabelText('Stellung') as HTMLSelectElement
const posts = () => calls.filter((c) => c.method === 'POST')

beforeEach(() => {
  sessionStorage.clear()
  navigate.mockClear()
  nav.invalidateAll.mockClear()
  calls = []
  responder = () => ({ status: 200, body: {} })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const call: Call = { url: String(url), method: init?.method ?? 'GET' }
      calls.push(call)
      const r = responder(call)
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('after a person was added', () => {
  async function addElected() {
    await search()
    await fireEvent.change(standing(), { target: { value: 'elected' } })
    await fireEvent.change(screen.getByLabelText('Grundlage'), { target: { value: 'election' } })
    await fireEvent.input(screen.getByLabelText('Notiz (freiwillig)'), { target: { value: 'Wahl im Mai' } })
    await fireEvent.click((await addButtons())[0]!)
  }

  it('the standing and the basis are empty again for the next one', async () => {
    answerAdd(CREATED)
    mount()
    await addElected()
    await waitFor(() => expect(standing().value).toBe(''))
    expect((await addButtons()).every((b) => b.disabled)).toBe(true)
    await fireEvent.change(standing(), { target: { value: 'elected' } })
    expect((screen.getByLabelText('Grundlage') as HTMLSelectElement).value).toBe('')
    expect((screen.getByLabelText('Notiz (freiwillig)') as HTMLTextAreaElement).value).toBe('')
  })

  it('closing the panel empties them as well', async () => {
    answerAdd(CREATED)
    mount()
    await search()
    await fireEvent.change(standing(), { target: { value: 'voting' } })
    await fireEvent.change(screen.getByLabelText('Grundlage'), { target: { value: 'paper' } })
    await fireEvent.click(screen.getByRole('button', { name: /Schließen/ }))
    await fireEvent.click(screen.getByRole('button', { name: /Mitglied hinzufügen/ }))
    expect(standing().value).toBe('')
    await fireEvent.change(standing(), { target: { value: 'voting' } })
    expect((screen.getByLabelText('Grundlage') as HTMLSelectElement).value).toBe('')
  })

  it('a success after the way back forgets it: a later missing login goes to the second factor again', async () => {
    answerAdd(STEP_UP)
    const first = mount()
    await search()
    await fireEvent.change(standing(), { target: { value: 'voting' } })
    await fireEvent.click((await addButtons())[0]!)
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1))
    first.unmount()
    mount()
    answerAdd(CREATED)
    await fireEvent.click((await addButtons())[0]!)
    await waitFor(() => expect(nav.invalidateAll).toHaveBeenCalled())
    answerAdd(STEP_UP)
    await search()
    await fireEvent.change(standing(), { target: { value: 'voting' } })
    await fireEvent.click((await addButtons())[0]!)
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(2))
    expect(document.body.textContent).not.toContain('nicht angekommen')
  })
})

describe('adding a person when the request fails', () => {
  const dropTheAdd = () =>
    (responder = (c) => {
      if (isSearch(c)) return { status: 200, body: { data: c.url.startsWith('/api/users?') ? [{ id: 'u-mia', firstName: 'Mia', lastName: 'Neu' }] : PEOPLE } }
      throw new TypeError('network')
    })

  it('says so on the kernel roster, and to look in the list before repeating', async () => {
    dropTheAdd()
    mount()
    await search()
    await fireEvent.change(standing(), { target: { value: 'voting' } })
    await fireEvent.click((await addButtons())[0]!)
    await waitFor(() => expect(document.body.textContent).toContain('Verbindungsfehler. Prüfe in der Liste'))
    expect(posts()).toHaveLength(1)
  })

  it('says so with the roster in the app as well', async () => {
    dropTheAdd()
    mount({})
    await search()
    await fireEvent.click((await addButtons())[0]!)
    await waitFor(() => expect(document.body.textContent).toMatch(/Verbindungsfehler/))
  })
})

describe('the search of the panel', () => {
  it('asks for three characters and sends nothing for fewer, on the kernel roster', async () => {
    answerAdd(CREATED)
    mount()
    await search('mi')
    expect(screen.getByRole('status').textContent).toContain('mindestens drei Zeichen')
    expect(calls).toHaveLength(0)
  })

  it('counts the characters as the lookup does: a wildcard or a quote is none', async () => {
    answerAdd(CREATED)
    mount()
    await search('*ne*')
    expect(screen.getByRole('status').textContent).toContain('mindestens drei Zeichen')
    expect(calls).toHaveLength(0)
  })

  it('searches from one character on with the roster in the app, as before', async () => {
    responder = () => ({ status: 200, body: { data: [] } })
    mount({})
    await search('m')
    await waitFor(() => expect(calls.map((c) => c.url)).toEqual(['/api/users?search=m&slim=true&max=10']))
  })

  it('says there may be more when the answer fills the small page of the lookup', async () => {
    responder = () => ({ status: 200, body: { data: Array.from({ length: 5 }, (_, i) => ({ id: `u-${i}`, name: `Person ${i}` })) } })
    mount()
    await search('per')
    await waitFor(() => expect(document.body.textContent).toContain('Person 4'))
    expect(screen.getByRole('status').textContent).toMatch(/weitere|mehr/i)
  })
})
