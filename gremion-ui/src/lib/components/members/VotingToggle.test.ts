// The vote of one membership: withdrawn directly, given with the record it is based on.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'
import VotingToggle from './VotingToggle.svelte'
import { STEP_UP, stubServer } from './member-panels.testkit'

let server: ReturnType<typeof stubServer>
const onChanged = vi.fn()
const onStepUp = vi.fn()
const mount = (props: Record<string, unknown> = {}) =>
  render(VotingToggle, { props: { membershipId: 'm1', voting: true, unitName: 'Vorstand', canManage: true, onChanged, onStepUp, ...props } as never })

beforeEach(() => {
  server = stubServer()
  onChanged.mockClear()
  onStepUp.mockClear()
})
afterEach(() => vi.unstubAllGlobals())

describe('VotingToggle', () => {
  it('says the state in words and withdraws the vote', async () => {
    mount()
    expect(screen.getByText('Stimmberechtigt')).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: 'Stimmrecht entziehen: Vorstand' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(server.calls).toEqual([{ url: '/api/rights/memberships/m1/voting', method: 'PATCH', body: { voting: false } }])
  })

  it('gives the vote only with a basis', async () => {
    mount({ voting: false })
    expect(screen.getByText('Ohne Stimmrecht')).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: 'Stimmrecht geben: Vorstand' }))
    const save = screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await fireEvent.change(screen.getByLabelText('Grundlage'), { target: { value: 'decision' } })
    await fireEvent.click(save)
    await waitFor(() => expect(server.calls).toHaveLength(1))
    expect(server.calls[0]!.body).toEqual({ voting: true, basis: { kind: 'decision' } })
  })

  it('shows a refusal in words and offers nothing to a person who may not change it', async () => {
    server.answer = { status: 403, body: { success: false, code: 'self_grant', error: 'x' } }
    const view = mount()
    await fireEvent.click(screen.getByRole('button', { name: 'Stimmrecht entziehen: Vorstand' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Dir selbst'))
    view.unmount()
    mount({ canManage: false })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows the change of the own vote as a disabled button with the reason', () => {
    mount({ canManage: false, ownVote: true })
    const button = screen.getByRole('button', { name: 'Stimmrecht entziehen: Vorstand' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    const reason = document.getElementById(button.getAttribute('aria-describedby') ?? '')
    expect(reason?.textContent).toContain('Das eigene Stimmrecht')
  })

  it('hands the input to the page for the second factor', async () => {
    server.answer = STEP_UP
    mount()
    await fireEvent.click(screen.getByRole('button', { name: 'Stimmrecht entziehen: Vorstand' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => expect(onStepUp).toHaveBeenCalledWith({ voting: false, basis: { kind: '', ref: '', note: '' } }))
  })
})
