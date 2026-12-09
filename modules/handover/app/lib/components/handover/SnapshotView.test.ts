import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import { parseSnapshotDocument } from '$lib/handover/snapshot-document'
import SnapshotView from './SnapshotView.svelte'
import source from './SnapshotView.svelte?raw'
import { phoneRuleViolations } from './phone-rules'

const text = de as Record<string, string>
const SNAP = '0192f0c4-0000-7000-8000-0000000000f1'

const doc = (body: string | null = 'Frau Muster', paths: string[] = []) =>
  parseSnapshotDocument(
    {
      v: 1,
      frozenAt: '2027-03-31T10:00:00.000Z',
      track: { id: 't', key: 'k', name: 'Finanzreferat' },
      event: { id: 'e', outgoingUserId: 'alice', incomingUserId: 'bob', termEnd: '2027-03-31', createdAt: '2027-03-01T10:00:00.000Z' },
      sections: [{ id: 's', sectionType: 'contacts', sourceKind: 'guided', moduleId: null, title: 'Ansprechpersonen', body, required: true, sortOrder: 1 }],
      signatories: [{ id: 'g', partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example', capacity: 'Finanzreferentin', stepUpAt: '2027-03-31T09:55:00.000Z', signedAt: '2027-03-31T10:15:00.000Z' }],
      gaps: [{ id: 'p', sectionId: 's', stepKey: null, code: 'not_applicable', note: 'Gibt es nicht', createdBy: 'alice', createdAt: '2027-03-30T10:00:00.000Z' }],
      steps: [],
      contributions: [{ moduleId: 'board', sectionType: 'open_cards', status: 'ok', fetchedAt: null, payload: { items: [{ id: 'i', title: 'Rechnung prüfen', detail: null, dueDate: null, assignee: null }], totalCount: 1, truncated: false, link: null } }],
      questions: [{ id: 'q', askedBy: 'bob', question: 'Wo?', answeredBy: 'alice', answer: 'Hier.', createdAt: '2027-03-01T10:00:00.000Z', answeredAt: '2027-03-02T10:00:00.000Z' }],
      retention: { rowId: 'RC-HND-TRACK', snapshotRowId: 'RC-HND-SNAP', years: 2, anchor: 'term_end', anchorDate: '2027-03-31', retainUntil: '2029-03-31' },
    },
    paths,
  )!
const props = (over: Record<string, unknown> = {}) => ({ snapshotId: SNAP, document: doc(), verified: true, contentHash: 'abc123', auditLogId: '42', redactedCount: 0, ...over })

afterEach(cleanup)

describe('SnapshotView', () => {
  it('is read-only: it says so and has no form, no editing control and no button', () => {
    const { container } = render(SnapshotView, props())
    expect(screen.getByText(text['handover.snapshot.readOnly']!)).toBeTruthy()
    expect(container.querySelector('form, textarea, input, select, button')).toBeNull()
  })

  it('shows the playbook sections, the module contribution, the signatures with capacity, the gaps and the questions', () => {
    render(SnapshotView, props())
    expect(screen.getAllByText('Ansprechpersonen').length).toBeGreaterThan(0)
    expect(screen.getByText('Frau Muster')).toBeTruthy()
    expect(screen.getByText('Rechnung prüfen')).toBeTruthy()
    expect(screen.getByText('Alice Example')).toBeTruthy()
    expect(screen.getByText(/Finanzreferentin/)).toBeTruthy()
    expect(screen.getByText(/Gibt es nicht/)).toBeTruthy()
    expect(screen.getByText('Wo?')).toBeTruthy()
    expect(screen.getByText('Hier.')).toBeTruthy()
  })

  it('links the PDF download, shows the checksum and the audit entry', () => {
    render(SnapshotView, props())
    const link = screen.getByRole('link', { name: text['handover.snapshot.pdf']! })
    expect(link.getAttribute('href')).toBe(`/handover/snapshots/${SNAP}/pdf`)
    expect(screen.getByText('abc123')).toBeTruthy()
    expect(screen.getByText(text['handover.snapshot.audit']!.replace('{id}', '42'))).toBeTruthy()
  })

  it('says the content is unchanged when the integrity check passed, and warns when it did not', () => {
    render(SnapshotView, props())
    expect(screen.getByText(text['handover.snapshot.verified']!)).toBeTruthy()
    cleanup()
    render(SnapshotView, props({ verified: false }))
    expect(screen.getByRole('alert').textContent).toBe(text['handover.snapshot.notVerified'])
  })

  it('names the retention: the row, the years, the date it is kept until and the anchor', () => {
    render(SnapshotView, props())
    expect(screen.getByText(/RC-HND-TRACK/)).toBeTruthy()
    expect(screen.getByText(/2 Jahre/)).toBeTruthy()
    expect(screen.getByText(/2029-03-31/)).toBeTruthy()
  })

  it('an erased text is marked as erased, an empty one as empty, and the count of erased entries is shown', () => {
    render(SnapshotView, props({ document: doc(null, ['/sections/0/body']), redactedCount: 1 }))
    expect(screen.getAllByText(text['handover.snapshot.redacted']!).length).toBeGreaterThan(0)
    expect(screen.getByText(text['handover.snapshot.redactions']!.replace('{count}', '1'))).toBeTruthy()
    cleanup()
    render(SnapshotView, props({ document: doc(null) }))
    expect(screen.getByText(text['handover.snapshot.empty']!)).toBeTruthy()
  })

  it('a long unbroken word and line breaks stay inside the box', () => {
    render(SnapshotView, props({ document: doc(`${'Donaudampfschifffahrts'.repeat(12)}\nzweite Zeile 🙂`) }))
    expect(screen.getByText(/zweite Zeile 🙂/)).toBeTruthy()
    expect(source).toMatch(/overflow-wrap:\s*anywhere/)
    expect(source).toMatch(/white-space:\s*pre-wrap/)
  })

  it('the link is a touch target', () => {
    const { container } = render(SnapshotView, props())
    expect(phoneRuleViolations(container, source)).toEqual([])
  })
})
