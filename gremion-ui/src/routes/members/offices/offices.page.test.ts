// The offices pages: what they send, how an office without rights is marked, and what happens when an office was made but its
// rights were not set. There is no route to retire an office, so no page offers it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import Page from './+page.svelte'
import Detail from './[id]/+page.svelte'
import { m } from '$lib/i18n/paraglide/messages.js'

const nav = vi.hoisted(() => ({ goto: vi.fn(), invalidateAll: vi.fn(async () => {}), leave: vi.fn() }))
vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))
vi.mock('$app/navigation', () => ({ goto: nav.goto, invalidateAll: nav.invalidateAll }))
vi.mock('../roles/rights-client', async (original) => ({ ...(await original<typeof import('../roles/rights-client')>()), leaveForStepUp: nav.leave }))

const UNIT = '00000000-0000-7000-8000-000000000001'
const OFFICE = '00000000-0000-7000-8000-000000000002'
const right = (key: string, labelDe: string) => ({ key, labelDe, labelEn: labelDe, privileged: false, notYetActive: false, module: 'kernel' })
const RIGHTS = [right('idt.members.view', 'Mitglieder sehen'), right('idt.invite.send', 'Personen einladen')]
const office = (over: Record<string, unknown> = {}) => ({ id: OFFICE, seatId: OFFICE, unitId: UNIT, title: 'Kassenwart', graceDays: 14, state: 'active', roleKey: 'ofc_000000000001', rights: ['idt.members.view'], bundleEmpty: false, holders: 0, holderNames: [], ...over })
const listData = (over: Record<string, unknown> = {}) => ({ units: [{ id: UNIT, name: 'Plenum' }], selected: UNIT, offices: [office()], rights: RIGHTS, error: null, warnings: [], ...over })

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const fetchMock = vi.fn()
const calls = () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), method: (init as RequestInit).method, body: (init as RequestInit).body ? (JSON.parse((init as RequestInit).body as string) as Record<string, unknown>) : undefined }))

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  sessionStorage.clear()
  nav.invalidateAll.mockClear()
  nav.leave.mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const create = async (tick: boolean) => {
  await fireEvent.click(screen.getByRole('button', { name: m['members.admin.offices.new']() }))
  const d = screen.getByRole('dialog')
  await fireEvent.input(within(d).getByLabelText(m['members.admin.offices.name']()), { target: { value: 'Schriftführung' } })
  if (tick) await fireEvent.click(within(d).getByRole('checkbox', { name: 'Personen einladen' }))
  await fireEvent.click(within(d).getByRole('button', { name: m['members.admin.roles.create']() }))
  return d
}

describe('offices page: the list', () => {
  it('marks an office without rights with an icon and a text', () => {
    render(Page, { props: { data: listData({ offices: [office({ rights: [], bundleEmpty: true })] }) as never } })
    const row = screen.getByText('Kassenwart').closest('li')!
    const pill = row.querySelector('.pill-warn')!
    expect(pill.textContent).toContain(m['members.admin.offices.noRights']())
    expect(pill.querySelector('svg')).not.toBeNull()
    expect(row.textContent).toContain(m['members.admin.offices.noRightsNote']())
  })

  it('names the holder, or says filled or vacant', () => {
    render(Page, { props: { data: listData({ offices: [office({ holders: 1, holderNames: ['Ada Lovelace'] }), office({ id: 'b', title: 'Zweites', holders: 1 }), office({ id: 'c', title: 'Drittes' })] }) as never } })
    expect(screen.getByText('Kassenwart').closest('li')!.textContent).toContain(m['members.admin.offices.holder']({ names: 'Ada Lovelace' }))
    expect(screen.getByText('Zweites').closest('li')!.textContent).toContain(m['members.admin.offices.occupied']())
    expect(screen.getByText('Drittes').closest('li')!.textContent).toContain(m['members.admin.offices.vacant']())
  })

  it('offers no retiring', () => {
    render(Page, { props: { data: listData() as never } })
    expect(screen.queryByRole('button', { name: /stilllegen|löschen|entfernen/i })).toBeNull()
  })
})

describe('offices page: create', () => {
  it('posts the committee, the title, how it is filled and the grace period', async () => {
    fetchMock.mockResolvedValue(answer(201, { success: true, data: office() }))
    render(Page, { props: { data: listData() as never } })
    await create(false)
    await waitFor(() => expect(nav.invalidateAll).toHaveBeenCalled())
    expect(calls()).toEqual([{ url: '/api/rights/offices', method: 'POST', body: { unitId: UNIT, name: 'Schriftführung', electionMethod: 'manual', isElected: false, gracePeriodDays: 14 } }])
  })

  it('sends the chosen rights with the office', async () => {
    fetchMock.mockResolvedValue(answer(201, { success: true, data: office() }))
    render(Page, { props: { data: listData() as never } })
    await create(true)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(calls()[0]!.body!.capabilityKeys).toEqual(['idt.invite.send'])
  })

  it('an office made without its rights: says so, offers to set them, and never creates it again', async () => {
    fetchMock.mockResolvedValue(answer(201, { success: true, data: office({ rights: [], bundleEmpty: true }), warnings: [{ code: 'bundle_not_set', error: 'x', detail: 'STEP_UP_REQUIRED' }] }))
    render(Page, { props: { data: listData() as never } })
    await create(true)
    await waitFor(() => expect(document.body.textContent).toContain(m['members.admin.offices.bundleNotSet']()))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.body.textContent).toContain(m['members.admin.offices.bundleNotSetStepUp']())
    expect(screen.getByRole('link', { name: m['members.admin.offices.setRights']() }).getAttribute('href')).toBe(`/members/offices/${OFFICE}?unit=${UNIT}`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    cleanup()

    // the chosen rights wait on the office's own page, to be saved from there
    fetchMock.mockResolvedValue(answer(200, { success: true, data: office() }))
    render(Detail, { props: { data: { selected: UNIT, office: office({ rights: [], bundleEmpty: true }), rights: RIGHTS, error: null } as never } })
    await waitFor(() => expect((screen.getByRole('checkbox', { name: 'Personen einladen' }) as HTMLInputElement).checked).toBe(true))
    await fireEvent.click(screen.getByRole('button', { name: m['members.admin.roles.save']() }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(calls()[1]).toEqual({ url: `/api/rights/offices/${OFFICE}`, method: 'PATCH', body: { capabilityKeys: ['idt.invite.send'] } })
  })

  it('gives the reserved title its own text, by the code of the answer or of the kernel', async () => {
    for (const body of [{ success: false, code: 'office_title_reserved', error: 'x' }, { success: false, code: 'failed', error: m['api.rights.failed'](), problem: 'office_title_reserved' }]) {
      fetchMock.mockResolvedValue(answer(422, body))
      render(Page, { props: { data: listData() as never } })
      const d = await create(false)
      await waitFor(() => expect(within(d).getByRole('alert').textContent).toContain(m['members.admin.offices.titleReserved']()))
      expect(document.body.textContent).not.toContain('office_title_reserved')
      cleanup()
    }
  })

  it('asks for the second sign-in and brings the dialog back', async () => {
    fetchMock.mockResolvedValue(answer(401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }))
    render(Page, { props: { data: listData() as never } })
    await create(true)
    await waitFor(() => expect(nav.leave).toHaveBeenCalledWith(`/members/offices?unit=${UNIT}`))
    cleanup()
    render(Page, { props: { data: listData() as never } })
    const d = await screen.findByRole('dialog')
    expect((within(d).getByLabelText(m['members.admin.offices.name']()) as HTMLInputElement).value).toBe('Schriftführung')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('office page', () => {
  const detail = (over: Record<string, unknown> = {}) => ({ selected: UNIT, office: office(), rights: RIGHTS, error: null, ...over })

  it('saves only the title when only the title changed', async () => {
    fetchMock.mockResolvedValue(answer(200, { success: true, data: office({ title: 'Kasse' }) }))
    render(Detail, { props: { data: detail() as never } })
    await fireEvent.input(screen.getByLabelText(m['members.admin.offices.name']()), { target: { value: 'Kasse' } })
    await fireEvent.click(screen.getByRole('button', { name: m['members.admin.roles.save']() }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(calls()).toEqual([{ url: `/api/rights/offices/${OFFICE}`, method: 'PATCH', body: { title: 'Kasse' } }])
  })

  it('refuses a grace period outside 0 to 90 before anything is sent', async () => {
    render(Detail, { props: { data: detail() as never } })
    await fireEvent.input(screen.getByLabelText(m['members.admin.offices.graceDays']()), { target: { value: '91' } })
    expect((screen.getByRole('button', { name: m['members.admin.roles.save']() }) as HTMLButtonElement).disabled).toBe(true)
    expect(document.body.textContent).toContain(m['members.admin.offices.graceInvalid']())
  })

  it('offers no retiring', () => {
    render(Detail, { props: { data: detail() as never } })
    expect(screen.queryByRole('button', { name: /stilllegen|löschen|entfernen/i })).toBeNull()
  })
})

describe('offices pages: only what the person may do is offered', () => {
  const detail = (over: Record<string, unknown> = {}) => ({ selected: UNIT, office: office(), rights: RIGHTS, error: null, ...over })
  const button = (name: string) => screen.queryByRole('button', { name })
  const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement

  it('no button to create an office for a person who may not', () => {
    render(Page, { props: { data: listData({ mayCreate: false }) as never } })
    expect(button(m['members.admin.offices.new']())).toBeNull()
    expect(screen.getByText('Kassenwart')).toBeTruthy()
  })

  it('creates without offering rights to a person who may not set them', async () => {
    fetchMock.mockResolvedValue(answer(201, { success: true, data: office() }))
    render(Page, { props: { data: listData({ mayPickRights: false }) as never } })
    const d = await create(false)
    expect(within(d).queryByRole('checkbox')).toBeNull()
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(calls()[0]!.body).not.toHaveProperty('capabilityKeys')
  })

  it('title and grace period are read-only with the reason, and only the rights are sent', async () => {
    fetchMock.mockResolvedValue(answer(200, { success: true, data: office() }))
    render(Detail, { props: { data: detail({ mayEditBasics: false }) as never } })
    expect(input(m['members.admin.offices.name']()).disabled).toBe(true)
    expect(input(m['members.admin.offices.graceDays']()).disabled).toBe(true)
    expect(document.body.textContent).toContain(m['members.admin.offices.basicsLocked']())
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Personen einladen' }))
    await fireEvent.click(screen.getByRole('button', { name: m['members.admin.roles.save']() }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(Object.keys(calls()[0]!.body!)).toEqual(['capabilityKeys'])
  })

  it('the rights are read-only with the reason, and only the title is sent', async () => {
    fetchMock.mockResolvedValue(answer(200, { success: true, data: office({ title: 'Kasse' }) }))
    render(Detail, { props: { data: detail({ mayEditRights: false }) as never } })
    expect((screen.getByRole('checkbox', { name: 'Personen einladen' }) as HTMLInputElement).disabled).toBe(true)
    expect(document.body.textContent).toContain(m['members.admin.offices.rightsLocked']())
    await fireEvent.input(input(m['members.admin.offices.name']()), { target: { value: 'Kasse' } })
    await fireEvent.click(screen.getByRole('button', { name: m['members.admin.roles.save']() }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(calls()[0]!.body).toEqual({ title: 'Kasse' })
  })

  it('no save button for a person who may change neither', () => {
    render(Detail, { props: { data: detail({ mayEditBasics: false, mayEditRights: false }) as never } })
    expect(button(m['members.admin.roles.save']())).toBeNull()
  })
})
