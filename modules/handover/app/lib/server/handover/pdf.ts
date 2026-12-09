// modules/handover/app/lib/server/handover/pdf.ts
//
// The sealed snapshot as a PDF (pdf-lib, the 14 standard fonts, no network, no template). Three steps, each of which can
// be tested without the others:
//
//   buildPdfLines   the document as lines of text with a size, a weight and an indent. Every text is made WinAnsi-safe
//                   here (pdfSafe), so the later steps never see a character the font cannot encode.
//   layoutPages     wraps every line to the width of the page (a word longer than the line is cut into pieces that fit)
//                   and breaks the pages. It measures with a function it is given: a real font in the render, a
//                   plain function in a test.
//   renderSnapshotPdf   draws the pages with Helvetica and numbers them.
//
// What WinAnsi cannot show (an emoji, a script of another alphabet) becomes one `?` per code point: the PDF is a
// printout for the archive, and a lost glyph is better than a failed export. A text the person had erased on request
// is printed as the redaction marker, never as an empty line. Everything a person reads comes in through `labels`
// (catalogue texts in the language of the request): this file holds no wording of its own except the file's metadata.
import { PDFDocument, StandardFonts } from 'pdf-lib'
import type { SnapshotDocument, SnapshotSignatory } from '$lib/handover/snapshot-document'

export const PAGE = { width: 595.28, height: 841.89, margin: 56 }

/** The catalogue key prefixes the labels of the PDF are taken from (the route collects every key with one of them). */
export const PDF_LABEL_PREFIXES: readonly string[] = ['handover.pdf.', 'handover.party.', 'handover.section.', 'handover.gap.code.', 'handover.track.module.']

export interface PdfLine {
  text: string
  size: number
  bold: boolean
  indent: number
  /** Space above the line, in points (ignored at the top of a page). */
  gap?: number
  /** The text is what a person wrote (a section's body, an answer), not a line the document builds. */
  raw?: true
}

export interface PlacedLine {
  text: string
  x: number
  y: number
  size: number
  bold: boolean
}

export interface PdfPage {
  lines: PlacedLine[]
}

export type Measure = (text: string, size: number, bold: boolean) => number

// WinAnsi (Windows-1252): printable ASCII, Latin-1 (without the C1 controls) and the 27 characters cp1252 puts there.
const CP1252_EXTRAS = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013,
  0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
])

function winAnsi(cp: number): boolean {
  return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || CP1252_EXTRAS.has(cp)
}

/** `text` with every code point WinAnsi cannot show replaced by `?` (a tab by a space, a carriage return dropped, a line feed kept). */
export function pdfSafe(text: string, allowed: (cp: number) => boolean = winAnsi): string {
  let out = ''
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    if (ch === '\n') out += ch
    else if (ch === '\t') out += ' '
    else if (ch === '\r') continue
    else out += allowed(cp) ? ch : '?'
  }
  return out
}

/**
 * `text` as lines no wider than `maxWidth` by `width`. Breaks at spaces and at line feeds (an empty line stays one);
 * a word that does not fit a line of its own is cut after as many characters as fit.
 */
export function wrapText(text: string, maxWidth: number, width: (s: string) => number): string[] {
  const out: string[] = []
  for (const paragraph of text.split('\n')) {
    if (paragraph === '') {
      out.push('')
      continue
    }
    let line = ''
    const push = (piece: string): void => {
      out.push(piece)
    }
    for (const word of paragraph.split(' ')) {
      const candidate = line === '' ? word : `${line} ${word}`
      if (width(candidate) <= maxWidth) {
        line = candidate
        continue
      }
      if (line !== '') push(line)
      line = ''
      let rest = word
      while (rest !== '' && width(rest) > maxWidth) {
        const chars = Array.from(rest)
        let n = 1
        while (n < chars.length && width(chars.slice(0, n + 1).join('')) <= maxWidth) n += 1
        push(chars.slice(0, n).join(''))
        rest = chars.slice(n).join('')
      }
      line = rest
    }
    if (line !== '' || paragraph.trim() === '') push(line)
  }
  return out
}

const fill = (template: string, vars: Record<string, string | number>): string => template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole))
const L = (labels: Record<string, string>, key: string): string => labels[key] ?? key

/** A moment as '31.03.2027, 12:15' in the time zone of the council, in the language of the labels. */
export function formatMoment(iso: string | null, labels: Record<string, string>): string {
  if (iso === null) return ''
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const parts: Intl.DateTimeFormatOptions = { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
  try {
    return new Intl.DateTimeFormat(labels['handover.pdf.locale'] ?? 'de', parts).format(at)
  } catch {
    return new Intl.DateTimeFormat('de', parts).format(at)
  }
}

type Redacted = ReadonlySet<string>

function redactedMark(labels: Record<string, string>): string {
  return L(labels, 'handover.pdf.redacted')
}

/** One row of the signatures: person (party), time, capacity. An unsigned person shows no time. */
export function signatureRow(s: SnapshotSignatory, labels: Record<string, string>, safe = true): string {
  const name = s.displayName ?? redactedMark(labels)
  const party = s.partyKind === null ? '' : ` (${labels[`handover.party.${s.partyKind}`] ?? s.partyKind})`
  const time = s.signedAt === null ? L(labels, 'handover.pdf.notSigned') : formatMoment(s.signedAt, labels)
  const capacity = s.signedAt === null ? null : (s.capacity ?? redactedMark(labels))
  const row = [`${name}${party}`, time, ...(capacity === null ? [] : [capacity])].join(' | ')
  return safe ? pdfSafe(row) : row
}

/** What the leaf answered about the stored snapshot, printed in the header of the PDF: the file is an archive copy, so a failed check must not leave the system unmarked. */
export interface PdfSeal {
  verified: boolean
  contentHash: string
  auditLogId: string | null
}

/**
 * The document as lines. Pure: no font, no page. `safe` (the default) makes every text WinAnsi-safe for the PDF; the
 * Markdown export asks for the text as it is. `seal` adds the integrity verdict, the content hash and the audit entry id
 * under the title (the PDF passes it, the Markdown export does not).
 */
export function buildPdfLines(doc: SnapshotDocument, labels: Record<string, string>, safe = true, seal?: PdfSeal): PdfLine[] {
  const lines: PdfLine[] = []
  const red: Redacted = doc.redacted
  const mark = redactedMark(labels)
  const add = (text: string, over: Partial<PdfLine> = {}): void => {
    lines.push({ text: safe ? pdfSafe(text) : text.replaceAll('\r', ''), size: 10, bold: false, indent: 0, ...over })
  }
  const heading = (text: string): void => add(text, { size: 13, bold: true, gap: 14 })
  /** A text that is never legitimately empty: erased when null. */
  const must = (v: string | null): string => v ?? mark
  /** A text that may be empty: erased only when its path says so. */
  const may = (path: string, v: string | null): string | null => (v !== null ? v : red.has(path) ? mark : null)

  add(L(labels, 'handover.pdf.title'), { size: 20, bold: true })
  add(`${L(labels, 'handover.pdf.track')}: ${must(doc.track.name)}`, { size: 13, bold: true, gap: 6 })
  if (doc.event.termEnd !== null) add(`${L(labels, 'handover.pdf.termEnd')}: ${doc.event.termEnd}`)
  if (doc.frozenAt !== null) add(`${L(labels, 'handover.pdf.sealedAt')}: ${formatMoment(doc.frozenAt, labels)}`)
  if (seal) {
    if (seal.verified) add(L(labels, 'handover.pdf.verified'), { gap: 6 })
    else add(L(labels, 'handover.pdf.notVerified'), { size: 12, bold: true, gap: 8 })
    add(`${L(labels, 'handover.pdf.contentHash')}: ${seal.contentHash}`, { size: 9 })
    if (seal.auditLogId !== null) add(`${L(labels, 'handover.pdf.auditEntry')}: ${seal.auditLogId}`, { size: 9 })
  }

  heading(L(labels, 'handover.pdf.sections'))
  doc.sections.forEach((s, i) => {
    add(must(s.title), { bold: true, size: 11, gap: 8 })
    const body = may(`/sections/${i}/body`, s.body)
    if (body === null || body.trim() === '') add(L(labels, 'handover.pdf.empty'), { indent: 12 })
    else add(body, { indent: 12, raw: true })
  })

  heading(L(labels, 'handover.pdf.contributions'))
  doc.contributions.forEach((c, ci) => {
    const module = c.moduleId === null ? '' : (labels[`handover.track.module.${c.moduleId}`] ?? c.moduleId)
    const type = c.sectionType === null ? '' : (labels[`handover.section.${c.sectionType}`] ?? c.sectionType)
    add(`${module}: ${type}`, { bold: true, size: 11, gap: 8 })
    if (c.status === 'inactive' || c.status === 'unavailable') add(L(labels, `handover.pdf.status.${c.status}`), { indent: 12 })
    else if (c.withheld) add(L(labels, 'handover.pdf.withheld'), { indent: 12 })
    else if (c.items.length === 0) add(L(labels, 'handover.pdf.empty'), { indent: 12 })
    c.items.forEach((item, ii) => {
      const base = `/contributions/${ci}/payload/items/${ii}`
      const detail = may(`${base}/detail`, item.detail)
      const parts = [must(item.title), detail, item.dueDate === null ? null : `${L(labels, 'handover.pdf.due')} ${item.dueDate}`, item.assignee === null ? null : `${L(labels, 'handover.pdf.assignee')} ${item.assignee}`]
      add(`- ${parts.filter((p): p is string => p !== null && p !== '').join(' | ')}`, { indent: 12 })
    })
    if (!c.withheld && c.items.length > 0) add(fill(L(labels, 'handover.pdf.total'), { count: c.totalCount }), { indent: 12, size: 9 })
    if (c.truncated) add(L(labels, 'handover.pdf.truncated'), { indent: 12, size: 9 })
  })

  heading(L(labels, 'handover.pdf.signatures'))
  for (const s of doc.signatories) add(signatureRow(s, labels, safe), { indent: 12 })

  if (doc.gaps.length > 0) {
    heading(L(labels, 'handover.pdf.gaps'))
    doc.gaps.forEach((g, i) => {
      const target =
        g.sectionId !== null
          ? `${L(labels, 'handover.pdf.gapSection')}: ${doc.sections.find((s) => s.id === g.sectionId)?.title ?? mark}`
          : g.stepKey !== null
            ? `${L(labels, 'handover.pdf.gapStep')}: ${g.stepKey}`
            : null
      const code = g.code === null ? mark : (labels[`handover.gap.code.${g.code}`] ?? g.code)
      const note = may(`/gaps/${i}/note`, g.note)
      add(`- ${[target, code, note].filter((p): p is string => p !== null && p !== '').join(' | ')}`, { indent: 12 })
    })
  }

  if (doc.questions.length > 0) {
    heading(L(labels, 'handover.pdf.questions'))
    doc.questions.forEach((q, i) => {
      add(`- ${must(q.question)}`, { indent: 12, gap: 4 })
      const answer = may(`/questions/${i}/answer`, q.answer)
      if (answer === null) add(L(labels, 'handover.pdf.unanswered'), { indent: 24 })
      else add(answer, { indent: 24, raw: true })
    })
  }

  heading(L(labels, 'handover.pdf.retention'))
  const r = doc.retention
  const anchor = r.anchor === null ? '' : L(labels, `handover.pdf.anchor.${r.anchor}`)
  add(fill(L(labels, 'handover.pdf.retentionTrack'), { row: r.rowId ?? '?', years: r.years, anchor, date: r.anchorDate ?? '?', until: r.retainUntil ?? '?' }), { indent: 12 })
  add(fill(L(labels, 'handover.pdf.retentionSnapshot'), { row: r.snapshotRowId ?? '?' }), { indent: 12 })
  return lines
}

const LEADING = 1.35

/** Wraps and pages `lines`. A line that does not fit the rest of a page starts the next one; an empty document is one empty page. */
export function layoutPages(lines: readonly PdfLine[], measure: Measure): PdfPage[] {
  const pages: PdfPage[] = [{ lines: [] }]
  const left = PAGE.margin
  const right = PAGE.width - PAGE.margin
  let y = PAGE.height - PAGE.margin
  for (const line of lines) {
    const x = left + line.indent
    const rows = wrapText(line.text, right - x, (s) => measure(s, line.size, line.bold))
    const height = line.size * LEADING
    rows.forEach((row, i) => {
      const gap = i === 0 ? (line.gap ?? 0) : 0
      let page = pages[pages.length - 1]!
      let top = page.lines.length === 0 ? y : y - gap
      if (top - height < PAGE.margin) {
        page = { lines: [] }
        pages.push(page)
        top = PAGE.height - PAGE.margin
      }
      y = top - height
      if (row !== '') page.lines.push({ text: row, x, y: y + line.size * 0.25, size: line.size, bold: line.bold })
    })
  }
  return pages
}

/** The PDF of a sealed snapshot. See the file header. */
export async function renderSnapshotPdf(doc: SnapshotDocument, labels: Record<string, string>, seal?: PdfSeal): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  // the font's own character set has the last word: a code point it cannot encode would throw on measuring
  const encodable = new Set(font.getCharacterSet())
  const safe = (text: string): string => pdfSafe(text, (cp) => encodable.has(cp))

  pdf.setTitle(safe(L(labels, 'handover.pdf.title')))
  pdf.setProducer('Gremion')
  pdf.setCreator('Gremion')

  const lines = buildPdfLines(doc, labels, true, seal).map((l) => ({ ...l, text: safe(l.text) }))
  const pages = layoutPages(lines, (text, size, isBold) => (isBold ? bold : font).widthOfTextAtSize(text, size))
  pages.forEach((p, i) => {
    const page = pdf.addPage([PAGE.width, PAGE.height])
    for (const l of p.lines) page.drawText(l.text, { x: l.x, y: l.y, size: l.size, font: l.bold ? bold : font })
    const footer = safe(fill(L(labels, 'handover.pdf.page'), { page: i + 1, total: pages.length }))
    page.drawText(footer, { x: PAGE.margin, y: PAGE.margin / 2, size: 8, font })
  })
  return pdf.save()
}
