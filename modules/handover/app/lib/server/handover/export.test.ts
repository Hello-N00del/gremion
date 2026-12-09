// @vitest-environment node
// What the app can check of a sealed snapshot, and the Markdown export of its document.
//
// The commitments and the salts of a snapshot stay in the leaf (it checks them against the content hash on every read and
// answers `verification`). verifyIntegrity is the app's reading of that answer together with the document it came with:
// the checksum verdict must be clean, and every redaction must be a text that is really gone.
import { describe, expect, it } from 'vitest'
import de from '$lib/i18n/messages/de.json'
import { parseSnapshotDocument } from '$lib/handover/snapshot-document'
import { PDF_LABEL_PREFIXES } from './pdf'
import { snapshotToMarkdown, verifyIntegrity } from './export'

const catalogue = de as Record<string, string>
const labels: Record<string, string> = Object.fromEntries(Object.entries(catalogue).filter(([k]) => PDF_LABEL_PREFIXES.some((p) => k.startsWith(p))))

const document = (body: string | null = 'Frau Muster, alice@example.org') => ({
  v: 1,
  frozenAt: '2027-03-31T10:00:00.000Z',
  track: { id: 't1', key: 'finanzreferat', name: 'Finanzreferat' },
  event: { id: 'e1', outgoingUserId: 'alice', incomingUserId: 'bob', termEnd: '2027-03-31', createdAt: '2027-03-01T10:00:00.000Z' },
  sections: [{ id: 's1', sectionType: 'contacts', sourceKind: 'guided', moduleId: null, title: 'Ansprechpersonen', body, required: true, sortOrder: 10 }],
  signatories: [{ id: 'g1', partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example', capacity: 'Finanzreferentin', stepUpAt: '2027-03-31T09:55:00.000Z', signedAt: '2027-03-31T10:15:00.000Z' }],
  gaps: [],
  steps: [],
  contributions: [],
  questions: [],
  retention: { rowId: 'RC-HND-TRACK', snapshotRowId: 'RC-HND-SNAP', years: 2, anchor: 'term_end', anchorDate: '2027-03-31', retainUntil: '2029-03-31' },
})

const view = (over: Record<string, unknown> = {}) => ({
  document: document(),
  redactions: [] as { path: string; reason: string; actor: string; createdAt: string }[],
  verification: { ok: true, badPaths: [] as string[] },
  ...over,
})

describe('verifyIntegrity', () => {
  it('is true for the data as it was stored', () => {
    expect(verifyIntegrity(view())).toBe(true)
  })

  it('is false when the leaf found a text that no longer matches its commitment (one changed character)', () => {
    expect(verifyIntegrity(view({ document: document('Frau Muster, alice@example.ord'), verification: { ok: false, badPaths: ['/sections/0/body'] } }))).toBe(false)
  })

  it('is false when the structure no longer matches the content hash (ok false without a path)', () => {
    expect(verifyIntegrity(view({ verification: { ok: false, badPaths: [] } }))).toBe(false)
  })

  it('is false when the verdict says ok but names a bad path', () => {
    expect(verifyIntegrity(view({ verification: { ok: true, badPaths: ['/x'] } }))).toBe(false)
  })

  it('is true after a redaction whose path is listed and whose text is gone', () => {
    const r = { path: '/sections/0/body', reason: 'erasure_request', actor: 'admin', createdAt: '2027-05-01T00:00:00.000Z' }
    expect(verifyIntegrity(view({ document: document(null), redactions: [r] }))).toBe(true)
  })

  it('is false when a redaction is listed but the text is still in the document', () => {
    const r = { path: '/sections/0/body', reason: 'erasure_request', actor: 'admin', createdAt: '2027-05-01T00:00:00.000Z' }
    expect(verifyIntegrity(view({ redactions: [r] }))).toBe(false)
  })

  it('is false when a redaction names a path that is not in the document', () => {
    const r = { path: '/sections/9/body', reason: 'erasure_request', actor: 'admin', createdAt: '2027-05-01T00:00:00.000Z' }
    expect(verifyIntegrity(view({ redactions: [r] }))).toBe(false)
  })

  it('is true when a redaction lies under a contribution whose content is withheld from this reader', () => {
    const r = { path: '/contributions/0/payload/items/0/title', reason: 'person_erasure', actor: 'root', createdAt: '2027-05-01T00:00:00.000Z' }
    const withheld = { ...document(), contributions: [{ moduleId: 'board', sectionType: 'open_cards', status: 'ok', fetchedAt: null, payload: { items: [], totalCount: 0, truncated: false, link: null, withheld: true } }] }
    expect(verifyIntegrity(view({ document: withheld, redactions: [r] }))).toBe(true)
  })

  it('a redaction under a contribution that is NOT withheld still has to resolve to a gone text', () => {
    const r = { path: '/contributions/0/payload/items/0/title', reason: 'person_erasure', actor: 'root', createdAt: '2027-05-01T00:00:00.000Z' }
    const open = { ...document(), contributions: [{ moduleId: 'board', sectionType: 'open_cards', status: 'ok', fetchedAt: null, payload: { items: [], totalCount: 0, truncated: false, link: null } }] }
    expect(verifyIntegrity(view({ document: open, redactions: [r] }))).toBe(false)
  })

  it('is false for an answer without a verdict', () => {
    expect(verifyIntegrity({ document: document(), redactions: [], verification: undefined as never })).toBe(false)
  })
})

describe('snapshotToMarkdown', () => {
  const md = (body: string | null = 'Text mit 🙂 und Übergabe') => snapshotToMarkdown(parseSnapshotDocument(document(body), body === null ? ['/sections/0/body'] : [])!, labels)

  it('has a title, the track, the section and the signature row, and keeps the characters as they are', () => {
    const out = md()
    expect(out).toMatch(/^# Übergabeprotokoll/)
    expect(out).toContain('Finanzreferat')
    expect(out).toContain('Ansprechpersonen')
    expect(out).toContain('Text mit 🙂 und Übergabe')
    expect(out).toContain('Alice Example (Abgebende Person) | ')
    expect(out).toContain('RC-HND-TRACK')
  })

  it('marks an erased text', () => {
    expect(md(null)).toContain(labels['handover.pdf.redacted']!)
  })

  it('does not let a text open a heading or a table of its own: the body is indented as text', () => {
    const out = md('# nicht als Überschrift\n| a | b |')
    expect(out).not.toMatch(/^# nicht/m)
    expect(out).toContain('    # nicht als Überschrift')
  })
})
