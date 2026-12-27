// The individual rights of a person, apart from what their memberships and offices give: who gave them, and taking one back after a question.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/svelte'
import GrantPanel from './GrantPanel.svelte'
import { STEP_UP, stubServer } from './member-panels.testkit'

let server: ReturnType<typeof stubServer>
const onChanged = vi.fn()
const onStepUp = vi.fn()
const grant = (over: Record<string, unknown> = {}) => ({
  id: 'g1', key: 'idt.audit.read', labelDe: 'Protokoll der Änderungen lesen', labelEn: 'Read the change log', unitId: 'u1', unitName: 'Vorstand',
  grantedBy: 'Ada Lovelace', grantedBySystem: false, validFrom: '2026-01-02T10:00:00.000Z', validUntil: null, canRevoke: true, ...over,
})
const mount = (props: Record<string, unknown> = {}) => render(GrantPanel, { props: { grants: [grant()], truncated: false, onChanged, onStepUp, ...props } as never })

beforeEach(() => {
  server = stubServer()
  onChanged.mockClear()
  onStepUp.mockClear()
})
afterEach(() => vi.unstubAllGlobals())

describe('GrantPanel', () => {
  it('lists each individual right with its committee and who gave it, and has no switch for any right', () => {
    mount({ grants: [grant(), grant({ id: 'g2', grantedBy: null, grantedBySystem: true, unitId: null, unitName: null, canRevoke: false })] })
    const panel = screen.getByRole('region', { name: 'Einzelne Rechte' })
    expect(panel.textContent).toContain('Protokoll der Änderungen lesen')
    expect(panel.textContent).toContain('Vorstand')
    expect(panel.textContent).toContain('Vergeben von Ada Lovelace')
    expect(panel.textContent).toContain('Automatisch vergeben')
    expect(panel.textContent).toContain('Gesamtes Gremium')
    expect(panel.querySelectorAll('input, [role="switch"]')).toHaveLength(0)
    expect(within(panel).getAllByRole('button', { name: /^Entziehen/ })).toHaveLength(1)
  })

  it('takes a right back after a question', async () => {
    mount()
    await fireEvent.click(screen.getByRole('button', { name: 'Entziehen: Protokoll der Änderungen lesen (Vorstand)' }))
    expect(server.calls).toHaveLength(0)
    await fireEvent.click(screen.getByRole('button', { name: 'Ja, entziehen' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(server.calls).toEqual([{ url: '/api/rights/grants/g1/revoke', method: 'POST', body: null }])
  })

  it('says it when the list is cut short and when there is nothing', () => {
    const view = mount({ truncated: true })
    expect(screen.getByRole('status').textContent).toContain('gekürzt')
    view.unmount()
    mount({ grants: [] })
    expect(screen.getByText('Keine einzelnen Rechte.')).toBeTruthy()
  })

  it('leaves for the second factor and asks again when it is back', async () => {
    server.answer = STEP_UP
    const view = mount()
    await fireEvent.click(screen.getByRole('button', { name: /^Entziehen/ }))
    await fireEvent.click(screen.getByRole('button', { name: 'Ja, entziehen' }))
    await waitFor(() => expect(onStepUp).toHaveBeenCalledWith({ id: 'g1' }))
    view.unmount()
    mount({ initial: { id: 'g1' }, cameBack: true })
    await fireEvent.click(screen.getByRole('button', { name: 'Ja, entziehen' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('nicht angekommen'))
    expect(onStepUp).toHaveBeenCalledTimes(1)
  })
})

describe('GrantPanel: sign in again', () => {
  it('hands the trip to the sign-in confirmation on, and says it when asked again after it', async () => {
    server.answer = { status: 403, body: { code: 'SIGN_IN_AGAIN' } }
    const view = mount()
    await fireEvent.click(screen.getByRole('button', { name: /^Entziehen/ }))
    await fireEvent.click(screen.getByRole('button', { name: 'Ja, entziehen' }))
    await waitFor(() => expect(onStepUp).toHaveBeenCalledWith({ id: 'g1' }, 'confirm'))
    view.unmount()
    mount({ initial: { id: 'g1' }, cameBack: 'confirm' })
    await fireEvent.click(screen.getByRole('button', { name: 'Ja, entziehen' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('erneut'))
    expect(onStepUp).toHaveBeenCalledTimes(1)
  })
})
