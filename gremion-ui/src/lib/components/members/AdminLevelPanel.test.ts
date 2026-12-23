// The two admin levels of a person: council administration for the whole customer, committee administration per committee. No period can be chosen.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'
import AdminLevelPanel from './AdminLevelPanel.svelte'
import { STEP_UP, stubServer } from './member-panels.testkit'

let server: ReturnType<typeof stubServer>
const onChanged = vi.fn()
const onStepUp = vi.fn()
const admin = (over: Record<string, unknown> = {}) => ({
  id: 'g1', key: 'body_admin', labelDe: 'Gremienverwaltung', labelEn: 'Committee admin', unitId: 'u1', unitName: 'Vorstand',
  grantedBy: null, grantedBySystem: true, validFrom: '2026-01-02T10:00:00.000Z', validUntil: null, canRevoke: true, ...over,
})
const APPOINT = { council: true, units: [{ id: 'u2', name: 'Kultur' }] }
const mount = (props: Record<string, unknown> = {}) =>
  render(AdminLevelPanel, { props: { handle: 'mira', admins: [admin()], appoint: APPOINT, onChanged, onStepUp, ...props } as never })

beforeEach(() => {
  server = stubServer()
  onChanged.mockClear()
  onStepUp.mockClear()
})
afterEach(() => vi.unstubAllGlobals())

describe('AdminLevelPanel', () => {
  it('appoints a council admin after a question, without any period', async () => {
    mount()
    expect(document.querySelectorAll('input')).toHaveLength(0)
    await fireEvent.click(screen.getByRole('button', { name: 'Zur Gremienverwaltung ernennen' }))
    expect(server.calls).toHaveLength(0)
    await fireEvent.click(screen.getByRole('button', { name: 'Ja, ernennen' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(server.calls).toEqual([{ url: '/api/rights/admins', method: 'POST', body: { handle: 'mira', level: 'customer', role: 'council_admin' } }])
  })

  it('appoints a committee admin for the chosen committee', async () => {
    mount()
    await fireEvent.change(screen.getByLabelText('Gremium verwalten lassen'), { target: { value: 'u2' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Für dieses Gremium ernennen' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Ja, ernennen' }))
    await waitFor(() => expect(server.calls).toHaveLength(1))
    expect(server.calls[0]!.body).toEqual({ handle: 'mira', level: 'unit', unitId: 'u2' })
  })

  it('takes an admin role back by its id after a question', async () => {
    mount()
    await fireEvent.click(screen.getByRole('button', { name: 'Entziehen: Gremienverwaltung (Vorstand)' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Ja, entziehen' }))
    await waitFor(() => expect(server.calls).toHaveLength(1))
    expect(server.calls[0]).toEqual({ url: '/api/rights/admins', method: 'DELETE', body: { grantId: 'g1' } })
  })

  it('the question to take a role back names the role and the committee', async () => {
    mount({ admins: [admin(), admin({ id: 'g2', unitId: 'u2', unitName: 'Kultur' })] })
    await fireEvent.click(screen.getByRole('button', { name: 'Entziehen: Gremienverwaltung (Kultur)' }))
    expect(screen.getByText('Willst du die Rolle Gremienverwaltung (Kultur) wirklich entziehen?')).toBeTruthy()
  })

  it('holds the row buttons while the request runs, so the question cannot change under it', async () => {
    let release: (r: Response) => void = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => (release = r))))
    mount({ admins: [admin(), admin({ id: 'g2', unitId: 'u2', unitName: 'Kultur' })] })
    const rows = () => screen.getAllByRole('button', { name: /^Entziehen:/ }) as HTMLButtonElement[]
    await fireEvent.click(rows()[0]!)
    await fireEvent.click(screen.getByRole('button', { name: 'Ja, entziehen' }))
    expect(rows().map((b) => b.disabled)).toEqual([true, true])
    release(new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
  })

  it('asks nothing for a kept role that is not listed any more', () => {
    mount({ initial: { revoke: 'gone' }, cameBack: true })
    expect(screen.queryByRole('button', { name: 'Ja, entziehen' })).toBeNull()
  })

  it('offers no appointment where none may be made', () => {
    mount({ admins: [], appoint: { council: false, units: [] } })
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('Keine Verwaltungsrollen.')).toBeTruthy()
  })

  it('shows the last-administrator refusal in words', async () => {
    server.answer = { status: 409, body: { success: false, code: 'last_council_admin', error: 'x' } }
    mount()
    await fireEvent.click(screen.getByRole('button', { name: /^Entziehen/ }))
    await fireEvent.click(screen.getByRole('button', { name: 'Ja, entziehen' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Außer dieser Person'))
  })

  it('leaves for the second factor with the appointment and opens the question again when back', async () => {
    server.answer = STEP_UP
    const view = mount()
    await fireEvent.click(screen.getByRole('button', { name: 'Zur Gremienverwaltung ernennen' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Ja, ernennen' }))
    await waitFor(() => expect(onStepUp).toHaveBeenCalledWith({ appoint: { level: 'customer' } }))
    view.unmount()
    server.calls.length = 0
    mount({ initial: { appoint: { level: 'customer' } }, cameBack: true })
    expect(screen.getByRole('button', { name: 'Ja, ernennen' })).toBeTruthy()
    expect(server.calls).toHaveLength(0)
  })
})
