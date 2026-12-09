import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import GatePanel from './GatePanel.svelte'
import source from './GatePanel.svelte?raw'
import { phoneRuleViolations } from './phone-rules'

vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }) }))

const text = de as Record<string, string>
const SECTION = '0192f0c4-0000-7000-8000-0000000000b1'
const gate = {
  ok: false,
  items: [
    { id: SECTION, kind: 'section' as const, state: 'open' as const, required: true },
    { id: 'step:board:cards', kind: 'step' as const, state: 'open' as const, required: true },
    { id: 'contribution:board:open_cards', kind: 'contribution' as const, state: 'open' as const, required: true },
    { id: '0192f0c4-0000-7000-8000-0000000000b2', kind: 'section' as const, state: 'filled' as const, required: true },
    { id: '0192f0c4-0000-7000-8000-0000000000b3', kind: 'section' as const, state: 'gap' as const, required: true },
  ],
}
const labels = { [SECTION]: 'Ansprechpersonen', 'step:board:cards': 'Karten prüfen', 'contribution:board:open_cards': 'Board: Offene Karten', '0192f0c4-0000-7000-8000-0000000000b3': 'Wo was liegt' }
const floorOk = { ok: true, missing: [] as string[] }

afterEach(cleanup)

describe('GatePanel', () => {
  it('lists every open required item by its label, with a record-gap action for a section and a step', () => {
    render(GatePanel, { gate, floor: floorOk, labels, canEdit: true, hasIncoming: true })
    expect(screen.getByText('Ansprechpersonen')).toBeTruthy()
    expect(screen.getByText('Karten prüfen')).toBeTruthy()
    expect(screen.getByText('Board: Offene Karten')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: text['handover.gate.recordGap']! })).toHaveLength(2)
  })

  it('an item no gap can cover says to ask the module again and has no gap action', () => {
    render(GatePanel, { gate: { ok: false, items: [gate.items[2]!] }, floor: floorOk, labels, canEdit: true, hasIncoming: true })
    expect(screen.getByText(text['handover.event.gate.noGap']!)).toBeTruthy()
    expect(screen.queryByRole('button', { name: text['handover.gate.recordGap']! })).toBeNull()
  })

  it('a filled item is not listed; an item with a gap is, as a recorded gap', () => {
    render(GatePanel, { gate, floor: floorOk, labels, canEdit: true, hasIncoming: true })
    expect(screen.getByText('Wo was liegt')).toBeTruthy()
    expect(screen.getAllByText(text['handover.gate.state.gap']!).length).toBeGreaterThan(0)
    expect(screen.queryByText('0192f0c4-0000-7000-8000-0000000000b2')).toBeNull()
  })

  it('record gap opens a form that posts the section as its target with a reason, and a step as the step key', async () => {
    const { container } = render(GatePanel, { gate: { ok: false, items: [gate.items[0]!, gate.items[1]!] }, floor: floorOk, labels, canEdit: true, hasIncoming: true })
    await fireEvent.click(screen.getAllByRole('button', { name: text['handover.gate.recordGap']! })[0]!)
    const form = container.querySelector('form[action="?/addGap"]')!
    expect((form.querySelector('input[name=sectionId]') as HTMLInputElement).value).toBe(SECTION)
    expect(form.querySelector('input[name=stepKey]')).toBeNull()
    const reasons = [...(form.querySelector('select[name=code]') as HTMLSelectElement).options].map((o) => o.value)
    expect(reasons).toEqual(['not_applicable', 'not_known', 'to_follow'])
    expect(form.querySelector('textarea[name=note]')).not.toBeNull()
    cleanup()
    const second = render(GatePanel, { gate: { ok: false, items: [gate.items[1]!] }, floor: floorOk, labels, canEdit: true, hasIncoming: true })
    await fireEvent.click(screen.getByRole('button', { name: text['handover.gate.recordGap']! }))
    expect((second.container.querySelector('input[name=stepKey]') as HTMLInputElement).value).toBe('board:cards')
    expect(second.container.querySelector('input[name=sectionId]')).toBeNull()
  })

  it('a person who may not edit sees what is missing and no action', () => {
    render(GatePanel, { gate, floor: floorOk, labels, canEdit: false, hasIncoming: true })
    expect(screen.getByText('Ansprechpersonen')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('when everything is in, it says so', () => {
    render(GatePanel, { gate: { ok: true, items: [] }, floor: floorOk, labels, canEdit: true, hasIncoming: true })
    expect(screen.getByText(text['handover.gate.ok']!)).toBeTruthy()
  })

  it('names what the signature still needs, and offers the no-successor note when nobody is named as successor', () => {
    const floor = { ok: false, missing: ['outgoing_attestation', 'incoming_acknowledgement_or_witness_with_no_successor_gap'] }
    const { container } = render(GatePanel, { gate: { ok: true, items: [] }, floor, labels, canEdit: true, hasIncoming: false })
    expect(screen.getByText(text['handover.gate.floor.outgoing_attestation']!)).toBeTruthy()
    expect(screen.getByText(text['handover.gate.floor.incoming_acknowledgement_or_witness_with_no_successor_gap']!)).toBeTruthy()
    const form = container.querySelector('form[action="?/addGap"]')!
    expect((form.querySelector('input[name=code]') as HTMLInputElement).value).toBe('no_successor')
    expect(form.querySelector('input[name=sectionId]')).toBeNull()
  })

  it('with a successor named there is no no-successor note to offer', () => {
    const floor = { ok: false, missing: ['incoming_acknowledgement_or_witness_with_no_successor_gap'] }
    const { container } = render(GatePanel, { gate: { ok: true, items: [] }, floor, labels, canEdit: true, hasIncoming: true })
    expect(container.querySelector('form')).toBeNull()
  })

  it('shows a refusal as its message', () => {
    render(GatePanel, { gate, floor: floorOk, labels, canEdit: true, hasIncoming: true, error: 'invalid_gap_code' })
    expect(screen.getByRole('alert').textContent).toBe(text['handover.error.invalid_gap_code'])
  })

  it('buttons are touch targets, fields have a 16 px font', async () => {
    const { container } = render(GatePanel, { gate, floor: floorOk, labels, canEdit: true, hasIncoming: true })
    await fireEvent.click(screen.getAllByRole('button', { name: text['handover.gate.recordGap']! })[0]!)
    expect(phoneRuleViolations(container, source)).toEqual([])
  })
})
