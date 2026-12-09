import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import { phoneRuleViolations } from '$lib/components/handover/phone-rules'
import { EVENT, eventView, signatory } from '$lib/server/handover/screen.testkit'
import pickerSource from '$lib/components/handover/SignatoryPicker.svelte?raw'

vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }) }))

import Page from './+page.svelte'
import pageSource from './+page.svelte?raw'

const text = de as Record<string, string>
const members = [
  { userId: 'alice', name: 'Alice Example', unitIds: ['u1'] },
  { userId: 'bob', name: 'Bob Example', unitIds: ['u1'] },
]
const others = [{ userId: 'carla', name: 'Carla Example', unitIds: ['u2'] }]

const data = (over: Record<string, unknown> = {}, event = {}) =>
  ({
    event: eventView({ state: 'READY', ...event }),
    track: { id: 't1', name: 'Finanzreferat', countersignRequired: false },
    members,
    others,
    unitIds: ['u1'],
    locked: false,
    frozen: false,
    ...over,
  }) as never

afterEach(cleanup)

const picker = (name: string) => document.querySelector(`select[name=${name}], input[type=hidden][name=${name}]`) as HTMLSelectElement | HTMLInputElement | null

describe('designate page', () => {
  it('posts the four roles to the designate action with the current people preselected', () => {
    const { container } = render(Page, { data: data() })
    expect(container.querySelector('form[action="?/designate"]')).not.toBeNull()
    expect((picker('outgoing') as HTMLSelectElement).value).toBe('alice')
    expect((picker('incoming') as HTMLSelectElement).value).toBe('bob')
    expect(screen.getByRole('button', { name: text['handover.event.designate.save']! })).toBeTruthy()
  })

  it('the witness path: clearing the successor shows the witness picker and the no-successor confirmation; naming a successor hides them', async () => {
    render(Page, { data: data() })
    expect(picker('witness')).toBeNull()
    expect(screen.queryByLabelText(text['handover.event.designate.noSuccessor']!)).toBeNull()
    await fireEvent.change(picker('incoming') as HTMLSelectElement, { target: { value: '' } })
    expect(picker('witness')).not.toBeNull()
    const confirm = screen.getByLabelText(text['handover.event.designate.noSuccessor']!) as HTMLInputElement
    expect(confirm.type).toBe('checkbox')
    expect(confirm.name).toBe('noSuccessor')
    expect(screen.getByText(text['handover.event.designate.noSuccessorHelp']!)).toBeTruthy()
    await fireEvent.change(picker('incoming') as HTMLSelectElement, { target: { value: 'bob' } })
    expect(picker('witness')).toBeNull()
  })

  it('an event that already has the witness path starts on it, with the confirmation checked', () => {
    render(Page, {
      data: data(
        {},
        {
          incomingUserId: null,
          signatories: [signatory(), signatory({ id: 'c3', partyKind: 'witness', userId: 'carla', displayName: 'Carla Example' })],
          gaps: [{ id: 'g1', sectionId: null, stepKey: null, code: 'no_successor', note: null, createdBy: 'root', createdAt: '2027-03-01T00:00:00.000Z' }],
        },
      ),
    })
    expect((picker('witness') as HTMLSelectElement).value).toBe('carla')
    expect((screen.getByLabelText(text['handover.event.designate.noSuccessor']!) as HTMLInputElement).checked).toBe(true)
  })

  it('a track that asks for a countersignature has the picker for it', () => {
    render(Page, { data: data({ track: { id: 't1', name: 'Vorstand', countersignRequired: true } }) })
    expect(picker('countersign')).not.toBeNull()
    cleanup()
    render(Page, { data: data() })
    expect(picker('countersign')).toBeNull()
  })

  it('a locked designation says so, has no save button and sends every row as it is', () => {
    render(Page, { data: data({ locked: true }, { state: 'HANDOFF' }) })
    expect(screen.getByText(text['handover.event.designate.locked']!)).toBeTruthy()
    expect(screen.queryByRole('button', { name: text['handover.event.designate.save']! })).toBeNull()
    expect((document.querySelector('select[name=outgoing]') as HTMLSelectElement | null)).toBeNull()
    expect((picker('outgoing') as HTMLInputElement).value).toBe('alice')
    expect((picker('incoming') as HTMLInputElement).value).toBe('bob')
  })

  it('after a signature only the row of an erased person can be changed: the others are sent as they are', () => {
    render(Page, {
      data: data(
        {},
        {
          state: 'HANDOFF',
          incomingUserId: 'erased-0123456789abcdef',
          signatories: [signatory({ signedAt: '2027-03-31T10:00:00.000Z', capacity: 'x' }), signatory({ id: 'c2', partyKind: 'incoming', userId: 'erased-0123456789abcdef', displayName: '[erased]' })],
        },
      ),
    })
    expect((picker('outgoing') as HTMLInputElement).type).toBe('hidden')
    expect((picker('outgoing') as HTMLInputElement).value).toBe('alice')
    expect((picker('incoming') as HTMLSelectElement).tagName).toBe('SELECT')
    expect(screen.getByRole('button', { name: text['handover.event.designate.save']! })).toBeTruthy()
  })

  it('after a signature, clearing an erased successor opens the witness row: a witness may take the vacant slot', async () => {
    render(Page, {
      data: data(
        {},
        {
          state: 'HANDOFF',
          incomingUserId: 'erased-0123456789abcdef',
          signatories: [signatory({ signedAt: '2027-03-31T10:00:00.000Z', capacity: 'x' }), signatory({ id: 'c2', partyKind: 'incoming', userId: 'erased-0123456789abcdef', displayName: '[erased]' })],
        },
      ),
    })
    await fireEvent.change(picker('incoming') as HTMLSelectElement, { target: { value: '' } })
    const witness = picker('witness') as HTMLSelectElement
    expect(witness.tagName).toBe('SELECT')
    expect(witness.disabled).toBe(false)
    expect(screen.getByLabelText(text['handover.event.designate.noSuccessor']!)).toBeTruthy()
    expect((picker('outgoing') as HTMLInputElement).type).toBe('hidden')
  })

  it('after a signature with a living successor the witness row stays closed', async () => {
    render(Page, { data: data({}, { state: 'HANDOFF', signatories: [signatory({ signedAt: '2027-03-31T10:00:00.000Z', capacity: 'x' }), signatory({ id: 'c2', partyKind: 'incoming', userId: 'bob' })] }) })
    await fireEvent.change(picker('incoming') as HTMLSelectElement, { target: { value: '' } }).catch(() => undefined)
    expect((picker('incoming') as HTMLInputElement).type).toBe('hidden')
  })

  it('shows a refusal of the action as its message', () => {
    render(Page, { data: data(), form: { action: 'designate', error: 'no_successor_required' } as never })
    expect(screen.getByRole('alert').textContent).toBe(text['handover.error.no_successor_required'])
  })

  it('links back to the event and carries a page title', () => {
    render(Page, { data: data() })
    expect(screen.getByRole('link', { name: text['handover.event.designate.back']! }).getAttribute('href')).toBe(`/handover/events/${EVENT}`)
    expect(pageSource).toMatch(/<PageTitle[\s/>]/)
  })

  it('every control meets the phone rules: touch targets and 16 px fields', async () => {
    const { container } = render(Page, { data: data() })
    await fireEvent.change(picker('incoming') as HTMLSelectElement, { target: { value: '' } })
    expect(phoneRuleViolations(container, [pageSource, pickerSource])).toEqual([])
  })
})
