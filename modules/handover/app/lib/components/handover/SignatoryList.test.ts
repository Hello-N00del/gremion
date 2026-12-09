import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import SignatoryList from './SignatoryList.svelte'

vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }) }))

const text = de as Record<string, string>
const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
const sig = (over: Record<string, unknown> = {}) => ({ id: 's1', partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example', capacity: null, stepUpAt: null, signedAt: null, ...over }) as never
const base = { eventId: EVENT, state: 'HANDOFF', frozen: false, mySignatoryId: null as string | null, vacant: false, admin: false }

afterEach(cleanup)

describe('SignatoryList', () => {
  it('lists each person with the role they sign in and whether they signed', () => {
    render(SignatoryList, {
      ...base,
      signatories: [sig({ signedAt: '2027-03-31T10:15:00.000Z', capacity: 'Finanzreferentin' }), sig({ id: 's2', partyKind: 'incoming', userId: 'bob', displayName: 'Bob Example' })],
    })
    expect(screen.getByText('Alice Example')).toBeTruthy()
    expect(screen.getByText(text['handover.party.outgoing']!)).toBeTruthy()
    expect(screen.getByText(/31\. März 2027|31 March 2027|31\.03\.2027/)).toBeTruthy()
    expect(screen.getByText(/Finanzreferentin/)).toBeTruthy()
    expect(screen.getByText('Bob Example')).toBeTruthy()
    expect(screen.getByText(text['handover.event.signatories.unsigned']!)).toBeTruthy()
  })

  it('a person who is no signatory sees no sign button', () => {
    render(SignatoryList, { ...base, signatories: [sig()] })
    expect(screen.queryByRole('button', { name: text['handover.event.signatories.sign']! })).toBeNull()
  })

  it('a signatory whose turn it is gets the sign button under their own row only', () => {
    const { container } = render(SignatoryList, { ...base, signatories: [sig(), sig({ id: 's2', partyKind: 'incoming', userId: 'bob', displayName: 'Bob Example' })], mySignatoryId: 's2' })
    expect(screen.getAllByRole('button', { name: text['handover.event.signatories.sign']! })).toHaveLength(1)
    expect((container.querySelector('input[name=signatoryId]') as HTMLInputElement).value).toBe('s2')
    expect(container.querySelectorAll('li')[1]!.querySelector('form')).not.toBeNull()
    expect(container.querySelectorAll('li')[0]!.querySelector('form')).toBeNull()
  })

  it('an erased person is marked as erased on their row', () => {
    render(SignatoryList, { ...base, signatories: [sig({ userId: 'erased-0123456789abcdef', displayName: '[erased]' })] })
    expect(screen.getByText(text['handover.event.signatories.erased']!)).toBeTruthy()
  })

  it('the admin is told about a vacant signatory and offered the replacement, also after someone has signed', () => {
    render(SignatoryList, {
      ...base,
      admin: true,
      vacant: true,
      signatories: [sig({ signedAt: '2027-03-31T10:15:00.000Z', capacity: 'x' }), sig({ id: 's2', partyKind: 'incoming', userId: 'erased-0123456789abcdef', displayName: '[erased]' })],
    })
    expect(screen.getByText(text['handover.event.signatories.erasedAdmin']!)).toBeTruthy()
    const link = screen.getByRole('link', { name: text['handover.event.signatories.replace']! })
    expect(link.getAttribute('href')).toBe(`/handover/events/${EVENT}/signatories`)
  })

  it('a vacant signatory is not the business of somebody who is no admin: no replacement link', () => {
    render(SignatoryList, { ...base, vacant: true, signatories: [sig({ userId: 'erased-0123456789abcdef' })] })
    expect(screen.queryByRole('link', { name: text['handover.event.signatories.replace']! })).toBeNull()
    expect(screen.queryByText(text['handover.event.signatories.erasedAdmin']!)).toBeNull()
  })

  it('the admin may set the signatories while the event is open and not frozen, and not after SIGNED', () => {
    render(SignatoryList, { ...base, admin: true, signatories: [sig()] })
    expect(screen.getByRole('link', { name: text['handover.event.changeSignatories']! })).toBeTruthy()
    cleanup()
    render(SignatoryList, { ...base, admin: true, state: 'SIGNED', signatories: [sig()] })
    expect(screen.queryByRole('link', { name: text['handover.event.changeSignatories']! })).toBeNull()
  })

  it('names the empty list', () => {
    render(SignatoryList, { ...base, signatories: [] })
    expect(screen.getByText(text['handover.event.signatories.none']!)).toBeTruthy()
  })
})
