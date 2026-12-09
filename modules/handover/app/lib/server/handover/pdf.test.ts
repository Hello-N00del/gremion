// @vitest-environment node
// The sealed snapshot as a PDF (Review Focus 5: large and non-ASCII output). The layout is asserted on the lines the
// layout helper returns (pdf-lib compresses its streams, so a byte search would prove nothing); the file itself is
// asserted to be a real multi-page PDF.
import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import de from '$lib/i18n/messages/de.json'
import { parseSnapshotDocument, type SnapshotDocument } from '$lib/handover/snapshot-document'
import { PAGE, PDF_LABEL_PREFIXES, buildPdfLines, formatMoment, layoutPages, pdfSafe, renderSnapshotPdf, signatureRow, wrapText } from './pdf'

const catalogue = de as Record<string, string>
const labels: Record<string, string> = Object.fromEntries(Object.entries(catalogue).filter(([k]) => PDF_LABEL_PREFIXES.some((p) => k.startsWith(p))))

const LONG_WORD = 'Donaudampfschifffahrtsgesellschaftskapitaen'.repeat(5).slice(0, 200)

function doc(over: Record<string, unknown> = {}, redactedPaths: string[] = []): SnapshotDocument {
  const items = Array.from({ length: 500 }, (_, i) => ({
    id: `card-${i}`,
    title: `Aufgabe ${i}: Übergabe für Büro Größe`,
    detail: i === 3 ? LONG_WORD : 'Details',
    dueDate: '2027-04-01',
    assignee: 'alice',
  }))
  const raw = {
    v: 1,
    frozenAt: '2027-03-31T10:00:00.000Z',
    track: { id: 't1', key: 'finanzreferat', name: 'Finanzreferat Übergabe 🙂' },
    event: { id: 'e1', outgoingUserId: 'alice', incomingUserId: 'bob', termEnd: '2027-03-31', createdAt: '2027-03-01T10:00:00.000Z' },
    sections: [
      { id: 's1', sectionType: 'contacts', sourceKind: 'guided', moduleId: null, title: 'Ansprechpersonen', body: `Übergabe für Büro Größe 🙂 ${LONG_WORD}\nzweite Zeile`, required: true, sortOrder: 10 },
      { id: 's2', sectionType: 'open_threads', sourceKind: 'guided', moduleId: null, title: 'Offene Themen', body: null, required: false, sortOrder: 20 },
    ],
    signatories: [
      { id: 'g1', partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example', capacity: 'Finanzreferentin', stepUpAt: '2027-03-31T09:55:00.000Z', signedAt: '2027-03-31T10:15:00.000Z' },
      { id: 'g2', partyKind: 'incoming', userId: 'bob', displayName: 'Bob Example', capacity: 'Nachfolger im Amt', stepUpAt: '2027-03-31T09:56:00.000Z', signedAt: '2027-03-31T10:20:00.000Z' },
    ],
    gaps: [{ id: 'p1', sectionId: 's2', stepKey: null, code: 'not_applicable', note: 'Gibt es nicht', createdBy: 'alice', createdAt: '2027-03-30T10:00:00.000Z' }],
    steps: [],
    contributions: [{ moduleId: 'board', sectionType: 'open_cards', status: 'ok', fetchedAt: '2027-03-30T10:00:00.000Z', payload: { items, totalCount: 500, truncated: false, link: null } }],
    questions: [],
    retention: { rowId: 'RC-HND-TRACK', snapshotRowId: 'RC-HND-SNAP', years: 2, anchor: 'term_end', anchorDate: '2027-03-31', retainUntil: '2029-03-31' },
    ...over,
  }
  return parseSnapshotDocument(raw, redactedPaths)!
}

async function measure() {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  return (text: string, size: number, isBold: boolean) => (isBold ? bold : font).widthOfTextAtSize(text, size)
}

describe('pdfSafe: what WinAnsi cannot show becomes a question mark', () => {
  it('keeps umlauts, sharp s and the euro sign', () => {
    expect(pdfSafe('Übergabe für Büro Größe 5 €')).toBe('Übergabe für Büro Größe 5 €')
  })
  it('turns an emoji (one code point, two UTF-16 units) into exactly one ?', () => {
    expect(pdfSafe('a🙂b')).toBe('a?b')
    expect(pdfSafe('日本語')).toBe('???')
  })
  it('turns a tab into a space and drops a carriage return', () => {
    expect(pdfSafe('a\tb\r')).toBe('a b')
  })
})

describe('wrapText', () => {
  const width = (s: string) => s.length * 5
  it('breaks a word longer than the line into pieces that fit', () => {
    const lines = wrapText(LONG_WORD, 100, width)
    expect(lines.length).toBeGreaterThan(1)
    for (const l of lines) expect(width(l)).toBeLessThanOrEqual(100)
    expect(lines.join('')).toBe(LONG_WORD)
  })
  it('wraps ordinary words at spaces and keeps explicit line breaks', () => {
    expect(wrapText('aaaa bbbb cccc', 50, width)).toEqual(['aaaa bbbb', 'cccc'])
    expect(wrapText('eins\nzwei', 500, width)).toEqual(['eins', 'zwei'])
  })
  it('an empty line stays a line', () => {
    expect(wrapText('eins\n\nzwei', 500, width)).toEqual(['eins', '', 'zwei'])
  })
})

describe('the layout', () => {
  it('no line is wider than the text area of the page, the 200-character word included', async () => {
    const m = await measure()
    const pages = layoutPages(buildPdfLines(doc(), labels), m)
    const right = PAGE.width - PAGE.margin
    const all = pages.flatMap((p) => p.lines)
    expect(all.some((l) => l.text.includes(LONG_WORD.slice(0, 20)))).toBe(true)
    for (const l of all) expect(l.x + m(l.text, l.size, l.bold), l.text).toBeLessThanOrEqual(right + 0.01)
  })

  it('500 contribution items take several pages and no line leaves the page', async () => {
    const m = await measure()
    const pages = layoutPages(buildPdfLines(doc(), labels), m)
    expect(pages.length).toBeGreaterThan(3)
    for (const p of pages) for (const l of p.lines) expect(l.y).toBeGreaterThanOrEqual(PAGE.margin - 0.01)
  })

  it('each signature row shows the person, the time and the capacity', () => {
    const d = doc()
    const rows = d.signatories.map((s) => signatureRow(s, labels))
    expect(rows[0]).toContain('Alice Example')
    expect(rows[0]).toContain('Finanzreferentin')
    expect(rows[0]).toContain(formatMoment('2027-03-31T10:15:00.000Z', labels))
    expect(rows[0]).toContain('12:15')
    expect(rows[1]).toContain('Bob Example')
    expect(rows[1]).toContain('Nachfolger im Amt')
    const lines = buildPdfLines(d, labels).map((l) => l.text)
    expect(lines).toContain(rows[0])
    expect(lines).toContain(rows[1])
  })

  it('an unsigned signatory shows that nobody signed yet, not a time', () => {
    const d = doc({ signatories: [{ id: 'g1', partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example', capacity: null, stepUpAt: null, signedAt: null }] })
    expect(signatureRow(d.signatories[0]!, labels)).toContain(labels['handover.pdf.notSigned']!)
  })

  it('the retention block names RC-HND-TRACK, two years, the date it holds until and the anchor it counts from', () => {
    const text = buildPdfLines(doc(), labels).map((l) => l.text).join('\n')
    expect(text).toContain('RC-HND-TRACK')
    expect(text).toContain('RC-HND-SNAP')
    expect(text).toMatch(/2 Jahre/)
    expect(text).toContain('2029-03-31')
    expect(text).toContain(labels['handover.pdf.anchor.term_end']!)
    expect(text).toContain('2027-03-31')
  })

  it('a track without a term end says the clock starts at signing', () => {
    const d = doc({ retention: { rowId: 'RC-HND-TRACK', snapshotRowId: 'RC-HND-SNAP', years: 2, anchor: 'signed_at', anchorDate: '2027-04-02', retainUntil: '2029-04-02' } })
    const text = buildPdfLines(d, labels).map((l) => l.text).join('\n')
    expect(text).toContain(labels['handover.pdf.anchor.signed_at']!)
    expect(text).toContain('2029-04-02')
  })

  it('an erased text is marked as erased (its path says so); a text that was never written is marked as empty', () => {
    const d = doc({ sections: [{ id: 's1', sectionType: 'contacts', sourceKind: 'guided', moduleId: null, title: 'A', body: null, required: true, sortOrder: 1 }] })
    expect(buildPdfLines(d, labels).map((l) => l.text)).toContain(labels['handover.pdf.empty']!)
    expect(buildPdfLines(d, labels).map((l) => l.text)).not.toContain(labels['handover.pdf.redacted']!)
  })

  it('a redacted text and withheld content are marked, never printed empty', () => {
    const d = doc({
      sections: [{ id: 's1', sectionType: 'contacts', sourceKind: 'guided', moduleId: null, title: 'Ansprechpersonen', body: null, required: true, sortOrder: 1 }],
      contributions: [{ moduleId: 'board', sectionType: 'open_cards', status: 'ok', fetchedAt: null, payload: { items: [], totalCount: 0, truncated: false, link: null, withheld: true } }],
    }, ['/sections/0/body'])
    const text = buildPdfLines(d, labels).map((l) => l.text).join('\n')
    expect(text).toContain(labels['handover.pdf.redacted']!)
    expect(text).toContain(labels['handover.pdf.withheld']!)
  })

  it('every text of the lines is already WinAnsi-safe (an emoji is a ?)', () => {
    const text = buildPdfLines(doc(), labels).map((l) => l.text).join('\n')
    expect(text).not.toContain('🙂')
    expect(text).toContain('Finanzreferat Übergabe ?')
  })
})

describe('the seal: checksum, audit entry and the integrity verdict in the header', () => {
  const texts = (lines: ReturnType<typeof buildPdfLines>) => lines.map((l) => l.text)
  it('a verified snapshot prints its content hash, its audit entry id and that it was checked', () => {
    const lines = buildPdfLines(doc(), labels, true, { verified: true, contentHash: 'abc123', auditLogId: '7' })
    const all = texts(lines).join('\n')
    expect(all).toContain(labels['handover.pdf.contentHash'])
    expect(all).toContain('abc123')
    expect(all).toContain('7')
    expect(all).toContain(labels['handover.pdf.verified'])
    expect(all).not.toContain(labels['handover.pdf.notVerified'])
  })
  it('a snapshot that failed the check says so prominently, above the content, and still prints the hash', () => {
    const lines = buildPdfLines(doc(), labels, true, { verified: false, contentHash: 'abc123', auditLogId: null })
    const at = lines.findIndex((l) => l.text === labels['handover.pdf.notVerified'])
    expect(at).toBeGreaterThan(0)
    expect(lines[at]!.bold).toBe(true)
    expect(at).toBeLessThan(lines.findIndex((l) => l.text === labels['handover.pdf.sections']))
    expect(texts(lines).join('\n')).toContain('abc123')
    expect(texts(lines).join('\n')).not.toContain(labels['handover.pdf.verified'])
  })
  it('without a seal (the Markdown export) the lines carry none of it', () => {
    expect(texts(buildPdfLines(doc(), labels, false)).join('\n')).not.toContain(`${labels['handover.pdf.contentHash']}:`)
  })
})

describe('renderSnapshotPdf', () => {
  it('renders umlauts, an emoji, a 200-character word and 500 items to a multi-page PDF without throwing', async () => {
    const bytes = await renderSnapshotPdf(doc(), labels)
    expect(bytes).toBeInstanceOf(Uint8Array)
    expect(new TextDecoder('latin1').decode(bytes.slice(0, 5))).toBe('%PDF-')
    const parsed = await PDFDocument.load(bytes)
    expect(parsed.getPageCount()).toBeGreaterThan(3)
  })

  it('an empty document still renders one page', async () => {
    const bytes = await renderSnapshotPdf(parseSnapshotDocument({})!, labels)
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1)
  })

  it('a missing label falls back to its key and never throws', async () => {
    const bytes = await renderSnapshotPdf(doc(), {})
    expect(bytes.length).toBeGreaterThan(100)
  })
})
