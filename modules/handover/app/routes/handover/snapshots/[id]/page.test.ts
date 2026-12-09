import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import Page from './+page.svelte'
import pageSource from './+page.svelte?raw'

const text = de as Record<string, string>
const SNAP = '0192f0c4-0000-7000-8000-0000000000f1'
const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'

const data = (document: unknown, over: Record<string, unknown> = {}) =>
  ({
    snapshot: { id: SNAP, eventId: EVENT, contentHash: 'abc123', auditLogId: '7', auditRowHash: 'r', finalizedAt: null, createdAt: '2027-03-31T10:00:00.000Z', document, redactedPaths: [] as string[], verification: { ok: true, badPaths: [] } },
    verified: true,
    ...over,
  }) as never

const doc = {
  v: 1,
  frozenAt: '2027-03-31T10:00:00.000Z',
  track: { id: 't', key: 'k', name: 'Finanzreferat' },
  event: { id: 'e', outgoingUserId: 'alice', incomingUserId: null, termEnd: '2027-03-31', createdAt: '2027-03-01T10:00:00.000Z' },
  sections: [{ id: 's', sectionType: 'contacts', sourceKind: 'guided', moduleId: null, title: 'Ansprechpersonen', body: 'Frau Muster', required: true, sortOrder: 1 }],
  signatories: [],
  gaps: [],
  steps: [],
  contributions: [],
  questions: [],
  retention: { rowId: 'RC-HND-TRACK', snapshotRowId: 'RC-HND-SNAP', years: 2, anchor: 'term_end', anchorDate: '2027-03-31', retainUntil: '2029-03-31' },
}

afterEach(cleanup)

describe('snapshot page', () => {
  it('is read-only: the document, the PDF link and no form, no field and no button', () => {
    const { container } = render(Page, { data: data(doc) })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Finanzreferat')
    expect(screen.getByText('Frau Muster')).toBeTruthy()
    expect(screen.getByRole('link', { name: text['handover.snapshot.pdf']! }).getAttribute('href')).toBe(`/handover/snapshots/${SNAP}/pdf`)
    expect(container.querySelector('form, textarea, input, select, button')).toBeNull()
  })

  it('links back to its event', () => {
    render(Page, { data: data(doc) })
    expect(screen.getByRole('link', { name: text['handover.snapshot.back']! }).getAttribute('href')).toBe(`/handover/events/${EVENT}`)
  })

  it('a document that is no document is said to be unreadable, with the page still standing', () => {
    render(Page, { data: data(null) })
    expect(screen.getByRole('alert').textContent).toBe(text['handover.snapshot.unreadable'])
  })

  it('carries a page title', () => {
    expect(pageSource).toMatch(/<PageTitle[\s/>]/)
  })
})
