import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import { phoneRuleViolations } from '$lib/components/handover/phone-rules'
import pickerSource from '$lib/components/handover/SignatoryPicker.svelte?raw'

vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }) }))

import Page from './+page.svelte'
import pageSource from './+page.svelte?raw'

const text = de as Record<string, string>
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'

const data = (over: Record<string, unknown> = {}) =>
  ({
    proposals: [
      { trackId: TRACK, trackName: 'Finanzreferat', outgoing: { userId: 'alice', name: 'Alice Example' }, incoming: { userId: 'bob', name: 'Bob Example' }, termEnd: '2027-03-31' },
      { trackId: TRACK, trackName: 'Finanzreferat', outgoing: { userId: 'carla', name: 'Carla Example' }, incoming: null, termEnd: '2027-04-30' },
    ],
    tracks: [{ id: TRACK, name: 'Finanzreferat', unitIds: ['u1'] }],
    people: [
      { userId: 'alice', name: 'Alice Example', unitIds: ['u1'] },
      { userId: 'bob', name: 'Bob Example', unitIds: ['u1'] },
      { userId: 'dora', name: 'Dora Example', unitIds: ['u2'] },
    ],
    ...over,
  }) as never

afterEach(cleanup)

describe('start page', () => {
  it('offers each proposal as a form that posts its facts to the create action', () => {
    const { container } = render(Page, { data: data() })
    const forms = [...container.querySelectorAll('form[action="?/create"]')].filter((f) => f.querySelector('input[name=outgoingUserId][type=hidden]'))
    expect(forms).toHaveLength(2)
    const first = forms[0]!
    expect((first.querySelector('input[name=trackId]') as HTMLInputElement).value).toBe(TRACK)
    expect((first.querySelector('input[name=outgoingUserId]') as HTMLInputElement).value).toBe('alice')
    expect((first.querySelector('input[name=incomingUserId]') as HTMLInputElement).value).toBe('bob')
    expect((first.querySelector('input[name=termEnd]') as HTMLInputElement).value).toBe('2027-03-31')
    expect(screen.getAllByRole('button', { name: text['handover.event.new.fromProposal']! })).toHaveLength(2)
  })

  it('a proposal without a successor posts no incoming person and says there is none yet', () => {
    const { container } = render(Page, { data: data() })
    const second = [...container.querySelectorAll('form[action="?/create"]')].filter((f) => f.querySelector('input[name=outgoingUserId][type=hidden]'))[1]!
    expect(second.querySelector('input[name=incomingUserId]')).toBeNull()
    expect(screen.getByText(text['handover.event.new.proposalNoIncoming']!)).toBeTruthy()
  })

  it('proposals that could not be read are said so, and the manual form is still there', () => {
    render(Page, { data: data({ proposals: [], proposalsUnavailable: true }) })
    expect(screen.getByRole('status').textContent).toBe(text['handover.event.proposals.unavailable'])
    expect(screen.getByRole('button', { name: text['handover.event.new.create']! })).toBeTruthy()
  })

  it('no proposals says so', () => {
    render(Page, { data: data({ proposals: [] }) })
    expect(screen.getByText(text['handover.event.new.proposalsEmpty']!)).toBeTruthy()
  })

  it('the manual form has the track, the outgoing person, an optional successor and the end of the term', () => {
    render(Page, { data: data() })
    expect((screen.getByLabelText(text['handover.event.new.track']!) as HTMLSelectElement).required).toBe(true)
    expect(screen.getByLabelText(text['handover.event.new.outgoing']!)).toBeTruthy()
    const incoming = screen.getByLabelText(text['handover.event.new.incoming']!) as HTMLSelectElement
    expect(incoming.required).toBe(false)
    expect(incoming.options[0]!.value).toBe('')
    expect((screen.getByLabelText(text['handover.event.new.termEnd']!) as HTMLInputElement).required).toBe(false)
    expect(screen.getByRole('button', { name: text['handover.event.new.create']! })).toBeTruthy()
  })

  it('choosing a track puts the members of its units first in the pickers and everybody else after them', async () => {
    const { container } = render(Page, { data: data() })
    await fireEvent.change(screen.getByLabelText(text['handover.event.new.track']!), { target: { value: TRACK } })
    const outgoing = container.querySelector('select[name=outgoingUserId]') as HTMLSelectElement
    const [membersGroup, othersGroup] = [...outgoing.querySelectorAll('optgroup')]
    expect([...membersGroup!.querySelectorAll('option')].map((o) => o.value)).toEqual(['alice', 'bob'])
    expect([...othersGroup!.querySelectorAll('option')].map((o) => o.value)).toEqual(['dora'])
  })

  it('without any track it says to create one first and has no manual form', () => {
    const { container } = render(Page, { data: data({ tracks: [], proposals: [] }) })
    expect(screen.getByText(text['handover.event.new.noTracks']!)).toBeTruthy()
    expect(container.querySelector('select[name=trackId]')).toBeNull()
  })

  it('shows a refusal of the create action as its message', () => {
    render(Page, { data: data(), form: { action: 'create', error: 'same_person' } as never })
    expect(screen.getByRole('alert').textContent).toBe(text['handover.error.same_person'])
  })

  it('carries a page title and meets the phone rules', () => {
    const { container } = render(Page, { data: data() })
    expect(pageSource).toMatch(/<PageTitle[\s/>]/)
    expect(phoneRuleViolations(container, [pageSource, pickerSource])).toEqual([])
  })
})
