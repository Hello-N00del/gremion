// What the ordinary members of a GROUP may do, chosen on the group's page (user management, amendment A14): all member functions (the default), helper
// functions, task cards only, or one of the group's own roles, each with a short list of what it allows. Shown only where the loader hands the setting to
// the page, which it does on the kernel roster, for a group, to a person who manages its roles.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'

const nav = vi.hoisted(() => ({ invalidateAll: vi.fn(async () => {}), goto: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => nav)

import Page from './+page.svelte'

type Call = { url: string; method: string; body: any }
let calls: Call[] = []
let answer: { status: number; body: unknown }
const gone = vi.fn()

const UNIT = '00000000-0000-7000-8000-000000000001'
const ROLE = { key: 'cr_000000000001', labelDe: 'Werkstatt', labelEn: 'Workshop', rights: [{ labelDe: 'Termine anlegen', labelEn: 'Create events' }] }

const mount = (groupSetting: unknown = { current: null, roles: [ROLE] }, over: Record<string, unknown> = {}) =>
  render(Page, {
    props: {
      data: {
        committee: { id: UNIT, name: 'Fahrradgruppe', description: null },
        members: [], roles: [], history: [], resources: [], user: { id: 'admin', roles: [] }, isAdmin: false,
        roster: 'kernel', rights: { editRoster: true, editRoles: true },
        ...(groupSetting === null ? {} : { groupSetting }),
        ...over,
      } as never,
      navigate: gone,
    },
  })

const select = () => screen.getByLabelText('Mitglieder dieser Gruppe dürfen') as HTMLSelectElement
const choose = (value: string) => fireEvent.change(select(), { target: { value } })
const save = () => screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement
const sent = () => calls.filter((c) => c.method === 'PATCH')

beforeEach(() => {
  calls = []
  answer = { status: 200, body: { success: true, data: {} } }
  nav.invalidateAll.mockClear()
  gone.mockClear()
  sessionStorage.clear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null })
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('group page: what ordinary members may do', () => {
  it('offers the default, helper functions, task cards and the group\'s own roles, the default chosen', () => {
    mount()
    expect(Array.from(select().options).map((o) => [o.value, o.textContent?.trim()])).toEqual([
      ['', 'Alle Funktionen für Mitglieder (Standard)'],
      ['helper', 'Helfer:innen-Funktionen'],
      ['initiative_member', 'Nur Aufgabenkarten'],
      ['cr_000000000001', 'Werkstatt'],
    ])
    expect(select().value).toBe('')
    expect(save().disabled).toBe(true)
  })

  it('says what the chosen option allows', async () => {
    mount()
    expect(document.body.textContent).toContain('Abstimmungen und Umfragen')
    await choose('helper')
    expect(document.body.textContent).toContain('Tagesordnungspunkte und Anträge vorschlagen')
    await choose('initiative_member')
    expect(document.body.textContent).toContain('Aufgabenkarten zugewiesen bekommen')
    await choose('cr_000000000001')
    expect(document.body.textContent).toContain('Termine anlegen')
  })

  it('a stored member bundle is the default, a stored role is chosen', () => {
    mount({ current: 'member', roles: [] })
    expect(select().value).toBe('')
    document.body.innerHTML = ''
    mount({ current: 'cr_000000000001', roles: [ROLE] })
    expect(select().value).toBe('cr_000000000001')
  })

  it('sends the choice to the group, and the default as null', async () => {
    mount({ current: 'helper', roles: [] })
    await choose('initiative_member')
    await fireEvent.click(save())
    await waitFor(() => expect(nav.invalidateAll).toHaveBeenCalled())
    expect(sent()).toEqual([{ url: `/api/rights/groups/${UNIT}/member-role`, method: 'PATCH', body: { memberRoleKey: 'initiative_member' } }])
    expect(document.body.textContent).toContain('Die Einstellung ist gespeichert.')
    await choose('')
    await fireEvent.click(save())
    await waitFor(() => expect(sent()).toHaveLength(2))
    expect(sent()[1]!.body).toEqual({ memberRoleKey: null })
  })

  it('says a refusal in words', async () => {
    answer = { status: 403, body: { success: false, code: 'self_grant', error: 'self_grant' } }
    mount()
    await choose('helper')
    await fireEvent.click(save())
    await waitFor(() => expect(document.body.textContent).toMatch(/Dir selbst/))
    expect(nav.invalidateAll).not.toHaveBeenCalled()
  })

  it('leaves for the second factor with the choice kept, and does not go again when it comes back without it', async () => {
    answer = { status: 401, body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 } }
    const first = mount()
    await choose('helper')
    await fireEvent.click(save())
    await waitFor(() => expect(gone).toHaveBeenCalledWith(`/auth/step-up?returnTo=${encodeURIComponent(`/members/committees/${UNIT}`)}`))
    first.unmount()
    mount()
    await waitFor(() => expect(select().value).toBe('helper'))
    expect(sent()).toHaveLength(1)
    await fireEvent.click(save())
    await waitFor(() => expect(document.body.textContent).toMatch(/nicht angekommen/))
    expect(gone).toHaveBeenCalledTimes(1)
  })

  it('is not there without the setting, and not while the roster is kept in the app', () => {
    mount(null)
    expect(screen.queryByLabelText('Mitglieder dieser Gruppe dürfen')).toBeNull()
    document.body.innerHTML = ''
    mount(null, { roster: undefined, rights: undefined, isAdmin: true })
    expect(screen.queryByLabelText('Mitglieder dieser Gruppe dürfen')).toBeNull()
  })
})
