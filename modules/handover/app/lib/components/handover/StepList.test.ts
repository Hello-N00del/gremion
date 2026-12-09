import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import StepList from './StepList.svelte'
import source from './StepList.svelte?raw'
import { phoneRuleViolations } from './phone-rules'

vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }) }))

const text = de as Record<string, string>
const step = (over: Record<string, unknown> = {}) => ({ moduleId: 'board', stepId: 'cards', key: 'board:cards', required: true, completedAt: null, completedBy: null, ...over })
const labels = { 'board:cards': 'Karten prüfen' }

afterEach(cleanup)

describe('StepList', () => {
  it('lists a step by its label and completes it through the completeStep action with its key', () => {
    const { container } = render(StepList, { steps: [step()], labels, canEdit: true })
    expect(screen.getByText('Karten prüfen')).toBeTruthy()
    const form = container.querySelector('form')!
    expect(form.getAttribute('action')).toBe('?/completeStep')
    expect((container.querySelector('input[name=stepKey]') as HTMLInputElement).value).toBe('board:cards')
    expect(screen.getByRole('button', { name: text['handover.event.steps.complete']! })).toBeTruthy()
  })

  it('a completed step says when and has no button', () => {
    render(StepList, { steps: [step({ completedAt: '2027-03-30T10:00:00.000Z', completedBy: 'alice' })], labels, canEdit: true })
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(/30\. März 2027|30 March 2027|30\.03\.2027/)).toBeTruthy()
  })

  it('a person who may not edit sees the steps and no button', () => {
    render(StepList, { steps: [step()], labels, canEdit: false })
    expect(screen.getByText('Karten prüfen')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('no steps says so', () => {
    render(StepList, { steps: [], labels, canEdit: true })
    expect(screen.getByText(text['handover.event.steps.none']!)).toBeTruthy()
  })

  it('shows a refusal as its message', () => {
    render(StepList, { steps: [step()], labels, canEdit: true, error: 'wrong_state' })
    expect(screen.getByRole('alert').textContent).toBe(text['handover.error.wrong_state'])
  })

  it('the button is a touch target', () => {
    const { container } = render(StepList, { steps: [step()], labels, canEdit: true })
    expect(phoneRuleViolations(container, source)).toEqual([])
  })
})
