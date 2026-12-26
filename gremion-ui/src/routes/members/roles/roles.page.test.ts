// The roles pages: what they send, and what they do with each answer of the rights API. The server decides who may do what;
// the page shows its answer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import Page from './+page.svelte'
import Detail from './[key]/+page.svelte'
import { get } from 'svelte/store'
import { signInAgainNotice } from '$lib/auth/sign-in-again'
import { m } from '$lib/i18n/paraglide/messages.js'

const nav = vi.hoisted(() => ({ goto: vi.fn(), invalidateAll: vi.fn(async () => {}), leave: vi.fn() }))
vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('$app/navigation', () => ({ goto: nav.goto, invalidateAll: nav.invalidateAll }))
vi.mock('./rights-client', async (original) => ({ ...(await original<typeof import('./rights-client')>()), leaveForStepUp: nav.leave }))

const UNIT = '00000000-0000-7000-8000-000000000001'
const right = (key: string, labelDe: string) => ({ key, labelDe, labelEn: labelDe, privileged: false, notYetActive: false, module: 'kernel' })
const RIGHTS = [right('idt.members.view', 'Mitglieder sehen'), right('idt.invite.send', 'Personen einladen')]
const role = (over: Record<string, unknown> = {}) => ({ key: 'cr_000000000001', labelDe: 'Kasse', labelEn: 'Cash desk', scope: 'unit', unitId: UNIT, privileged: false, rights: ['idt.members.view'], origin: 'customer_defined', state: 'active', grantable: true, rowVersion: 1, ...over })
const VENDOR = role({ key: 'chair', labelDe: 'Vorsitz', labelEn: 'Chair', unitId: null, origin: 'vendor_default', rights: ['gov.meeting.chair'] })

const listData = (over: Record<string, unknown> = {}) => ({ units: [{ id: UNIT, name: 'Plenum' }], customerWide: false, selected: UNIT, roles: [VENDOR, role()], rights: RIGHTS, error: null, warnings: [], ...over })

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const fetchMock = vi.fn()
const calls = () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), method: (init as RequestInit).method, body: (init as RequestInit).body ? (JSON.parse((init as RequestInit).body as string) as Record<string, unknown>) : undefined }))

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  sessionStorage.clear()
  nav.goto.mockClear()
  nav.invalidateAll.mockClear()
  nav.leave.mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const openCreate = async () => {
  await fireEvent.click(screen.getByRole('button', { name: m['members.admin.roles.new']() }))
  return screen.getByRole('dialog')
}
const fill = async (dialog: HTMLElement) => {
  await fireEvent.input(within(dialog).getByLabelText(m['members.admin.roles.labelDe']()), { target: { value: 'Archiv' } })
  await fireEvent.input(within(dialog).getByLabelText(m['members.admin.roles.labelEn']()), { target: { value: 'Archive' } })
  await fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Personen einladen' }))
}
const submit = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: m['members.admin.roles.create']() }))

describe('roles page: create', () => {
  it('posts the committee, both names and the rights to /api/rights/roles', async () => {
    fetchMock.mockResolvedValue(answer(201, { success: true, data: role() }))
    render(Page, { props: { data: listData() as never } })
    const d = await openCreate()
    await fill(d)
    await submit(d)
    await waitFor(() => expect(nav.invalidateAll).toHaveBeenCalled())
    expect(calls()).toEqual([{ url: '/api/rights/roles', method: 'POST', body: { unitId: UNIT, labelDe: 'Archiv', labelEn: 'Archive', capabilityKeys: ['idt.invite.send'] } }])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('sends no committee for a role of the whole organisation', async () => {
    fetchMock.mockResolvedValue(answer(201, { success: true, data: role({ unitId: null }) }))
    render(Page, { props: { data: listData({ customerWide: true, selected: 'customer', roles: [VENDOR] }) as never } })
    const d = await openCreate()
    await fill(d)
    await submit(d)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(calls()[0]!.body).not.toHaveProperty('unitId')
  })

  it('shows the text of a refusal, never its code, and keeps what was typed', async () => {
    fetchMock.mockResolvedValue(answer(422, { success: false, code: 'statute_bound_refused', error: m['api.rights.statute_bound_refused'](), problem: 'statute_bound_refused' }))
    render(Page, { props: { data: listData() as never } })
    const d = await openCreate()
    await fill(d)
    await submit(d)
    await waitFor(() => expect(within(d).getByRole('alert').textContent).toContain(m['api.rights.statute_bound_refused']()))
    expect(document.body.textContent).not.toContain('statute_bound_refused')
    expect((within(d).getByLabelText(m['members.admin.roles.labelDe']()) as HTMLInputElement).value).toBe('Archiv')
  })

  it('shows the general text for an answer that carries no code', async () => {
    fetchMock.mockResolvedValue(answer(401, { error: 'Unauthenticated', reason: 'stale_session' }))
    render(Page, { props: { data: listData() as never } })
    const d = await openCreate()
    await fill(d)
    await submit(d)
    await waitFor(() => expect(within(d).getByRole('alert').textContent).toContain(m['members.admin.roles.failed']()))
    expect(document.body.textContent).not.toContain('Unauthenticated')
  })

  it.each([
    ['the kernel may have done it', () => Promise.resolve(answer(502, { success: false, code: 'outcome_unknown', error: 'x', outcomeUnknown: true }))],
    ['no answer came back', () => Promise.reject(new TypeError('network'))],
    ['a gateway answered without a body', () => Promise.resolve(new Response('bad gateway', { status: 504 }))],
    ['the server failed with an answer that is not the API\'s', () => Promise.resolve(answer(500, { message: 'Internal Error' }))],
  ])('says it may have been saved, reloads and never sends the create again when %s', async (_n, respond) => {
    fetchMock.mockImplementation(respond)
    render(Page, { props: { data: listData() as never } })
    const d = await openCreate()
    await fill(d)
    await submit(d)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(m['members.admin.roles.outcomeUnknown']()))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(nav.invalidateAll).toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('shows a warning of a write that stands', async () => {
    fetchMock.mockResolvedValue(answer(201, { success: true, data: role(), warnings: [{ code: 'audit_failed', error: m['api.rights.audit_failed']() }] }))
    render(Page, { props: { data: listData() as never } })
    const d = await openCreate()
    await fill(d)
    await submit(d)
    await waitFor(() => expect(document.body.textContent).toContain(m['api.rights.audit_failed']()))
  })
})

describe('roles page: the second sign-in', () => {
  const stepUp = () => Promise.resolve(answer(401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }))

  it('leaves for the second sign-in with the way back, and keeps what was typed', async () => {
    fetchMock.mockImplementation(stepUp)
    render(Page, { props: { data: listData() as never } })
    let d = await openCreate()
    await fill(d)
    await submit(d)
    await waitFor(() => expect(nav.leave).toHaveBeenCalledWith(`/members/roles?unit=${UNIT}`))
    cleanup()

    // back from the sign-in: the dialog is open again with what was typed, and nothing is sent by itself
    render(Page, { props: { data: listData() as never } })
    d = await screen.findByRole('dialog')
    expect((within(d).getByLabelText(m['members.admin.roles.labelDe']()) as HTMLInputElement).value).toBe('Archiv')
    expect((within(d).getByRole('checkbox', { name: 'Personen einladen' }) as HTMLInputElement).checked).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // still not confirmed: say so and do not leave again on its own
    nav.leave.mockClear()
    await submit(d)
    await waitFor(() => expect(within(d).getByRole('alert').textContent).toContain(m['members.admin.roles.stepUpMissing']()))
    expect(nav.leave).not.toHaveBeenCalled()

    // the person may ask for it themselves
    await fireEvent.click(within(d).getByRole('button', { name: m['members.admin.roles.stepUpAgain']() }))
    expect(nav.leave).toHaveBeenCalledTimes(1)
  })
})

describe('roles page: the list', () => {
  it('offers to view a built-in role, and neither to edit nor to retire it', () => {
    render(Page, { props: { data: listData() as never } })
    const row = screen.getByText('Vorsitz').closest('li')!
    expect(within(row).getByRole('link').textContent).toContain(m['members.admin.roles.view']())
    expect(within(row).queryByRole('button')).toBeNull()
    expect(row.textContent).toContain(m['members.admin.roles.builtIn']())
    const own = screen.getByText('Kasse').closest('li')!
    expect(within(own).getByRole('link').getAttribute('href')).toBe(`/members/roles/cr_000000000001?unit=${UNIT}`)
  })

  it('a retired role is marked and not offered for retiring', () => {
    render(Page, { props: { data: listData({ roles: [role({ state: 'retired' })] }) as never } })
    const row = screen.getByText('Kasse').closest('li')!
    expect(row.textContent).toContain(m['members.admin.roles.retired']())
    expect(within(row).queryByRole('button')).toBeNull()
  })

  it('asks before retiring and shows why a role in use stays', async () => {
    fetchMock.mockResolvedValue(answer(422, { success: false, code: 'role_in_use', error: m['api.rights.role_in_use']() }))
    render(Page, { props: { data: listData() as never } })
    await fireEvent.click(screen.getByRole('button', { name: m['members.admin.roles.retireNamed']({ name: 'Kasse' }) }))
    expect(fetchMock).not.toHaveBeenCalled()
    const d = screen.getByRole('dialog')
    await fireEvent.click(within(d).getByRole('button', { name: m['members.admin.roles.retireConfirm']() }))
    await waitFor(() => expect(within(d).getByRole('alert').textContent).toContain(m['api.rights.role_in_use']()))
    expect(calls()).toEqual([{ url: '/api/rights/roles/cr_000000000001/retire', method: 'POST', body: undefined }])
  })

  it('shows the answer of a list that could not be read and offers no new role', () => {
    render(Page, { props: { data: listData({ roles: [], rights: [], error: { message: m['api.rights.unit_scope']() } }) as never } })
    expect(screen.getByRole('alert').textContent).toContain(m['api.rights.unit_scope']())
    expect(screen.queryByRole('button', { name: m['members.admin.roles.new']() })).toBeNull()
  })

  it('a person with no committee to manage is told so', () => {
    render(Page, { props: { data: listData({ units: [], selected: null, roles: [], rights: [] }) as never } })
    expect(document.body.textContent).toContain(m['members.admin.roles.noUnits']())
    expect(screen.queryByRole('button', { name: m['members.admin.roles.new']() })).toBeNull()
  })
})

describe('role page', () => {
  const detail = (over: Record<string, unknown> = {}) => ({ selected: UNIT, role: role(), rights: RIGHTS, error: null, ...over })

  it('saves only what changed', async () => {
    fetchMock.mockResolvedValue(answer(200, { success: true, data: role({ labelDe: 'Kassenprüfung' }) }))
    render(Detail, { props: { data: detail() as never } })
    const save = screen.getByRole('button', { name: m['members.admin.roles.save']() }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await fireEvent.input(screen.getByLabelText(m['members.admin.roles.labelDe']()), { target: { value: 'Kassenprüfung' } })
    await fireEvent.click(save)
    await waitFor(() => expect(nav.invalidateAll).toHaveBeenCalled())
    expect(calls()).toEqual([{ url: '/api/rights/roles/cr_000000000001', method: 'PATCH', body: { labelDe: 'Kassenprüfung' } }])
  })

  it('sends the whole bundle when a right changes', async () => {
    fetchMock.mockResolvedValue(answer(200, { success: true, data: role() }))
    render(Detail, { props: { data: detail() as never } })
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Personen einladen' }))
    await fireEvent.click(screen.getByRole('button', { name: m['members.admin.roles.save']() }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(calls()[0]!.body).toEqual({ capabilityKeys: ['idt.members.view', 'idt.invite.send'] })
  })

  it('a built-in role has no save and no retire button', () => {
    render(Detail, { props: { data: detail({ role: VENDOR, rights: RIGHTS }) as never } })
    expect(screen.queryByRole('button', { name: m['members.admin.roles.save']() })).toBeNull()
    expect(screen.queryByRole('button', { name: m['members.admin.roles.retire']() })).toBeNull()
    expect(screen.queryAllByRole('checkbox')).toEqual([])
    expect(document.body.textContent).toContain(m['members.admin.roles.builtInNote']())
  })
})

describe('retiring a privileged role asks for the second sign-in', () => {
  const stepUp = () => Promise.resolve(answer(401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }))
  const confirm = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: m['members.admin.roles.retireConfirm']() }))

  it.each([
    ['the list', () => render(Page, { props: { data: listData() as never } }), m['members.admin.roles.retireNamed']({ name: 'Kasse' }), `/members/roles?unit=${UNIT}`],
    ['the role page', () => render(Detail, { props: { data: { selected: UNIT, role: role(), rights: RIGHTS, error: null } as never } }), m['members.admin.roles.retire'](), `/members/roles/cr_000000000001?unit=${UNIT}`],
  ])('from %s: back again the question is open, and a second demand is shown inside it', async (_n, mountPage, opener, returnTo) => {
    fetchMock.mockImplementation(stepUp)
    mountPage()
    await fireEvent.click(screen.getByRole('button', { name: opener }))
    await confirm()
    await waitFor(() => expect(nav.leave).toHaveBeenCalledWith(returnTo))
    cleanup()

    nav.leave.mockClear()
    mountPage()
    await screen.findByRole('dialog')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await confirm()
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toContain(m['members.admin.roles.stepUpMissing']()))
    expect(nav.leave).not.toHaveBeenCalled()
    await fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: m['members.admin.roles.stepUpAgain']() }))
    expect(nav.leave).toHaveBeenCalledWith(returnTo)
  })
})

describe('retiring a role asks to sign in again', () => {
  it('keeps the dialog for the way back and leaves for /auth/confirm', async () => {
    const real = window.location
    const assign = vi.fn()
    Object.defineProperty(window, 'location', { configurable: true, value: { assign, pathname: '/members/roles', search: `?unit=${UNIT}` } })
    try {
      fetchMock.mockResolvedValue(answer(403, { code: 'SIGN_IN_AGAIN' }))
      render(Page, { props: { data: listData() as never } })
      await fireEvent.click(screen.getByRole('button', { name: m['members.admin.roles.retireNamed']({ name: 'Kasse' }) }))
      await fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: m['members.admin.roles.retireConfirm']() }))
      await waitFor(() => expect(assign).toHaveBeenCalledWith(`/auth/confirm?returnTo=${encodeURIComponent(`/members/roles?unit=${UNIT}`)}`))
      cleanup()
      render(Page, { props: { data: listData() as never } })
      expect(await screen.findByRole('dialog')).toBeTruthy()
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: real })
    }
  })
})

describe('retiring a role that goes through', () => {
  it.each([
    ['the list', () => render(Page, { props: { data: listData() as never } }), () => m['members.admin.roles.retireNamed']({ name: 'Kasse' })],
    ['the role page', () => render(Detail, { props: { data: { selected: UNIT, role: role(), rights: RIGHTS, error: null } as never } }), () => m['members.admin.roles.retire']()],
  ])('from %s forgets the way back from signing in again', async (_n, mountPage, opener) => {
    sessionStorage.setItem('gremion.sign-in-again', 'x')
    fetchMock.mockImplementation(async () => answer(200, { success: true, data: role({ state: 'retired' }) }))
    mountPage()
    await fireEvent.click(screen.getByRole('button', { name: opener() }))
    await fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: m['members.admin.roles.retireConfirm']() }))
    await waitFor(() => expect(sessionStorage.getItem('gremion.sign-in-again')).toBeNull())
  })
})

describe('retiring a role: asked to sign in again right after the way back', () => {
  it.each([
    ['the list', () => render(Page, { props: { data: listData() as never } }), () => m['members.admin.roles.retireNamed']({ name: 'Kasse' }), '/members/roles'],
    ['the role page', () => render(Detail, { props: { data: { selected: UNIT, role: role(), rights: RIGHTS, error: null } as never } }), () => m['members.admin.roles.retire'](), '/members/roles/cr_000000000001'],
  ])('from %s: the page stays, says so and keeps nothing for a later visit', async (_n, mountPage, opener, pathname) => {
    const real = window.location
    const assign = vi.fn()
    Object.defineProperty(window, 'location', { configurable: true, value: { assign, pathname, search: `?unit=${UNIT}` } })
    const confirm = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: m['members.admin.roles.retireConfirm']() }))
    try {
      signInAgainNotice.set(false)
      fetchMock.mockImplementation(async () => answer(403, { code: 'SIGN_IN_AGAIN' }))
      mountPage()
      await fireEvent.click(screen.getByRole('button', { name: opener() }))
      await confirm()
      await waitFor(() => expect(assign).toHaveBeenCalledTimes(1))
      cleanup()
      mountPage()
      await screen.findByRole('dialog')
      await confirm()
      await waitFor(() => expect(get(signInAgainNotice)).toBe(true))
      expect(assign).toHaveBeenCalledTimes(1)
      cleanup()
      mountPage()
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      signInAgainNotice.set(false)
      Object.defineProperty(window, 'location', { configurable: true, value: real })
    }
  })
})
