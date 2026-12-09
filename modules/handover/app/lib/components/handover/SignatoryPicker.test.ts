import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import SignatoryPicker from './SignatoryPicker.svelte'
import source from './SignatoryPicker.svelte?raw'
import { cssDeclarations, phoneRuleViolations } from './phone-rules'

const text = de as Record<string, string>
const members = [{ userId: 'alice', name: 'Alice Example', unitIds: ['u1'] }]
const others = [{ userId: 'bob', name: 'Bob Example', unitIds: ['u2'] }]

afterEach(cleanup)

const select = () => screen.getByRole('combobox') as HTMLSelectElement

describe('SignatoryPicker', () => {
  it('offers the members of the units first and everybody else under their own heading', () => {
    const { container } = render(SignatoryPicker, { name: 'outgoing', label: 'Abgebende Person', value: '', members, others })
    const groups = [...container.querySelectorAll('optgroup')].map((g) => g.label)
    expect(groups).toEqual([text['handover.event.designate.members'], text['handover.event.designate.others']])
    expect([...select().options].map((o) => o.value)).toEqual(['', 'alice', 'bob'])
  })

  it('is named by its label and posts under its name', () => {
    render(SignatoryPicker, { name: 'incoming', label: 'Nachfolge', value: 'bob', members, others })
    expect(select().name).toBe('incoming')
    expect(select().value).toBe('bob')
    expect(screen.getByLabelText('Nachfolge')).toBe(select())
  })

  it('without allowNone there is no empty choice but the prompt to choose', () => {
    render(SignatoryPicker, { name: 'outgoing', label: 'x', value: '', members, others, allowNone: false })
    expect(select().options[0]!.value).toBe('')
    expect(select().options[0]!.textContent).toBe(text['handover.event.new.choose'])
  })

  it('a current person that is in no list is still there, an erased one as the erased person', () => {
    render(SignatoryPicker, { name: 'incoming', label: 'x', value: 'erased-0123456789abcdef', members, others })
    const option = [...select().options].find((o) => o.value === 'erased-0123456789abcdef')!
    expect(option.textContent).toBe(text['handover.event.designate.erasedPerson'])
    expect(select().value).toBe('erased-0123456789abcdef')
  })

  it('a disabled picker keeps its value in a hidden field so a locked row is still sent as it is', () => {
    const { container } = render(SignatoryPicker, { name: 'outgoing', label: 'x', value: 'alice', members, others, disabled: true })
    expect(select().disabled).toBe(true)
    expect((container.querySelector('input[type=hidden][name=outgoing]') as HTMLInputElement).value).toBe('alice')
  })

  it('every row is a touch target and the select has a 16 px font', () => {
    const { container } = render(SignatoryPicker, { name: 'outgoing', label: 'x', value: '', members, others })
    expect(phoneRuleViolations(container, source)).toEqual([])
    expect(cssDeclarations(source, '.picker-row').get('min-height')).toBe('var(--touch-target-min)')
    expect(cssDeclarations(source, '.picker-select').get('min-height')).toBe('var(--touch-target-min)')
    expect(cssDeclarations(source, '.picker-select').get('font-size')).toBe('16px')
  })
})
