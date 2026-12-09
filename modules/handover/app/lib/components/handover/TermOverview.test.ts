import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import TermOverview from './TermOverview.svelte'
import source from './TermOverview.svelte?raw'
import { phoneRuleViolations } from './phone-rules'

const text = de as Record<string, string>
const ev = (over: Record<string, unknown> = {}) => ({ id: 'e1', trackName: 'Finanzreferat', state: 'PREPARING', outgoingName: 'Alice Example', incomingName: 'Bob Example', termEnd: '2027-03-31', snapshotId: null, ...over })
const screenData = (events: unknown[], over: Record<string, unknown> = {}) => ({ from: '2027-01-01', to: '2027-12-31', badRange: false, events, ...over }) as never

afterEach(cleanup)

describe('TermOverview', () => {
  it('lists three events in three states, each with its state label', () => {
    render(TermOverview, {
      screen: screenData([
        ev({ id: 'e1', state: 'PREPARING', trackName: 'Finanzreferat' }),
        ev({ id: 'e2', state: 'HANDOFF', trackName: 'Schriftführung' }),
        ev({ id: 'e3', state: 'SIGNED', trackName: 'Vorsitz', snapshotId: '0192f0c4-0000-7000-8000-0000000000f1' }),
      ]),
    })
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText(text['handover.state.preparing']!)).toBeTruthy()
    expect(screen.getByText(text['handover.state.handoff']!)).toBeTruthy()
    expect(screen.getByText(text['handover.state.signed']!)).toBeTruthy()
    expect(screen.getByText('Schriftführung')).toBeTruthy()
  })

  it('each event links to its page; a signed one to its sealed snapshot as well', () => {
    render(TermOverview, { screen: screenData([ev({ id: 'e1' }), ev({ id: 'e3', state: 'SIGNED', snapshotId: 'snap-9' })]) })
    const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'))
    expect(hrefs).toContain('/handover/events/e1')
    expect(hrefs).toContain('/handover/events/e3')
    expect(hrefs).toContain('/handover/snapshots/snap-9')
  })

  it('is a view only: a form that reads the period (GET) and nothing that writes', () => {
    const { container } = render(TermOverview, { screen: screenData([ev()]) })
    const form = container.querySelector('form')!
    expect(form.getAttribute('method')?.toLowerCase()).toBe('get')
    expect((container.querySelector('input[name=from]') as HTMLInputElement).value).toBe('2027-01-01')
    expect((container.querySelector('input[name=to]') as HTMLInputElement).value).toBe('2027-12-31')
    expect(container.querySelectorAll('form')).toHaveLength(1)
    expect(container.querySelector('textarea')).toBeNull()
  })

  it('an empty period says so; a bad period says it is shown without a filter', () => {
    render(TermOverview, { screen: screenData([]) })
    expect(screen.getByText(text['handover.term.empty']!)).toBeTruthy()
    cleanup()
    render(TermOverview, { screen: screenData([ev()], { badRange: true, from: '', to: '' }) })
    expect(screen.getByRole('status').textContent).toBe(text['handover.term.badRange'])
  })

  it('an event without a successor or a term end still reads', () => {
    render(TermOverview, { screen: screenData([ev({ incomingName: null, termEnd: null })]) })
    expect(screen.getByText(text['handover.event.noIncoming']!)).toBeTruthy()
    expect(screen.getByText(new RegExp(text['handover.common.noDate']!))).toBeTruthy()
  })

  it('the fields have a 16 px font and the controls are touch targets', () => {
    const { container } = render(TermOverview, { screen: screenData([ev()]) })
    expect(phoneRuleViolations(container, source)).toEqual([])
  })
})
