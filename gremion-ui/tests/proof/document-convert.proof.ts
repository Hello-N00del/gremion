// TEMPORARY, never merged: what the pinned converter keeps of a document. Each invented document goes through
// the app's two calls (HTML and PDF), and once more to PDF with three export options. A table records in
// which output each word stands. A case is red when a call fails; case 1 also when a word of it is missing.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFStream, PDFString, type PDFObject } from 'pdf-lib'
import { beforeAll, describe, expect, it } from 'vitest'
import { env } from '$env/dynamic/private'
import { convertOdtToHtml, convertOdtToPdf } from '$lib/server/documents/collabora-convert'
import { handMade, unzip, versions, withChangesShown, wordFile, type Source } from './document-convert-documents'

const out = resolve(process.env.PROOF_OUT ?? 'test-results/document-convert')

const columns = ['case', 'word', 'in the ODT', 'HTML', 'PDF text', 'PDF properties', 'PDF links', 'PDF strings', 'options: text', 'options: properties', 'options: links', 'options: strings']
const rows: string[][] = []
const notes: string[] = []
function writeTable() {
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`
  const table = [line(columns), line(columns.map(() => '---')), ...rows.map(line)]
  writeFileSync(join(out, 'table.md'), `${[...table, '', ...notes.map((n) => `- ${n}`)].join('\n')}\n`)
}

// Words are compared with blanks, line breaks and soft hyphens removed.
const flat = (text: string) => text.normalize('NFC').replace(/[\s\u00AD]+/g, '')
const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', auml: 'ä', ouml: 'ö', uuml: 'ü' }
const decode = (text: string) =>
  text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (all, entity: string) => {
    if (!entity.startsWith('#')) return named[entity] ?? all
    return String.fromCodePoint(entity[1] === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1)))
  })
/** The text of the HTML: without comments, head, style, script and tags. */
const pageText = (html: string) =>
  html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(head|style|script)\b[\s\S]*?<\/\1>/gi, '').replace(/<[^>]*>/g, '')

async function post(format: string, fields: Array<[name: string, value: Buffer | string, file?: string]>): Promise<Buffer> {
  const form = new FormData()
  for (const [name, value, file] of fields) {
    if (typeof value === 'string') form.append(name, value)
    else form.append(name, new Blob([new Uint8Array(value)]), file)
  }
  const url = `${(env.COLLABORA_URL ?? '').replace(/\/$/, '')}/cool/convert-to/${format}`
  const answer = await fetch(url, { method: 'POST', body: form })
  if (!answer.ok) throw new Error(`convert-to/${format} answered ${answer.status}`)
  return Buffer.from(await answer.arrayBuffer())
}

const off = { type: 'boolean', value: 'false' }
const OPTIONS = JSON.stringify({ ExportTrackedChanges: off, ExportNotes: off, ExportNotesInMargin: off })
const pdfWithOptions = (odt: Buffer) => post('pdf', [['data', odt, 'doc.odt'], ['options', OPTIONS]])

function strings(object: PDFObject | undefined, into: string[]) {
  if (object instanceof PDFString || object instanceof PDFHexString) into.push(object.decodeText())
  else if (object instanceof PDFArray) for (const item of object.asArray()) strings(item, into)
  else if (object instanceof PDFDict) for (const item of object.values()) strings(item, into)
  else if (object instanceof PDFStream) strings(object.dict, into)
}

type Attempt = <T>(what: string, call: () => T | Promise<T>) => Promise<T | undefined>
/** One place of a PDF as one text to search; `whole` is false when a reading of it failed. */
interface Place {
  text: string
  whole: boolean
}

async function linkTargets(pdf: Buffer): Promise<string> {
  const document = await PDFDocument.load(pdf, { updateMetadata: false })
  const links: string[] = []
  for (const page of document.getPages()) {
    const annotations = page.node.Annots()
    for (let i = 0; i < (annotations?.size() ?? 0); i++) {
      const annotation = annotations!.lookup(i, PDFDict)
      if (annotation.get(PDFName.of('Subtype')) !== PDFName.of('Link')) continue
      strings(annotation.lookup(PDFName.of('A')), links)
      strings(annotation.lookup(PDFName.of('Dest')), links)
    }
  }
  return links.join('\n')
}

async function allStrings(pdf: Buffer): Promise<string> {
  const document = await PDFDocument.load(pdf, { updateMetadata: false })
  const all: string[] = []
  for (const [, object] of document.context.enumerateIndirectObjects()) strings(object, all)
  return all.join('\n')
}

/** The four places of a PDF: text, properties, link targets, every string. Each reading fails on its own. */
async function readPdf(pdf: Buffer, name: string, attempt: Attempt): Promise<Place[]> {
  const file = join(out, `${name}.pdf`)
  writeFileSync(file, pdf)
  const tool = (command: string, args: string[]) => execFileSync(command, args, { encoding: 'utf8' })
  const place = async (what: string, ...readings: Array<() => string | Promise<string>>): Promise<Place> => {
    const texts: string[] = []
    let whole = true
    for (const reading of readings) {
      const text = await attempt(`${name} ${what}`, reading)
      if (text === undefined) whole = false
      else texts.push(text)
    }
    return { text: flat(texts.join('\n')), whole }
  }
  const info = [[], ['-meta'], ['-custom']].map((more) => () => tool('pdfinfo', ['-enc', 'UTF-8', ...more, file]))
  return [
    await place('text', () => tool('pdftotext', ['-enc', 'UTF-8', file, '-'])),
    await place('properties', ...info),
    await place('links', () => linkTargets(pdf)),
    await place('strings', () => allStrings(pdf))
  ]
}

/** Runs one document through the three calls and records its rows. */
async function record(name: string, source: Source) {
  const errors: string[] = []
  const attempt: Attempt = async <T>(what: string, call: () => T | Promise<T>) => {
    try {
      return await call()
    } catch (err) {
      const cause = (err as { cause?: { message?: string } }).cause?.message
      errors.push(`${what}: ${(err as Error).message}${cause ? ` (${cause})` : ''}`)
      return undefined
    }
  }

  const html = await attempt('HTML', () => convertOdtToHtml(source.odt))
  if (html !== undefined) writeFileSync(join(out, `case-${name}.html`), html)
  const plainFile = await attempt('PDF', () => convertOdtToPdf(source.odt))
  const plain = plainFile && (await readPdf(plainFile, `case-${name}`, attempt))
  const optionsFile = await attempt('PDF with options', () => pdfWithOptions(source.odt))
  const withOptions = optionsFile && (await readPdf(optionsFile, `case-${name}-options`, attempt))

  const entries = unzip(source.odt).map(([, data]) => data.toString('utf8'))
  const inFile = flat(entries.map((e) => `${decode(e)}\n${decode(e.replace(/<[^>]*>/g, ''))}`).join('\n'))
  const inPage = html === undefined ? undefined : flat(decode(pageText(html)))
  const inMarkup = html === undefined ? undefined : flat(decode(html))
  const missing: string[] = []
  for (const word of source.words) {
    const inHtml = inPage === undefined ? 'error' : inPage.includes(word) ? 'text' : inMarkup!.includes(word) ? 'markup' : '-'
    const inPdf = (places: Place[] | undefined) =>
      [0, 1, 2, 3].map((i) => (places?.[i].text.includes(word) ? 'yes' : places?.[i].whole ? '-' : 'error'))
    const first = inPdf(plain)
    const second = inPdf(withOptions)
    rows.push([name, word, inFile.includes(word) ? 'yes' : '-', inHtml, ...first, ...second])
    if (inHtml !== 'text' || first[0] !== 'yes' || second[0] !== 'yes') missing.push(word)
  }
  writeTable()
  return { errors, missing }
}

/** An ODT the converter wrote: its XML is kept, and what it holds is noted. */
function keep(name: string, odt: Buffer): Buffer {
  const entries = new Map(unzip(odt).map(([entry, data]) => [entry, data.toString('utf8')]))
  for (const entry of ['content.xml', 'styles.xml', 'settings.xml']) {
    const text = entries.get(entry)
    if (text !== undefined) writeFileSync(join(out, `${name}-${entry}`), text)
  }
  const content = entries.get('content.xml')
  if (content === undefined) throw new Error('the ODT of the converter has no content.xml')
  const counts = ['text:deletion', 'text:insertion', 'text:change-start', 'office:annotation', 'text-line-through-style', 'text:display']
    // an element or attribute of this name, not a longer one that starts the same way
    .map((mark) => `\`${mark}\` ${[...content.matchAll(new RegExp(`[<\\s]${mark}(?=[\\s=/>])`, 'g'))].length}`)
  const setting = /config:name="ShowRedlineChanges"[^>]*>([^<]*)</.exec(entries.get('settings.xml') ?? '')
  notes.push(`${name}: content.xml holds ${counts.join(', ')}; ShowRedlineChanges in settings.xml: ${setting ? setting[1] : 'not written'}`)
  return odt
}

let fromWord: Promise<Source> | undefined
/** The Word file as the converter writes it as ODT, converted once. */
const written = () =>
  (fromWord ??= (async () => {
    const { docx, words } = wordFile()
    return { odt: keep('w', await post('odt', [['data', docx, 'doc.docx']])), words }
  })())

async function compared(): Promise<Source> {
  const { older, newer } = versions()
  const odt = await post('odt', [['data', newer.odt, 'doc.odt'], ['compare', older.odt, 'older.odt']])
  return { odt: keep('v', odt), words: [...new Set([...older.words, ...newer.words])] }
}

describe('conversion', () => {
  beforeAll(() => {
    mkdirSync(out, { recursive: true })
  })

  it('case 1', async () => {
    const { errors, missing } = await record('1', handMade[1]())
    expect(errors).toEqual([])
    expect(missing).toEqual([])
  })

  it.each([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])('case %i', async (n) => {
    const { errors } = await record(String(n), handMade[n]())
    expect(errors).toEqual([])
  })

  it('case 13', async () => {
    const { errors } = await record('13', await written())
    expect(errors).toEqual([])
  })

  it('case 14', async () => {
    const { errors } = await record('14', await compared())
    expect(errors).toEqual([])
  })

  it('case 15', async () => {
    const source = await written()
    const shown = await record('15a', { ...source, odt: withChangesShown(source.odt, true) })
    const notShown = await record('15b', { ...source, odt: withChangesShown(source.odt, false) })
    expect([...shown.errors, ...notShown.errors]).toEqual([])
  })

  it.each([16, 17])('case %i', async (n) => {
    const { errors } = await record(String(n), handMade[n]())
    expect(errors).toEqual([])
  })
})
