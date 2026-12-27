import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import en from '$lib/i18n/messages/en.json'
import TrackAdminPanel from './TrackAdminPanel.svelte'
import source from './TrackAdminPanel.svelte?raw'
import pickerSource from './BindingPicker.svelte?raw'
import selectionSource from './ModuleSelection.svelte?raw'
import { phoneRuleViolations } from './phone-rules'
import type { TrackCard } from '$lib/handover/track-card'

const text = de as Record<string, string>
const U1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const R1 = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'
const R2 = 'd2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2'
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'

const units = [{ id: U1, name: 'StuRa' }]
const roles = [
  { id: R1, name: 'Finanzreferentin', orgUnitId: U1 },
  { id: R2, name: 'Vorsitzende', orgUnitId: U1 },
]
const track = (over: Partial<TrackCard> = {}): TrackCard => ({
  id: TRACK,
  key: 'k',
  name: 'Finanzreferat',
  description: null,
  countersignRequired: false,
  archived: false,
  modules: ['board'],
  bindings: [{ id: 'b1', kind: 'role', roleId: R1, orgUnitId: null, roleName: 'Finanzreferentin', unitName: 'StuRa' }],
  ...over,
})
const ok = { ok: true, data: { id: TRACK } }
const client = (over: Record<string, unknown> = {}) => ({ setCountersign: vi.fn(), setBindings: vi.fn(), setModules: vi.fn(), archive: vi.fn(), ...over })
const mount = (t: TrackCard, c: ReturnType<typeof client>, onchanged = vi.fn()) =>
  render(TrackAdminPanel, { track: t, units, roles, modules: ['board', 'minutes', 'calendar', 'files'], client: c as never, onchanged })

afterEach(cleanup)

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement

describe('TrackAdminPanel', () => {
  it('an archived track is shown and cannot be changed: no switch, no picker, no button', () => {
    mount(track({ archived: true }), client())
    expect(screen.getByRole('heading', { name: 'Finanzreferat' })).toBeTruthy()
    expect(screen.getByText(text['handover.track.archived']!)).toBeTruthy()
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })

  it('the countersignature switch saves at once and tells the page', async () => {
    const c = client({ setCountersign: vi.fn().mockResolvedValue(ok) })
    const onchanged = vi.fn()
    mount(track(), c, onchanged)
    await fireEvent.click(screen.getByRole('checkbox', { name: text['handover.admin.countersign']! }))
    await waitFor(() => expect(onchanged).toHaveBeenCalledTimes(1))
    expect(c.setCountersign).toHaveBeenCalledWith(TRACK, true)
  })

  it('a refused switch goes back to what it was and shows the reason', async () => {
    const c = client({ setCountersign: vi.fn().mockResolvedValue({ ok: false, status: 409, code: 'track_archived' }) })
    const onchanged = vi.fn()
    mount(track(), c, onchanged)
    const box = screen.getByRole('checkbox', { name: text['handover.admin.countersign']! }) as HTMLInputElement
    await fireEvent.click(box)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(text['handover.error.track_archived']!)
    expect(box.checked).toBe(false)
    expect(onchanged).not.toHaveBeenCalled()
  })

  it('saves the chosen offices as ids', async () => {
    const c = client({ setBindings: vi.fn().mockResolvedValue(ok) })
    const onchanged = vi.fn()
    mount(track(), c, onchanged)
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Vorsitzende' }))
    await fireEvent.click(button(text['handover.admin.bindingsSave']!))
    await waitFor(() => expect(onchanged).toHaveBeenCalled())
    expect(c.setBindings).toHaveBeenCalledWith(TRACK, [
      { kind: 'role', roleId: R1 },
      { kind: 'role', roleId: R2 },
    ])
  })

  it('saving without touching the picker does not send a binding to an office the kernel no longer has', async () => {
    const c = client({ setBindings: vi.fn().mockResolvedValue(ok) })
    const gone = { id: 'b2', kind: 'role' as const, roleId: 'f0f0f0f0-f0f0-4f0f-8f0f-f0f0f0f0f0f0', orgUnitId: null, roleName: null, unitName: null }
    const t = track()
    mount({ ...t, bindings: [...t.bindings, gone] }, c)
    await fireEvent.click(button(text['handover.admin.bindingsSave']!))
    await waitFor(() => expect(c.setBindings).toHaveBeenCalledTimes(1))
    expect(c.setBindings).toHaveBeenCalledWith(TRACK, [{ kind: 'role', roleId: R1 }])
  })

  it('an assignment to an office the kernel no longer has is shown, with what saving does to it', async () => {
    const gone = { id: 'b2', kind: 'role' as const, roleId: 'f0f0f0f0-f0f0-4f0f-8f0f-f0f0f0f0f0f0', orgUnitId: null, roleName: null, unitName: null }
    const t = track()
    mount({ ...t, bindings: [...t.bindings, gone] }, client())
    expect(screen.getByText(text['handover.track.bindingGone']!)).toBeTruthy()
    expect(screen.getByText(text['handover.admin.bindingsGoneNote']!)).toBeTruthy()
  })

  it('no note about gone offices when every assignment still exists', () => {
    mount(track(), client())
    expect(screen.queryByText(text['handover.admin.bindingsGoneNote']!)).toBeNull()
  })

  it('the archive confirmation says only the administration can still read an archived track (members get a 404)', () => {
    const confirm = text['handover.admin.archiveConfirm']!
    expect(confirm).toContain('Verwaltung')
    expect(confirm).not.toMatch(/nicht wieder öffnen/)
    expect((en as Record<string, string>)['handover.admin.archiveConfirm']).toContain('administration')
  })

  it('a refused assignment shows its own message and keeps the choice', async () => {
    const c = client({ setBindings: vi.fn().mockResolvedValue({ ok: false, status: 409, code: 'binding_exists' }) })
    mount(track(), c)
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Vorsitzende' }))
    await fireEvent.click(button(text['handover.admin.bindingsSave']!))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(text['handover.error.binding_exists']!)
    expect((screen.getByRole('checkbox', { name: 'Vorsitzende' }) as HTMLInputElement).checked).toBe(true)
  })

  it('saves the module selection', async () => {
    const c = client({ setModules: vi.fn().mockResolvedValue(ok) })
    mount(track(), c)
    await fireEvent.click(screen.getByRole('checkbox', { name: text['handover.track.module.minutes']! }))
    await fireEvent.click(button(text['handover.admin.modulesSave']!))
    await waitFor(() => expect(c.setModules).toHaveBeenCalledWith(TRACK, ['board', 'minutes']))
  })

  it('an archive that goes through forgets the way back from signing in again', async () => {
    sessionStorage.setItem('gremion.sign-in-again', 'x')
    const onchanged = vi.fn()
    mount(track(), client({ archive: vi.fn().mockResolvedValue(ok) }), onchanged)
    await fireEvent.click(button(text['handover.admin.archive']!))
    await fireEvent.click(button(text['handover.admin.archiveYes']!))
    await waitFor(() => expect(onchanged).toHaveBeenCalledTimes(1))
    expect(sessionStorage.getItem('gremion.sign-in-again')).toBeNull()
  })

  it('archiving asks first: the first click calls nothing, cancel backs out, the confirmation archives once', async () => {
    const c = client({ archive: vi.fn().mockResolvedValue(ok) })
    const onchanged = vi.fn()
    mount(track(), c, onchanged)
    await fireEvent.click(button(text['handover.admin.archive']!))
    expect(screen.getByText(text['handover.admin.archiveConfirm']!)).toBeTruthy()
    expect(c.archive).not.toHaveBeenCalled()

    await fireEvent.click(screen.getAllByRole('button', { name: text['handover.common.cancel']! })[0]!)
    expect(screen.queryByText(text['handover.admin.archiveConfirm']!)).toBeNull()

    await fireEvent.click(button(text['handover.admin.archive']!))
    const yes = button(text['handover.admin.archiveYes']!)
    await fireEvent.click(yes)
    await fireEvent.click(yes)
    await waitFor(() => expect(onchanged).toHaveBeenCalled())
    expect(c.archive).toHaveBeenCalledTimes(1)
    expect(c.archive).toHaveBeenCalledWith(TRACK)
  })

  it('a refused archive shows the reason and leaves the track as it is', async () => {
    const c = client({ archive: vi.fn().mockResolvedValue({ ok: false, status: 0, code: 'handover_unavailable' }) })
    const onchanged = vi.fn()
    mount(track(), c, onchanged)
    await fireEvent.click(button(text['handover.admin.archive']!))
    await fireEvent.click(button(text['handover.admin.archiveYes']!))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(text['handover.error.handover_unavailable']!)
    expect(onchanged).not.toHaveBeenCalled()
  })

  it('a save in flight disables its button: a double click saves once', async () => {
    let finish: (v: unknown) => void = () => {}
    const c = client({ setModules: vi.fn(() => new Promise((resolve) => (finish = resolve))) })
    mount(track(), c)
    const save = button(text['handover.admin.modulesSave']!)
    await fireEvent.click(save)
    await fireEvent.click(save)
    expect(c.setModules).toHaveBeenCalledTimes(1)
    expect(save.disabled).toBe(true)
    finish(ok)
  })

  it('phones: fields are 16 px, buttons and checkboxes are 44 px touch targets', () => {
    const { container } = mount(track(), client())
    expect(phoneRuleViolations(container, [source, pickerSource, selectionSource])).toEqual([])
  })
})

describe('TrackAdminPanel: sign in again', () => {
  it('archiving leaves for /auth/confirm instead of showing an error', async () => {
    const real = window.location
    const assign = vi.fn()
    Object.defineProperty(window, 'location', { configurable: true, value: { assign, pathname: '/handover', search: '' } })
    try {
      const c = client({ archive: vi.fn().mockResolvedValue({ ok: false, status: 403, code: 'SIGN_IN_AGAIN' }) })
      const onchanged = vi.fn()
      mount(track(), c, onchanged)
      await fireEvent.click(button(text['handover.admin.archive']!))
      await fireEvent.click(button(text['handover.admin.archiveYes']!))
      await waitFor(() => expect(assign).toHaveBeenCalledWith('/auth/confirm?returnTo=%2Fhandover'))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(onchanged).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: real })
    }
  })
})
