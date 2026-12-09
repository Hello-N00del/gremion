import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import SignButton from './SignButton.svelte'
import source from './SignButton.svelte?raw'
import { cssDeclarations, phoneRuleViolations } from './phone-rules'

vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }) }))

const text = de as Record<string, string>
const SIGNATORY = '0192f0c4-0000-7000-8000-0000000000c1'

afterEach(cleanup)

describe('SignButton', () => {
  it('posts the signatory and the capacity to the sign action', () => {
    const { container } = render(SignButton, { signatoryId: SIGNATORY })
    const form = container.querySelector('form')!
    expect(form.getAttribute('method')?.toLowerCase()).toBe('post')
    expect(form.getAttribute('action')).toBe('?/sign')
    expect((container.querySelector('input[name=signatoryId]') as HTMLInputElement).value).toBe(SIGNATORY)
    const capacity = container.querySelector('input[name=capacity]') as HTMLInputElement
    expect(capacity.required).toBe(true)
    expect(capacity.maxLength).toBe(120)
    expect(screen.getByRole('button', { name: text['handover.event.signatories.sign']! })).toBeTruthy()
  })

  it('says the person confirms the login again and comes back here', () => {
    render(SignButton, { signatoryId: SIGNATORY })
    expect(screen.getByText(text['handover.event.signatories.stepUp']!)).toBeTruthy()
  })

  it('shows a refusal as its message in the language of the person, never the raw code', () => {
    render(SignButton, { signatoryId: SIGNATORY, error: 'capacity_required' })
    expect(screen.getByRole('alert').textContent).toBe(text['handover.error.capacity_required'])
    cleanup()
    render(SignButton, { signatoryId: SIGNATORY, error: 'something_new' })
    expect(screen.getByRole('alert').textContent).toBe(text['handover.error.unknown'])
  })

  it('the button and the field meet the phone rules: 44 px target, 16 px font', () => {
    const { container } = render(SignButton, { signatoryId: SIGNATORY })
    expect(phoneRuleViolations(container, source)).toEqual([])
    expect(cssDeclarations(source, '.sign-btn').get('min-height')).toBe('var(--touch-target-min)')
  })
})
