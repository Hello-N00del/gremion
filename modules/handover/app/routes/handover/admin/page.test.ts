import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'

const h = vi.hoisted(() => ({ invalidateAll: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => ({ invalidateAll: h.invalidateAll }))

import Page from './+page.svelte'
import source from './+page.svelte?raw'
import pickerSource from '$lib/components/handover/BindingPicker.svelte?raw'
import selectionSource from '$lib/components/handover/ModuleSelection.svelte?raw'
import panelSource from '$lib/components/handover/TrackAdminPanel.svelte?raw'
import { phoneRuleViolations } from '$lib/components/handover/phone-rules'

const text = de as Record<string, string>
const U1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const R1 = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'

const data = (over: Record<string, unknown> = {}) => ({
  tracks: [],
  units: [{ id: U1, name: 'StuRa' }],
  roles: [{ id: R1, name: 'Finanzreferentin', orgUnitId: U1 }],
  modules: ['board', 'minutes', 'calendar', 'files'],
  ...over,
})

const fetchMock = vi.fn()
beforeEach(() => {
  fetchMock.mockReset()
  h.invalidateAll.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const create = () => screen.getByRole('button', { name: text['handover.admin.create']! }) as HTMLButtonElement

describe('admin page', () => {
  it('creates a track: name, description, countersignature, the chosen office as an id and the chosen modules', async () => {
    fetchMock.mockResolvedValueOnce(reply(201, { data: { id: 'new' } }))
    render(Page, { data: data() as never })
    expect(create().disabled).toBe(true)
    await fireEvent.input(screen.getByRole('textbox', { name: text['handover.admin.name']! }), { target: { value: ' Finanzreferat ' } })
    await fireEvent.input(screen.getByRole('textbox', { name: text['handover.admin.description']! }), { target: { value: 'Alles rund ums Geld' } })
    await fireEvent.click(screen.getByRole('checkbox', { name: text['handover.admin.countersign']! }))
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Finanzreferentin' }))
    await fireEvent.click(screen.getByRole('checkbox', { name: text['handover.track.module.board']! }))
    await fireEvent.click(create())
    await waitFor(() => expect(h.invalidateAll).toHaveBeenCalledTimes(1))

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/handover/tracks')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({
      name: 'Finanzreferat',
      description: 'Alles rund ums Geld',
      countersignRequired: true,
      bindings: [{ kind: 'role', roleId: R1 }],
      modules: ['board'],
    })
    // the form is empty again
    expect((screen.getByRole('textbox', { name: text['handover.admin.name']! }) as HTMLInputElement).value).toBe('')
    expect((screen.getByRole('checkbox', { name: 'Finanzreferentin' }) as HTMLInputElement).checked).toBe(false)
  })

  it('a refused creation shows the message and keeps what was typed', async () => {
    fetchMock.mockResolvedValueOnce(reply(409, { error: 'key_exists' }))
    render(Page, { data: data() as never })
    await fireEvent.input(screen.getByRole('textbox', { name: text['handover.admin.name']! }), { target: { value: 'Finanzreferat' } })
    await fireEvent.click(create())
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(text['handover.error.key_exists']!)
    expect((screen.getByRole('textbox', { name: text['handover.admin.name']! }) as HTMLInputElement).value).toBe('Finanzreferat')
    expect(h.invalidateAll).not.toHaveBeenCalled()
  })

  it('an outage while creating is a message, not a crash', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    render(Page, { data: data() as never })
    await fireEvent.input(screen.getByRole('textbox', { name: text['handover.admin.name']! }), { target: { value: 'Finanzreferat' } })
    await fireEvent.click(create())
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(text['handover.error.handover_unavailable']!)
  })

  it('lists the existing tracks, archived ones included, each with its controls (none for an archived one)', () => {
    const track = (n: number, archived: boolean) => ({
      id: `0192f0c4-0000-7000-8000-${String(n).padStart(12, '0')}`,
      key: `k${n}`,
      name: `Amt ${n}`,
      description: null,
      countersignRequired: false,
      archived,
      modules: [],
      bindings: [],
    })
    render(Page, { data: data({ tracks: [track(1, false), track(2, true)] }) as never })
    expect(screen.getAllByRole('heading', { level: 3 }).map((e) => e.textContent).filter((t) => t?.startsWith('Amt'))).toEqual(['Amt 1', 'Amt 2'])
    expect(screen.getAllByRole('button', { name: text['handover.admin.archive']! })).toHaveLength(1)
  })

  it('phones: fields are 16 px, buttons, links and checkboxes are 44 px touch targets', () => {
    const { container } = render(Page, { data: data() as never })
    expect(phoneRuleViolations(container, [source, pickerSource, selectionSource, panelSource])).toEqual([])
  })
})
