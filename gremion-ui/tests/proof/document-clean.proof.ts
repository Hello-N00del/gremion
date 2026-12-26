// TEMPORARY, never merged: what the copy of a document holds after it went through the pinned converter.
// Each invented document runs as it is (the converter's own two calls) and as the copy the app makes of it.
// Words of a case: `go` must be in no output of the copy, `stay` must be there.
//
// Outputs of a copy: the package, the raw HTML, the stored text, that text behind the portal's filter, the
// PDF of the app's call, the PDF of a call without options, and the properties, link targets and strings of
// both PDFs. Findings are collected per case and written to findings.json, so that a run with one rule of
// the cleaner switched off (document-clean-rules.mjs) can say which outputs turned red.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFStream, PDFString, type PDFObject } from 'pdf-lib'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { env } from '$env/dynamic/private'

vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: vi.fn() }))

import { convertOdtToHtml, convertOdtToPdf } from '$lib/server/documents/collabora-convert'
import { cleanOdt, type CleanOdt } from '$lib/server/documents/odt-clean'
import { readPackage, writePackage } from '$lib/server/documents/odf-package'
import { publicText } from '$lib/server/protocols/public-rendition'
import { findMarkedText } from '$lib/server/protocols/struck-html'
import { sanitizeHtml as portalHtml } from '$lib/server/protocols/portal-sanitize'
import { CASES, type OdtCase } from '../helpers/odt-cases'
import { LINE, odt, heading, paragraphStyle, unzip, zip } from '../helpers/odt'

const out = resolve(process.env.PROOF_OUT ?? 'test-results/document-clean')
/** Set while one rule of the cleaner is switched off: the runs of the untouched documents are skipped. */
const rule = process.env.PROOF_RULE ?? ''

const findings: Record<string, string[]> = {}
const notes: string[] = []
let current: string[] = []

// What part 1 recorded in the untouched documents, for the words that must go: where each was.
const RECORDED: Record<string, { html?: string; pdf?: string; properties?: string; links?: string }> = {
  '2': { html: 'ZAFTIR MIBLOR' },
  '3': { html: 'VERKOL JUNTEB' },
  '4': { html: 'PIRNET QUASTI LOBRUN', pdf: 'PIRNET QUASTI LOBRUN' },
  '5': { html: 'OBSGAR ASKOVI IVAPOR ZUTHIN', pdf: 'OBSGAR ASKOVI IVAPOR ZUTHIN' },
  '6': { html: 'DETRAV', pdf: 'DETRAV' },
  '8': { html: 'KASTOL NEBRUF DILMAS', pdf: 'KASTOL NEBRUF DILMAS' },
  '9': { html: 'FRULEN SUNGET COVLAP', pdf: 'FRULEN SUNGET COVLAP' },
  '10': { html: 'HENKUR GUMTEC' },
  '11': { html: 'KORVAN DASLIM PUNTEK', pdf: 'KORVAN DASLIM PUNTEK' },
  '12': { html: 'SARBUN KOMETI PLOVAN DRAXIL UNGERA FOSPIT BELQUO', properties: 'SARBUN KOMETI PLOVAN UNGERA' },
  '13': { html: 'GEDRAP WIKNOS SPIRVO EVRILO PLOGUN', pdf: 'GEDRAP WIKNOS EVRILO PLOGUN' },
  '14': { html: 'SNAPDO QUIBEN', pdf: 'SNAPDO QUIBEN' },
  '15a': { html: 'GEDRAP WIKNOS', pdf: 'GEDRAP WIKNOS' },
  '15b': { html: 'GEDRAP WIKNOS' },
  '16': { html: 'BINGAS CRUVEL MAFTIN ORPHEL STUBRA KLEVON WIMBRA', pdf: 'BINGAS', properties: 'BINGAS CRUVEL MAFTIN STUBRA' },
  '17': { html: 'ADREMO PRELUK SCHOTA VUNTAM HALMOT', pdf: 'PRELUK VUNTAM HALMOT', links: 'ADREMO SCHOTA' },
}
/** Words that stay as the address of a link, not as text. */
const ADDRESSES = new Set(['LEBRIK'])

// Words are compared with blanks, line breaks and soft hyphens removed.
const flat = (text: string) => text.normalize('NFC').replace(/[\s\u00AD]+/g, '')
const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', auml: 'ä', ouml: 'ö', uuml: 'ü' }
const decode = (text: string) =>
  text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (all, entity: string) => {
    if (!entity.startsWith('#')) return named[entity] ?? all
    return String.fromCodePoint(entity[1] === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1)))
  })
const whole = (html: string) => flat(decode(html))
const textOf = (html: string) =>
  flat(decode(html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(head|style|script)\b[\s\S]*?<\/\1>/gi, '').replace(/<[^>]*>/g, '')))

const found = (where: string, haystack: string, words: string[]) => {
  for (const word of words) if (haystack.includes(word)) current.push(`${where}: ${word}`)
}

/** The converter's call without any option, as the spec's own. */
async function post(format: 'html' | 'pdf', file: Buffer): Promise<Buffer> {
  const form = new FormData()
  form.append('data', new Blob([new Uint8Array(file)]), 'doc.odt')
  const url = `${(env.COLLABORA_URL ?? '').replace(/\/$/, '')}/cool/convert-to/${format}`
  const answer = await fetch(url, { method: 'POST', body: form })
  if (!answer.ok) throw new Error(`convert-to/${format} answered ${answer.status}`)
  return Buffer.from(await answer.arrayBuffer())
}

function strings(object: PDFObject | undefined, into: string[]) {
  if (object instanceof PDFString || object instanceof PDFHexString) into.push(object.decodeText())
  else if (object instanceof PDFArray) for (const item of object.asArray()) strings(item, into)
  else if (object instanceof PDFDict) for (const item of object.values()) strings(item, into)
  else if (object instanceof PDFStream) strings(object.dict, into)
}

interface Pdf {
  text: string
  properties: string
  links: string
  strings: string
  pages: number
  pictures: number
}

async function readPdf(pdf: Buffer, name: string): Promise<Pdf> {
  const file = join(out, `${name}.pdf`)
  writeFileSync(file, pdf)
  const tool = (command: string, args: string[]) => execFileSync(command, args, { encoding: 'utf8' })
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
  const all: string[] = []
  let pictures = 0
  for (const [, object] of document.context.enumerateIndirectObjects()) {
    strings(object, all)
    if (object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) pictures++
  }
  return {
    text: flat(tool('pdftotext', ['-enc', 'UTF-8', file, '-'])),
    properties: flat([[], ['-meta'], ['-custom']].map((more) => tool('pdfinfo', ['-enc', 'UTF-8', ...more, file])).join('\n')),
    links: flat(links.join('\n')),
    strings: flat(all.join('\n')),
    pages: document.getPageCount(),
    pictures,
  }
}

const ALLOWED_ENTRY = /^(mimetype|content\.xml|styles\.xml|settings\.xml|Pictures\/.+|META-INF\/manifest\.xml)$/

/** The seven outputs of a copy; every word that must go is looked for in each. */
async function copyOutputs(name: string, bytes: CleanOdt, words: OdtCase) {
  for (const [entry, data] of unzip(bytes)) {
    const xml = data.toString('utf8')
    if (!ALLOWED_ENTRY.test(entry)) current.push(`package: entry ${entry}`)
    found(`package ${entry}`, `${flat(xml)}\n${flat(decode(xml.replace(/<[^>]*>/g, '')))}`, words.go)
    const element = /<(office:annotation|text:tracked-changes|text:change)[\s/>-]/.exec(xml)
    if (element) current.push(`package: element ${element[1]} in ${entry}`)
  }

  const html = await convertOdtToHtml(bytes)
  writeFileSync(join(out, `${name}.html`), html)
  found('html', whole(html), words.go)
  const marked = findMarkedText(html)
  if (marked.struck || marked.hidden) current.push(`tripwire: struck ${marked.struck}, hidden ${marked.hidden}`)

  let stored: string | undefined
  try {
    stored = await publicText({ kind: 'document', bytes } as never)
  } catch (e) {
    current.push(`stored: refused (${(e as { body?: { code?: string } }).body?.code ?? (e as Error).message})`)
  }
  const portal = stored === undefined ? undefined : portalHtml(stored)
  if (stored !== undefined) {
    found('stored', whole(stored), words.go)
    found('portal', whole(portal!), words.go)
  }

  const app = await readPdf(await convertOdtToPdf(bytes), `${name}-app`)
  const plain = await readPdf(await post('pdf', bytes), `${name}-plain`)
  found('pdf', app.text, words.go)
  found('pdf-plain', plain.text, words.go)
  for (const pdf of [app, plain]) {
    found('pdf-properties', pdf.properties, words.go)
    found('pdf-links', pdf.links, words.go)
    found('pdf-strings', pdf.strings, words.go)
  }

  for (const word of words.stay) {
    if (ADDRESSES.has(word)) {
      if (stored !== undefined && !whole(stored).includes(word)) current.push(`must-stay stored address: ${word}`)
      if (!app.links.includes(word)) current.push(`must-stay pdf link: ${word}`)
      continue
    }
    if (stored !== undefined && !textOf(stored).includes(word)) current.push(`must-stay stored: ${word}`)
    if (!app.text.includes(word)) current.push(`must-stay pdf: ${word}`)
  }
}

/** The untouched document through the two calls: what part 1 recorded must show again. */
async function untouched(name: string, raw: Buffer) {
  const html = (await post('html', raw)).toString('utf8')
  writeFileSync(join(out, `${name}-untouched.html`), html)
  const pdf = await readPdf(await post('pdf', raw), `${name}-untouched`)
  const recorded = RECORDED[name] ?? {}
  const places = { html: whole(html), pdf: pdf.text, properties: pdf.properties, links: pdf.links }
  for (const [place, words] of Object.entries(recorded)) {
    for (const word of words.split(' ')) {
      if (!places[place as keyof typeof places].includes(word)) current.push(`raw-run: ${word} is not in ${place}`)
    }
  }
  // the tripwire has to be able to fail
  if (name === '8' && findMarkedText(html).struck === 0) current.push('tripwire: silent on the untouched struck runs')
  if (name === '10' && findMarkedText(html).hidden === 0) current.push('tripwire: silent on the untouched hidden runs')
}

async function run(name: string, words: OdtCase) {
  if (!rule) await untouched(name, words.odt)
  let bytes: CleanOdt
  try {
    bytes = cleanOdt(words.odt).bytes
  } catch (e) {
    current.push(`package: ${(e as Error).message}`)
    return
  }
  await copyOutputs(name, bytes, words)
}

/** The way back of the design: a new package with the XML of the original. */
const repackaged = (raw: Buffer) => writePackage(readPackage(raw)) as CleanOdt

describe('copy', () => {
  beforeAll(() => {
    mkdirSync(out, { recursive: true })
  })
  afterEach((context) => {
    const name = context.task.name.replace('case ', '')
    findings[name] = current
    current = []
    writeFileSync(join(out, 'findings.json'), JSON.stringify(findings, null, 2))
    const rows = Object.entries(findings).map(([n, red]) => `| ${n} | ${red.length ? red.join('; ') : 'clean'} |`)
    writeFileSync(join(out, 'table.md'), `${['| case | findings |', '| --- | --- |', ...rows, '', ...notes.map((n) => `- ${n}`)].join('\n')}\n`)
  })

  const numbered = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'] as const
  for (const n of numbered) {
    it(`case ${n}`, async () => {
      await run(n, CASES[n]())
      expect(current).toEqual([])
    })
  }

  it('case 12', async () => {
    const words = CASES['12']()
    await run('12', words)
    // the way back: properties and stored versions must be gone there as well
    if (!rule) await copyOutputs('12-repackaged', repackaged(words.odt), words)
    expect(current).toEqual([])
  })

  for (const n of ['13', '14'] as const) {
    it(`case ${n}`, async () => {
      await run(n, CASES[n]())
      expect(current).toEqual([])
    })
  }

  it('case 15', async () => {
    await run('15a', CASES['15a']())
    await run('15b', CASES['15b']())
    expect(current).toEqual([])
  })

  for (const n of ['16', '17'] as const) {
    it(`case ${n}`, async () => {
      await run(n, CASES[n]())
      expect(current).toEqual([])
    })
  }

  it('case 18', async () => {
    const { odt: raw } = CASES['1']()
    const variants = { untouched: raw as CleanOdt, repackaged: repackaged(raw), cleaned: cleanOdt(raw).bytes }
    const read: Record<string, { pages: number; pictures: number; text: string; html: string }> = {}
    for (const [variant, file] of Object.entries(variants)) {
      const pdf = await readPdf(await post('pdf', file), `18-${variant}`)
      const html = (await post('html', file)).toString('utf8')
      read[variant] = { pages: pdf.pages, pictures: pdf.pictures, text: pdf.text, html: textOf(html) }
    }
    notes.push(`18: ${Object.entries(read).map(([v, r]) => `${v} ${r.pages} pages, ${r.pictures} pictures`).join('; ')}`)
    expect(read.untouched.pictures, 'the document has a picture to lose').toBeGreaterThan(0)
    for (const variant of ['repackaged', 'cleaned']) {
      for (const key of ['pages', 'pictures', 'text', 'html'] as const) {
        if (read[variant][key] !== read.untouched[key]) current.push(`18: ${variant} differs in ${key}`)
      }
    }
    expect(current).toEqual([])
  })

  it('case 19', () => {
    const first = cleanOdt(CASES['13']().odt).bytes
    if (!cleanOdt(CASES['13']().odt).bytes.equals(first)) current.push('19: a second run gives other bytes')
    if (!cleanOdt(first).bytes.equals(first)) current.push('19: a run on the result gives other bytes')
    expect(current).toEqual([])
  })

  // The converter refuses a package whose manifest names another version than content.xml. A document that
  // names none, and one whose manifest names none, have to convert as they are and as the copy.
  it('case 24', async () => {
    const words = CASES['14']()
    const without = (inContent: boolean) =>
      zip(unzip(words.odt).map(([name, data]): [string, Buffer] => {
        const text = data.toString('utf8')
        if (name === 'META-INF/manifest.xml') return [name, Buffer.from(text.replace(/ manifest:version="[^"]*"/, ''))]
        return [name, inContent && name.endsWith('.xml') ? Buffer.from(text.replace(/ office:version="[^"]*"/, '')) : data]
      }))
    for (const [name, file] of [['24-manifest', without(false)], ['24-both', without(true)]] as const) {
      if (!rule && !(await post('html', file)).length) current.push(`${name}: no HTML of the untouched document`)
      await copyOutputs(name, cleanOdt(file).bytes, { ...words, odt: file })
    }
    expect(current).toEqual([])
  })

  // Cells with a value beside their words: the amounts and the date that were left out must not be
  // printed again from the value. The total is noted: it says whether the converter works formulas out anew.
  it('case 21', async () => {
    await run('21', CASES['21']())
    if (!rule) {
      const total = flat(execFileSync('pdftotext', ['-enc', 'UTF-8', join(out, '21-app.pdf'), '-'], { encoding: 'utf8' }))
      notes.push(`21: the total beside the left-out amounts is ${total.includes('144903569') ? 'the stored one' : 'NOT the stored one'}`)
    }
    expect(current).toEqual([])
  })

  it('case 22', async () => {
    await run('22', CASES['22']())
    expect(current).toEqual([])
  })

  // Form fields to choose from a list hold their words as attributes. Which output of the converter shows
  // such words at all is not known from part 1, so it is noted: for the untouched document, where they must
  // go from, and for the field that is kept in the copy. Red is any word that must go.
  it('case 23', async () => {
    const words = CASES['23']()
    await run('23', { ...words, stay: words.stay.filter((word) => word !== 'OLKIRN') })
    const shown = (name: string, list: string[]) => {
      const html = whole(readFileSync(join(out, `${name}.html`), 'utf8'))
      const pdf = flat(execFileSync('pdftotext', ['-enc', 'UTF-8', join(out, `${name === '23' ? '23-app' : name}.pdf`), '-'], { encoding: 'utf8' }))
      const of = (text: string) => list.filter((word) => text.includes(word)).join(' ') || 'none'
      notes.push(`23: ${name === '23' ? 'copy' : 'untouched'}, words of the lists in the HTML: ${of(html)}; in the PDF: ${of(pdf)}`)
    }
    if (!rule) {
      shown('23-untouched', [...words.go, 'OLKIRN', 'WEPSAD'])
      shown('23', ['OLKIRN', 'WEPSAD'])
    }
    expect(current).toEqual([])
  })

  // A numbered heading that is struck by the style of its paragraph holds its number as text, which may
  // stand inside the mark in the converter's HTML. The copy is then refused, which publishes nothing.
  // This case records which of the two happens; it is red only if a word that must go comes out.
  it('case 20', async () => {
    const automatic = paragraphStyle('HX', LINE, 'Heading_20_1')
    const words = { odt: odt({ automatic, body: heading(1, 'KORVAN', 'HX') + heading(1, 'NOKTAB') }), go: ['KORVAN'], stay: ['NOKTAB'] }
    const { bytes } = cleanOdt(words.odt)
    await copyOutputs('20', bytes, words)
    const refusedByTripwire = current.some((f) => f.startsWith('tripwire'))
    notes.push(`20: the copy of a struck numbered heading is ${refusedByTripwire ? 'REFUSED (notClean)' : 'published'}`)
    if (refusedByTripwire) current = current.filter((f) => !f.startsWith('tripwire') && !f.startsWith('stored: refused') && !f.startsWith('must-stay'))
    expect(current).toEqual([])
  })
})
