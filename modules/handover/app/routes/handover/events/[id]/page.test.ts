import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import { eventView, signatory } from '$lib/server/handover/screen.testkit'

vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }) }))

import Page from './+page.svelte'

const text = de as Record<string, string>
const SNAP = '0192f0c4-0000-7000-8000-0000000000f1'

const screenData = (over: Record<string, unknown> = {}, event = {}) => ({
  event: eventView(event),
  track: { id: 't1', name: 'Finanzreferat' },
  labels: {},
  people: { alice: 'Alice Example', bob: 'Bob Example' },
  viewerId: 'alice',
  admin: false,
  canEdit: true,
  canAsk: false,
  canAnswer: true,
  mySignatoryId: null as string | null,
  canSign: false,
  vacant: false,
  nextState: null as 'READY' | 'HANDOFF' | null,
  ...over,
})
const data = (over: Record<string, unknown> = {}, event = {}) => screenData(over, event) as never

afterEach(cleanup)

describe('event page', () => {
  it('shows the track, the state and who hands over to whom', () => {
    render(Page, { data: data({}, { state: 'READY' }) })
    expect(screen.getByRole('heading', { level: 1, name: text['handover.event.title']!.replace('{track}', 'Finanzreferat') })).toBeTruthy()
    expect(screen.getByText(text['handover.state.ready']!)).toBeTruthy()
    expect(screen.getAllByText(/Alice Example/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Bob Example/).length).toBeGreaterThan(0)
  })

  it('an editor gets the transition to the next state as a form that posts the state', () => {
    const { container } = render(Page, { data: data({ nextState: 'READY' }, { state: 'PREPARING' }) })
    const form = container.querySelector('form[action="?/transition"]')!
    expect((form.querySelector('input[name=to]') as HTMLInputElement).value).toBe('READY')
    expect(screen.getByRole('button', { name: text['handover.event.transition.READY']! })).toBeTruthy()
  })

  it('a person who may not edit has no transition', () => {
    const { container } = render(Page, { data: data({ canEdit: false, nextState: 'READY' }, { state: 'PREPARING' }) })
    expect(container.querySelector('form[action="?/transition"]')).toBeNull()
    expect(screen.getByText(text['handover.event.readOnly']!)).toBeTruthy()
  })

  it('the gate lists what is missing, with a gap action for an editor', () => {
    const SECTION = '0192f0c4-0000-7000-8000-0000000000b1'
    render(Page, {
      data: data({ labels: { [SECTION]: 'Ansprechpersonen' } }, { state: 'PREPARING', gate: { ok: false, items: [{ id: SECTION, kind: 'section', state: 'open', required: true }] } }),
    })
    expect(screen.getByText('Ansprechpersonen')).toBeTruthy()
    expect(screen.getByRole('button', { name: text['handover.gate.recordGap']! })).toBeTruthy()
  })

  it('a non-signatory sees no sign button; the signatory whose turn it is does', () => {
    render(Page, { data: data({ mySignatoryId: null, canSign: false }) })
    expect(screen.queryByRole('button', { name: text['handover.event.signatories.sign']! })).toBeNull()
    cleanup()
    render(Page, { data: data({ mySignatoryId: '0192f0c4-0000-7000-8000-0000000000c1', canSign: true }) })
    expect(screen.getByRole('button', { name: text['handover.event.signatories.sign']! })).toBeTruthy()
  })

  it('a sign refusal from the action is shown under the sign button, as a message', () => {
    render(Page, { data: data({ mySignatoryId: '0192f0c4-0000-7000-8000-0000000000c1', canSign: true }), form: { action: 'sign', error: 'capacity_required' } as never })
    expect(screen.getAllByRole('alert').some((a) => a.textContent === text['handover.error.capacity_required'])).toBe(true)
  })

  it('snapshotPending shows the finish action, which posts to the finish action', () => {
    const { container } = render(Page, { data: data({ canEdit: false }, { state: 'HANDOFF', frozen: true, snapshotPending: true }) })
    expect(screen.getByText(text['handover.event.finish.hint']!)).toBeTruthy()
    expect(container.querySelector('form[action="?/finish"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: text['handover.event.finish.action']! })).toBeTruthy()
  })

  it('no finish action when nothing is pending', () => {
    const { container } = render(Page, { data: data() })
    expect(container.querySelector('form[action="?/finish"]')).toBeNull()
  })

  it('SIGNED shows the link to the snapshot and no editing control at all', () => {
    const { container } = render(Page, {
      data: data(
        { canEdit: false, canAsk: false, canAnswer: false, admin: false },
        { state: 'SIGNED', frozen: true, snapshotId: SNAP, signedAt: '2027-03-31T10:20:00.000Z', signatories: [signatory({ signedAt: '2027-03-31T10:15:00.000Z', capacity: 'Referentin' })] },
      ),
    })
    expect(screen.getByRole('link', { name: text['handover.event.openSnapshot']! }).getAttribute('href')).toBe(`/handover/snapshots/${SNAP}`)
    expect(screen.getByText(text['handover.event.signedNotice']!)).toBeTruthy()
    expect(container.querySelector('form, textarea, input, select, button')).toBeNull()
  })

  it('an admin is told about a vacant signatory with the replacement link, also on a HANDOFF with one signature', () => {
    render(Page, {
      data: data(
        { admin: true, vacant: true },
        {
          state: 'HANDOFF',
          signatories: [signatory({ signedAt: '2027-03-31T10:15:00.000Z', capacity: 'x' }), signatory({ id: 'c2', partyKind: 'incoming', userId: 'erased-0123456789abcdef', displayName: '[erased]' })],
        },
      ),
    })
    expect(screen.getByText(text['handover.event.signatories.erasedAdmin']!)).toBeTruthy()
    expect(screen.getByRole('link', { name: text['handover.event.signatories.replace']! })).toBeTruthy()
  })

  it('steps, questions and contributions have their place on the page', () => {
    render(Page, {
      data: data(
        {},
        {
          state: 'READY',
          steps: [{ moduleId: 'board', stepId: 's', key: 'board:s', required: true, completedAt: null, completedBy: null }],
          questions: [{ id: 'q1', askedBy: 'bob', question: 'Wo?', answeredBy: null, answer: null, createdAt: '2027-03-01T10:00:00.000Z', answeredAt: null }],
          contributions: [{ moduleId: 'board', sectionType: 'open_cards', status: 'ok', payload: { items: [], totalCount: 0, truncated: false, link: null }, fetchedAt: '2027-03-01T10:00:00.000Z' }],
        },
      ),
    })
    expect(screen.getByRole('heading', { name: text['handover.event.steps.heading']! })).toBeTruthy()
    expect(screen.getByRole('heading', { name: text['handover.event.questions.heading']! })).toBeTruthy()
    expect(screen.getByRole('heading', { name: text['handover.event.contributions.heading']! })).toBeTruthy()
  })

  it('every page carries its title', async () => {
    const source = (await import('./+page.svelte?raw')).default
    expect(source).toMatch(/<PageTitle[\s/>]/)
  })
})
