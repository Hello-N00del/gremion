// @vitest-environment node
// The copy of a document that is converted for publishing: comments, tracked deletions, struck and
// hidden text and the copies of left-out words are not in it, and what was left out is counted.
import { describe, it, expect } from 'vitest'
import { CASES } from '../../../../tests/helpers/odt-cases'
import {
  LINE, NO_LINE, NS, ODT_MIME, PNG, XML, at, between, changes, comment, contentXml, dropdown, heading, image, link, manifestXml, odt, p, paragraphStyle,
  region, span, stylesXml, textStyle, unzip, zip, type Parts,
} from '../../../../tests/helpers/odt'
import { OdtRefusal, type OdtRefusalReason } from './odf-package'
import { cleanOdt } from './odt-clean'

const NONE = { comments: 0, deletions: 0, insertions: 0, struck: 0, hidden: 0, indexes: 0, references: 0 }

const entries = (file: Buffer) => new Map(unzip(file).map(([name, data]) => [name, data.toString('utf8')]))
const contentOf = (file: Buffer) => entries(file).get('content.xml')!
const cleaned = (parts: Parts) => {
  const { bytes, leftOut } = cleanOdt(odt(parts))
  return { content: contentOf(bytes), styles: entries(bytes).get('styles.xml')!, leftOut, bytes }
}
/** The text of the body, blanks collapsed as a reader of the document sees them. */
const textOf = (content: string) =>
  content.slice(content.indexOf('<office:text>')).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()

function reasonOf(file: Buffer): OdtRefusalReason | 'accepted' {
  try {
    cleanOdt(file)
    return 'accepted'
  } catch (e) {
    if (e instanceof OdtRefusal) return e.reason
    throw e
  }
}

const EXPECTED: Record<keyof typeof CASES, Partial<typeof NONE>> = {
  '1': {},
  '2': { comments: 2 },
  '3': { comments: 2 },
  '4': { deletions: 2 },
  '5': { deletions: 4 },
  '6': { deletions: 1 },
  '7': { insertions: 1 },
  '8': { struck: 3 },
  '9': { struck: 3 },
  '10': { hidden: 5 },
  '11': { struck: 1, indexes: 1, references: 2 },
  '12': {},
  '13': { comments: 1, deletions: 2, insertions: 2, struck: 2, hidden: 1 },
  '14': { deletions: 1, insertions: 1 },
  '15a': { comments: 1, deletions: 2, insertions: 2, struck: 2, hidden: 1 },
  '15b': { comments: 1, deletions: 2, insertions: 2, struck: 2, hidden: 1 },
  '16': {},
  '17': { struck: 3 },
  '21': { deletions: 1, struck: 1, hidden: 1 },
  '22': { struck: 1, hidden: 1, references: 1 },
  '23': { deletions: 1, struck: 1, hidden: 1 },
}

describe.each(Object.keys(CASES) as Array<keyof typeof CASES>)('case %s', (name) => {
  const { odt: file, go, stay } = CASES[name]()

  // the converter refuses a package whose manifest names another version than content.xml
  it('names the version of the document in the manifest, as the document did', () => {
    for (const each of [file, cleanOdt(file).bytes]) {
      const version = /office:version="([^"]+)"/.exec(contentOf(each))![1]
      expect(entries(each).get('META-INF/manifest.xml')).toContain(` manifest:version="${version}"`)
    }
  })
  const result = () => cleanOdt(file)

  it('holds no word that must go, in no entry and across no element', () => {
    for (const [entry, data] of entries(result().bytes)) {
      const flat = `${data}\n${data.replace(/<[^>]*>/g, '')}`.replace(/\s+/g, '')
      for (const word of go) expect(flat.includes(word), `${word} in ${entry}`).toBe(false)
    }
  })

  it('keeps every word that must stay', () => {
    const xml = [...entries(result().bytes).values()].join('\n')
    for (const word of stay) expect(xml, word).toContain(word)
  })

  it('holds no comment and no tracked change', () => {
    for (const data of entries(result().bytes).values()) {
      expect(data).not.toMatch(/<(office:annotation|text:tracked-changes|text:change)[\s/>-]/)
    }
  })

  it('counts what it left out', () => {
    expect(result().leftOut).toEqual({ ...NONE, ...EXPECTED[name] })
  })

  it('gives the same bytes a second time, and from its own result', () => {
    const first = result().bytes
    expect(result().bytes.equals(first)).toBe(true)
    expect(cleanOdt(first).bytes.equals(first)).toBe(true)
  })
})

describe('what stays around left-out words', () => {
  it.each([
    ['LAMPEA <S>TASSEB</S> WOLKEC', 'LAMPEA WOLKEC'],
    ['LAMPEA<S> TASSEB </S>WOLKEC', 'LAMPEA WOLKEC'],
    ['LAMPEA<S> </S>WOLKEC', 'LAMPEA WOLKEC'],
    ['LAMPEA<S><text:s/></S>WOLKEC', 'LAMPEA WOLKEC'],
    ['LAM<S>TASSEB</S>PEA', 'LAMPEA'],
  ])('keeps one blank of %s', (inner, expected) => {
    const body = p(inner.replaceAll('<S>', '<text:span text:style-name="T1">').replaceAll('</S>', '</text:span>'))
    expect(textOf(cleaned({ body }).content)).toBe(expected)
  })

  it('keeps paragraphs, headings, list items, cells and rows with their styles, so no number moves', () => {
    const body = [
      heading(1, span('T1', 'TASSEB')),
      heading(1, 'LAMPEA'),
      `<text:list><text:list-item>${p('DILMAS', 'P1')}</text:list-item><text:list-item>${p('WOLKEC')}</text:list-item></text:list>`,
      `<table:table><table:table-row><table:table-cell>${p(span('T1', 'KASTOL'))}</table:table-cell></table:table-row></table:table>`,
    ].join('')
    const { content } = cleaned({ body })
    expect(content.match(/<text:h /g)).toHaveLength(2)
    expect(content.match(/<text:list-item>/g)).toHaveLength(2)
    expect(content).toContain('<text:p text:style-name="P1"/>')
    expect(content).toContain('<table:table-cell><text:p text:style-name="Standard"/></table:table-cell>')
    // nothing of the struck run is left that could strike the number of the heading
    expect(content).not.toContain('text:style-name="T1">')
  })

  it('takes a footnote of a left-out passage with it and keeps a picture of a struck paragraph', () => {
    const note = `<text:note text:id="ftn1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body>${p('HOPSEL')}</text:note-body></text:note>`
    const { content } = cleaned({
      body: p(`FARUKA ${span('T1', `TASSEB${note}`)}`) + p(`KASTOL${image('Pictures/a.png')}`, 'P1'),
      extra: [['Pictures/a.png', PNG, 'image/png']],
    })
    expect(content).not.toContain('HOPSEL')
    expect(content).toContain('Pictures/a.png')
  })

  it('takes the picture of hidden text out', () => {
    const { content, leftOut } = cleaned({ body: p('LAMPEA') + p(span('T3', image('Pictures/a.png'))), extra: [['Pictures/a.png', PNG, 'image/png']] })
    expect(content).not.toContain('draw:image')
    expect(leftOut.hidden).toBe(1)
  })

  const box = (inner: string) => `<draw:frame text:anchor-type="paragraph"><draw:text-box>${inner}</draw:text-box></draw:frame>`

  it('judges a text box by its own paragraphs', () => {
    const struck = cleaned({ body: p(`KASTOL${box(p('LAMPEA') + p('TASSEB', 'P1'))}`, 'P1') }).content
    expect(textOf(struck)).toBe('LAMPEA')
  })

  it('takes a text box of a hidden paragraph out', () => {
    expect(cleaned({ body: p('LAMPEA') + p(box(p('TASSEB')), 'P3') }).content).not.toContain('TASSEB')
  })

  it('judges a shape by its own style as well', () => {
    const shape = `<draw:custom-shape draw:style-name="gr1">${p('TASSEB')}</draw:custom-shape>`
    const { content } = cleaned({
      body: p(`LAMPEA${shape}`),
      automatic: `<style:style style:name="gr1" style:family="graphic"><style:text-properties ${LINE}/></style:style>`,
    })
    expect(content).not.toContain('TASSEB')
  })
})

describe('a table cell that lost words', () => {
  const table = (cell: string) => `<table:table><table:table-column/><table:table-row>${cell}</table:table-row></table:table>`
  const cell = (attributes: string, inner: string, element = 'table-cell') =>
    `<table:${element} table:style-name="B1" ${attributes}>${p(inner)}</table:${element}>`
  const AMOUNT = 'office:value-type="currency" office:currency="EUR" office:value="8317"'
  const PLAIN = '<table:table-cell table:style-name="B1">'
  const deletion = (stored = '') => changes(region('x', 'deletion', stored))

  it.each<[string, string]>([
    ['struck', table(cell(AMOUNT, span('T1', '8317 EUR')))],
    ['hidden', table(cell(AMOUNT, span('T3', '8317 EUR')))],
    ['deleted', deletion(p('8317 EUR')) + table(cell(AMOUNT, at('x')))],
    ['deleted between two marks', deletion() + table(cell(AMOUNT, between('x', '8317 EUR')))],
    ['struck as a whole paragraph', table(`<table:table-cell table:style-name="B1" ${AMOUNT}>${p('8317 EUR', 'P1')}</table:table-cell>`)],
    ['deleted with all around them', deletion() + p('<text:change-start text:change-id="x"/>') + table(cell(AMOUNT, '')) + p('<text:change-end text:change-id="x"/>')],
    ['in a hidden section', `<text:section text:name="s" text:display="none">${table(cell(AMOUNT, ''))}</text:section>`],
  ])('keeps no value when its words are %s', (_what, body) => {
    const { content } = cleaned({ body: p('LAMPEA') + body })
    expect(content).toContain(PLAIN)
    expect(content).not.toContain('8317')
  })

  it.each<[string, string]>([
    ['a date', 'office:value-type="date" office:date-value="8317-01-02"'],
    ['a time', 'office:value-type="time" office:time-value="PT8317H"'],
    ['a truth value', 'office:value-type="boolean" office:boolean-value="true"'],
    ['a text', 'office:value-type="string" office:string-value="TASSEB"'],
    ['a formula', 'table:formula="ooow:&lt;A1&gt;+8317" office:value-type="float" office:value="8317"'],
  ])('keeps no value of %s', (_what, attributes) => {
    const { content } = cleaned({ body: p('LAMPEA') + table(cell(attributes, span('T1', 'TASSEB'))) })
    expect(content).toContain(PLAIN)
    expect(content).not.toMatch(/8317|TASSEB|boolean-value|table:formula/)
  })

  it('keeps no value where it is covered by the cell beside it', () => {
    const { content } = cleaned({ body: p('LAMPEA') + table(cell(AMOUNT, span('T1', '8317 EUR'), 'covered-table-cell')) })
    expect(content).toContain('<table:covered-table-cell table:style-name="B1">')
    expect(content).not.toContain('8317')
  })

  const MARKED = p(`<text:bookmark-start text:name="b1"/>${span('T1', 'TASSEB')}<text:bookmark-end text:name="b1"/>`)
  const VARIABLE = '<text:variable-set text:name="v" office:value-type="string">TASSEB</text:variable-set>'
  const TEXT = 'table:formula="ooow:v" office:value-type="string" office:string-value="TASSEB"'

  it.each<[string, string]>([
    ['a cross reference', MARKED + table(cell(TEXT, '<text:bookmark-ref text:ref-name="b1">TASSEB</text:bookmark-ref>'))],
    ['a variable field', p(span('T1', VARIABLE)) + table(cell(TEXT, '<text:variable-get text:name="v">TASSEB</text:variable-get>'))],
    ['an index', MARKED + table(`<table:table-cell table:style-name="B1" ${TEXT}><text:table-of-content>${p('TASSEB')}</text:table-of-content>${p('')}</table:table-cell>`)],
    ['a cross reference in a table inside it', MARKED + table(`<table:table-cell table:style-name="B1" ${TEXT}>${table(cell(TEXT, '<text:bookmark-ref text:ref-name="b1">TASSEB</text:bookmark-ref>'))}</table:table-cell>`)],
  ])('keeps no value when what went was %s that repeated them', (_what, body) => {
    const { content } = cleaned({ body: p('LAMPEA') + body })
    expect(content).toContain(PLAIN)
    expect(content).not.toMatch(/TASSEB|table:formula/)
  })

  it('leaves a cell as it is that lost no words', () => {
    const kept = cell(AMOUNT, `8317${span('T1', ' ')}EUR`) + cell('table:formula="ooow:&lt;A1&gt;" office:value-type="float" office:value="8317"', '8317')
    const { content } = cleaned({ body: p(span('T1', 'TASSEB')) + table(kept) })
    expect(content).toContain(`<table:table-cell table:style-name="B1" ${AMOUNT}>`)
    expect(content).toContain('table:formula=')
  })
})

describe('copies of words of a paragraph that lost some', () => {
  const sequence = '<text:sequence text:ref-name="refI0" text:name="Abb">1</text:sequence>'
  const ref = (kind: string, format: string, name: string, stored: string) =>
    `<text:${kind}-ref text:reference-format="${format}" text:ref-name="${name}">${stored}</text:${kind}-ref>`

  it('takes out a reference that shows the words of a caption, and keeps one that shows its number', () => {
    const body = p(`Abb ${sequence}: ${span('T1', 'TASSEB')}`) + p(`${ref('sequence', 'caption', 'refI0', 'TASSEB')}LAMPEA ${ref('sequence', 'value', 'refI0', '1')}`)
    const { content, leftOut } = cleaned({ body })
    expect(content).not.toContain('TASSEB')
    expect(content).toContain('text:reference-format="value"')
    expect(leftOut.references).toBe(1)
  })

  it.each(['bookmark', 'reference-mark'])('takes out a reference to a single point (%s) in such a paragraph', (mark) => {
    const kind = mark === 'bookmark' ? 'bookmark' : 'reference'
    const body = heading(1, `<text:${mark} text:name="b1"/>KORVAN ${span('T1', 'TASSEB')}`) + p(`LAMPEA${ref(kind, 'text', 'b1', 'KORVAN TASSEB')}`)
    const { content, leftOut } = cleaned({ body })
    expect(content).not.toContain('TASSEB')
    expect(leftOut.references).toBe(1)
  })

  it('keeps the references to a paragraph that lost none', () => {
    const body = p(`Abb ${sequence}: <text:bookmark text:name="b1"/>WOLKEC`) + p(span('T1', 'TASSEB')) +
      p(`${ref('sequence', 'caption', 'refI0', 'WOLKEC')}${ref('bookmark', 'text', 'b1', 'WOLKEC')}`)
    expect(cleaned({ body }).leftOut.references).toBe(0)
  })

  it.each(['loext', 'text'])('takes out a %s:style-ref, which repeats the nearest heading', (prefix) => {
    const header = p(`WOLKEC <${prefix}:style-ref text:ref-name="Heading_20_1">TASSEB</${prefix}:style-ref>`)
    const { styles, leftOut } = cleaned({ body: heading(1, span('T1', 'TASSEB')) + p('LAMPEA'), header })
    expect(styles).not.toContain('TASSEB')
    expect(leftOut).toEqual({ ...NONE, struck: 1, references: 1 })
    expect(cleaned({ body: p('LAMPEA'), header }).styles).toContain('style-ref')
  })

  it('takes out the parts of a picture that lead into the document, and keeps those that lead elsewhere', () => {
    const area = (href: string) => `<draw:area-rectangle xlink:href="${href}" svg:x="0mm" svg:y="0mm" svg:width="5mm" svg:height="5mm"/>`
    const picture = image('Pictures/a.png').replace('</draw:frame>', `<draw:image-map>${area('#TASSEB|outline')}${area('https://example.org/WOLKEC')}</draw:image-map></draw:frame>`)
    const extra: Parts['extra'] = [['Pictures/a.png', PNG, 'image/png']]
    const { content } = cleaned({ body: heading(1, span('T1', 'TASSEB')) + p(picture), extra })
    expect(content).not.toContain('TASSEB')
    expect(content).toContain('WOLKEC')
    expect(cleaned({ body: p(`LAMPEA${picture}`), extra }).content).toContain('#TASSEB|outline')
  })

  it.each<[string, string, string]>([
    ['a cross reference', `<text:bookmark-start text:name="b1"/>${span('T1', 'TASSEB')}<text:bookmark-end text:name="b1"/>`, '<text:bookmark-ref text:ref-name="b1">TASSEB</text:bookmark-ref>'],
    ['a variable field', span('T1', '<text:variable-set text:name="v">TASSEB</text:variable-set>'), '<text:variable-get text:name="v">TASSEB</text:variable-get>'],
  ])('removes a link whose only word was %s, and keeps the address of one with another word', (_what, source, copy) => {
    const { content } = cleaned({
      body: p(`LAMPEA${source}`) + p(link('https://example.org/one', span('T5', copy))) + p(link('https://example.org/two', `WOLKEC ${copy}`)),
    })
    expect(content).not.toMatch(/example\.org\/one|TASSEB/)
    expect(content).toContain('example.org/two')
  })

  const declarations = (value: string) =>
    `<text:user-field-decls><text:user-field-decl office:value-type="string" office:string-value="${value}" text:name="u"/></text:user-field-decls>`
  const field = (value: string) => `<text:user-field-get text:name="u">${value}</text:user-field-get>`

  it.each<[string, string]>([
    ['struck', p(span('T1', field('TASSEB')))],
    ['deleted', changes(region('x', 'deletion', p(field('TASSEB')))) + p(at('x'))],
  ])('drops the value of a user field whose fields were all %s', (_what, fields) => {
    const before = fields.startsWith('<text:tracked') ? fields.indexOf('<text:p text:style-name="Standard"><text:change ') : 0
    const body = fields.slice(0, before) + declarations('TASSEB') + fields.slice(before) + p('LAMPEA')
    expect(cleaned({ body }).content).not.toContain('TASSEB')
  })

  it('keeps the value of a user field that only the header still shows', () => {
    const body = declarations('WOLKEC') + p(span('T1', field('WOLKEC'))) + p('LAMPEA')
    expect(cleaned({ body, header: p(field('WOLKEC')) }).content).toContain('office:string-value="WOLKEC"')
  })

  it('keeps the value of a user field that is still shown somewhere', () => {
    const body = declarations('WOLKEC') + p(span('T1', field('WOLKEC'))) + p(field('WOLKEC'))
    expect(cleaned({ body }).content).toContain('office:string-value="WOLKEC"')
  })
})

describe('what is counted', () => {
  it('counts an insertion that was deleted again as a deletion only', () => {
    const both = '<text:changed-region text:id="x"><text:deletion><text:p>TASSEB</text:p></text:deletion><text:insertion/></text:changed-region>'
    const { leftOut } = cleaned({ body: `<text:tracked-changes>${both}</text:tracked-changes>${p(`LAMPEA${at('x')}`)}` })
    expect(leftOut).toEqual({ ...NONE, deletions: 1 })
  })
})

describe('a bookmark and a reference mark of the same name', () => {
  it('are two places: the reference to the one that holds left-out words goes', () => {
    const inner = `<text:bookmark-start text:name="b"/><text:reference-mark-start text:name="b"/>x<text:reference-mark-end text:name="b"/>${span('T1', 'TASSEB')}<text:bookmark-end text:name="b"/>`
    const { content, leftOut } = cleaned({ body: p(`LAMPEA ${inner}`) + p('<text:bookmark-ref text:ref-name="b">TASSEB</text:bookmark-ref>') })
    expect(content).not.toContain('TASSEB')
    expect(leftOut).toEqual({ ...NONE, struck: 1, references: 1 })
  })
})

describe('index marks', () => {
  const marked = p('LAMPEA<text:alphabetical-index-mark text:string-value="TASSEB"/>')

  it('go once words were left out, with the words they repeat', () => {
    expect(cleaned({ body: marked + p(span('T1', 'TASSEB')) }).content).not.toContain('TASSEB')
  })

  it('stay while nothing was left out', () => {
    expect(cleaned({ body: marked }).content).toContain('text:alphabetical-index-mark')
  })
})

describe('fields that show a variable', () => {
  const set = (value: string, attributes = '') =>
    `<text:variable-set text:name="v" ${attributes} office:value-type="string" office:string-value="${value}">${value}</text:variable-set>`
  const get = (value: string) => `<text:variable-get text:name="v">${value}</text:variable-get>`
  const UNSHOWN = set('HAUSHALT', 'text:display="none"')

  it.each<[string, string]>([
    ['not displayed', p(UNSHOWN)],
    ['in a hidden paragraph', p(set('HAUSHALT'), 'P3')],
    ['in a hidden frame', p(`<draw:frame><draw:text-box>${p(set('HAUSHALT'))}</draw:text-box></draw:frame>`, 'P3')],
  ])('keeps the shown word as text where it was set %s', (_what, setter) => {
    const { content } = cleaned({ body: setter + p(`Thema ${get('HAUSHALT')}`) })
    expect(textOf(content)).toBe('Thema HAUSHALT')
    expect(content).not.toContain('text:variable-')
  })

  it('does so in the header, for a calculation, and for every variable field', () => {
    const other = '<text:variable-set text:name="w" office:value-type="string">LAMPEA</text:variable-set>'
    const sum = '<text:expression text:formula="ooow:v">HAUSHALT</text:expression>'
    const { content, styles } = cleaned({ body: p(UNSHOWN) + p(`${other} ${sum}`), header: p(get('HAUSHALT')) })
    expect(textOf(content)).toBe('LAMPEA HAUSHALT')
    expect(content + styles).not.toMatch(/text:(variable-|expression)/)
    expect(styles).toContain('HAUSHALT')
  })

  it.each<[string, string]>([
    ['struck', p(span('T1', set('TASSEB')))],
    ['deleted', changes(region('x', 'deletion', p(set('TASSEB')))) + p(at('x'))],
    ['deleted between two marks', changes(region('x', 'deletion')) + p(between('x', set('TASSEB')))],
  ])('takes out a field that repeats a value set in %s words, and keeps a later value', (_what, setter) => {
    const body = setter + p(`LAMPEA ${get('TASSEB')}`) + p(set('WOLKEC')) + p(get('WOLKEC'))
    const { content, leftOut } = cleaned({ body })
    expect(content).not.toContain('TASSEB')
    expect(textOf(content)).toBe('LAMPEA WOLKECWOLKEC')
    expect(leftOut.references).toBe(1)
  })

  it('leaves the fields as they are when no value was left out', () => {
    const { content } = cleaned({ body: p(set('LAMPEA')) + p(get('LAMPEA')) + p(span('T1', 'TASSEB')) })
    expect(content).toContain('text:variable-set')
    expect(content).toContain('text:variable-get')
  })
})

describe('form fields', () => {
  const FIELD = dropdown('TASSEB', 'WOLKEC')
  const REF = p('<text:bookmark-ref text:ref-name="b1">TASSEB</text:bookmark-ref>')
  const marked = (inner: string) => p(`LAMPEA<text:bookmark-start text:name="b1"/>${inner}<text:bookmark-end text:name="b1"/>`)

  it.each<[string, string, Partial<typeof NONE>]>([
    ['struck', marked(span('T1', FIELD)), { struck: 1 }],
    ['hidden', marked(span('T3', FIELD)), { hidden: 1 }],
    ['deleted between two marks', changes(region('x', 'deletion')) + marked(between('x', FIELD)), { deletions: 1 }],
    ['in a paragraph that a field hides', p('LAMPEA') + marked(`<text:hidden-paragraph text:is-hidden="true"/>${FIELD}`).replace('LAMPEA', ''), { hidden: 1 }],
    ['in a section that is not displayed', p('LAMPEA') + `<text:section text:name="s" text:display="none">${marked(FIELD).replace('LAMPEA', '')}</text:section>`, { hidden: 1 }],
  ])('a list to choose from goes with its entries and its copies when it is %s', (_what, body, counts) => {
    const { content, leftOut } = cleaned({ body: body + REF })
    expect(content).not.toMatch(/TASSEB|WOLKEC|<field:/)
    expect(leftOut).toEqual({ ...NONE, ...counts, references: 1 })
  })

  it('a list to choose from stays in kept text, and shows a hidden paragraph it is displayed in', () => {
    expect(cleaned({ body: p(`LAMPEA ${FIELD}`) }).content).toContain(FIELD)
    expect(cleaned({ body: p('LAMPEA') + p(span('T4', FIELD), 'P3') }).content).toContain('<text:p text:style-name="Shown1">')
  })

  it('a field around left-out words loses its settings, and keeps them around kept words', () => {
    const field = (inner: string) =>
      `<field:fieldmark-start text:name="f" field:type="vnd.oasis.opendocument.field.UNHANDLED"><field:param field:name="code" field:value="TASSEB"/></field:fieldmark-start>${inner}<field:fieldmark-end/>`
    const { content } = cleaned({ body: p(`LAMPEA ${span('T1', field('WOLKEC'))}`) })
    expect(content).not.toMatch(/TASSEB|WOLKEC/)
    expect(content.match(/field:fieldmark-(start|end)/g)).toHaveLength(2)
    expect(cleaned({ body: p(field('WOLKEC')) }).content).toContain('field:value="TASSEB"')
  })

  const START = '<field:fieldmark-start text:name="f"><field:param field:name="code" field:value="TASSEB"/></field:fieldmark-start>'
  it.each<[string, string, string]>([
    ['that starts in kept text and holds struck words', `${START}${span('T1', 'WOLKEC')}DRINOD<field:fieldmark-end/>`, 'LAMPEA DRINOD'],
    ['that starts in struck text and holds kept words only', `${span('T1', `WOLKEC${START}`)}DRINOD<field:fieldmark-end/>`, 'LAMPEA DRINOD'],
  ])('a field %s loses its settings', (_what, inner, text) => {
    const { content } = cleaned({ body: p(`LAMPEA ${inner}`) })
    expect(content).not.toMatch(/TASSEB|WOLKEC/)
    expect(textOf(content)).toBe(text)
  })

  it('text inside an element of a field is judged like any other', () => {
    const { content } = cleaned({ body: p(`LAMPEA<field:fieldmark-separator>${span('T1', 'TASSEB')}</field:fieldmark-separator>`) })
    expect(textOf(content)).toBe('LAMPEA')
  })

  const control = (inner: string) =>
    `<loext:content-control loext:drop-down="true" loext:alias="TASSEB" loext:tag="DRINOD"><loext:list-item loext:display-text="TASSEB" loext:value="KASTOL"/>${inner}</loext:content-control>`

  it.each<[string, string, string]>([
    ['whose words are struck', control(span('T1', 'TASSEB')), 'LAMPEA'],
    ['that lost some of its words', control(`WOLKEC ${span('T1', 'TASSEB')}`), 'LAMPEA WOLKEC'],
    ['in struck text', span('T1', control('TASSEB')), 'LAMPEA'],
  ])('a content control %s keeps no entry and no name', (_what, inner, text) => {
    const { content } = cleaned({ body: p(`LAMPEA ${inner}`) })
    expect(content).not.toMatch(/TASSEB|DRINOD|KASTOL/)
    expect(textOf(content)).toBe(text)
  })

  it('a content control in kept text stays as it is', () => {
    expect(cleaned({ body: p(control('TASSEB')) }).content).toContain(control('TASSEB'))
  })
})

describe('a hidden paragraph that holds shown words', () => {
  const body = p(`GUMTEC ${span('T4', 'RIFODA')}`, 'P3') + p('SEBKIN', 'P3') + p(`ORVIDA${span('T4', 'TEGNOK')}`, 'Gone')
  const common = paragraphStyle('Gone', 'text:display="none"')

  it('gets a style of its own that shows it, and a fully hidden paragraph keeps its style', () => {
    const { content } = cleaned({ body, common })
    expect(content).toContain('<text:p text:style-name="Shown1"> <text:span text:style-name="T4">RIFODA</text:span></text:p>')
    expect(content).toContain('<text:p text:style-name="P3"/>')
    expect(content).toContain('<text:p text:style-name="Shown2"><text:span text:style-name="T4">TEGNOK</text:span></text:p>')
    // the copy of an automatic style keeps its parent; a common style becomes the parent
    expect(content).toMatch(/<style:style style:name="Shown1" style:family="paragraph" style:parent-style-name="Standard"><style:text-properties text:display="true"\/>/)
    expect(content).toMatch(/<style:style style:name="Shown2" style:family="paragraph" style:parent-style-name="Gone"><style:text-properties text:display="true"\/>/)
  })

  it('takes a name that is free, the same on each run', () => {
    const parts = { body, common, automatic: textStyle('Shown1', LINE) + paragraphStyle('Shown1', LINE) }
    expect(cleaned(parts).content).toContain('<text:p text:style-name="Shown2">')
    expect(cleaned(parts).bytes.equals(cleaned(parts).bytes)).toBe(true)
  })
})

describe('a bookmark that hides its text', () => {
  const start = (name: string, hidden: boolean) => `<text:bookmark-start text:name="${name}" loext:hidden="${hidden}" loext:condition=""/>`
  const end = (name: string) => `<text:bookmark-end text:name="${name}"/>`

  it('leaves its text out, also across paragraphs, and goes with it', () => {
    const { content, leftOut } = cleaned({ body: p(`LAMPEA ${start('b', true)}TASSEB`) + p(`WOLKEC${end('b')} DRINOD`) })
    expect(textOf(content)).toBe('LAMPEA DRINOD')
    expect(content).not.toContain('text:bookmark')
    expect(leftOut).toEqual({ ...NONE, hidden: 2 })
  })

  it('keeps its text while it is shown', () => {
    expect(textOf(cleaned({ body: p(`${start('b', false)}LAMPEA${end('b')}`) }).content)).toBe('LAMPEA')
  })

  it('is refused where it starts and does not end', () => {
    expect(reasonOf(odt({ body: p(`LAMPEA${start('b', true)}TASSEB`) }))).toBe('unreadable')
  })
})

describe('a paragraph that names no style', () => {
  const unnamed = (inner: string) => `<text:p>${inner}</text:p>`
  /** The common style Standard with further properties, in place of the one every test document has. */
  const standard = (properties: string, body: string, automatic = '') =>
    zip([
      ['mimetype', ODT_MIME],
      ['content.xml', contentXml(body, automatic)],
      ['styles.xml', stylesXml().replace('<style:style style:name="Standard" style:family="paragraph"/>', `<style:style style:name="Standard" style:family="paragraph"><style:text-properties ${properties}/></style:style>`)],
    ])

  it.each<[string, string, keyof typeof NONE]>([
    ['struck', LINE, 'struck'],
    ['hidden', 'text:display="none"', 'hidden'],
  ])('is %s where the style Standard is', (_what, properties, count) => {
    const { bytes, leftOut } = cleanOdt(standard(properties, unnamed('TASSEB') + unnamed(span(count === 'struck' ? 'T2' : 'T4', 'LAMPEA'))))
    expect(textOf(contentOf(bytes))).toBe('LAMPEA')
    expect(leftOut[count]).toBe(1)
  })

  it('takes the marks of the shape it stands in first', () => {
    const shape = `<draw:custom-shape draw:style-name="gr1">${unnamed('TASSEB')}</draw:custom-shape>`
    const graphic = `<style:style style:name="gr1" style:family="graphic"><style:text-properties ${LINE}/></style:style>`
    const { bytes } = cleanOdt(standard(NO_LINE, p(`LAMPEA${shape}`), graphic))
    expect(textOf(contentOf(bytes))).toBe('LAMPEA')
  })
})

describe('conditions, fields and scripts', () => {
  const section = (attributes: string) => `<text:section text:name="s" ${attributes}>${p('TASSEB')}</text:section>`

  it('keeps a conditional section that is shown, without the condition', () => {
    const { content } = cleaned({ body: p('LAMPEA') + section('text:display="condition" text:condition="ooow:0==1" text:is-hidden="false"') })
    expect(content).toContain('TASSEB')
    expect(content).not.toContain('condition')
  })

  it('leaves out a conditional section that is hidden, and it cannot be shown again', () => {
    const { content, leftOut } = cleaned({ body: p('LAMPEA') + section('text:display="condition" text:condition="ooow:1==1" text:is-hidden="true"') })
    expect(content).not.toContain('TASSEB')
    expect(content).not.toContain('condition')
    expect(content).toContain('text:display="none"')
    expect(leftOut.hidden).toBe(1)
  })

  it('keeps the shown text of a conditional field and drops the other one', () => {
    const field = '<text:conditional-text text:condition="ooow:1==1" text:string-value-if-true="LAMPEA" text:string-value-if-false="TASSEB">LAMPEA</text:conditional-text>'
    const { content } = cleaned({ body: p(field) })
    expect(textOf(content)).toBe('LAMPEA')
    expect(content).not.toContain('TASSEB')
  })

  it('leaves out a variable that is not displayed, with its value', () => {
    const { content, leftOut } = cleaned({
      body: p('LAMPEA<text:variable-set text:name="v" text:display="none" office:value-type="string" office:string-value="TASSEB">TASSEB</text:variable-set>'),
    })
    expect(content).not.toContain('TASSEB')
    expect(leftOut.hidden).toBe(1)
  })

  it('replaces the fields of the file and of the writer by their stored text', () => {
    const fields = ['title', 'subject', 'keywords', 'description', 'initial-creator', 'creator', 'author-name', 'user-defined',
      'creation-date', 'creation-time', 'modification-date', 'modification-time', 'print-date', 'editing-duration', 'editing-cycles']
    const { content } = cleaned({ body: p(fields.map((f, i) => `<text:${f}>w${i}</text:${f}>`).join(' ')) })
    expect(textOf(content)).toBe(fields.map((_f, i) => `w${i}`).join(' '))
    expect(content).not.toContain(`<text:title>`)
    for (const f of fields) expect(content, f).not.toContain(`<text:${f}>`)
  })

  it('takes scripts, comments of the XML and processing instructions out', () => {
    const { content } = cleaned({
      body: `<!-- KASTOL --><?pi NEBRUF?>${p('LAMPEA<text:script script:language="JavaScript">TASSEB</text:script>')}<office:event-listeners><script:event-listener script:event-name="dom:load" xlink:href="vnd.sun.star.script:DILMAS"/></office:event-listeners>`,
    })
    expect(textOf(content)).toBe('LAMPEA')
    for (const word of ['TASSEB', 'KASTOL', 'NEBRUF', 'DILMAS']) expect(content).not.toContain(word)
  })
})

describe('links and content from elsewhere', () => {
  const words = span('T1', 'TASSEB')

  it('removes a link that keeps no word, and keeps the address of one that does', () => {
    const { content } = cleaned({
      body: p(`LAMPEA ${link('https://example.org/one', words)} ${link('https://example.org/two', `WOLKEC ${words}`)}`),
    })
    expect(content).not.toContain('example.org/one')
    expect(content).toContain('example.org/two')
  })

  it('takes a link into the document its address once something was left out, and not before', () => {
    const inside = p(link('#LAMPEA|outline', 'WOLKEC'))
    expect(cleaned({ body: inside }).content).toContain('#LAMPEA|outline')
    const content = cleaned({ body: inside + p(words) }).content
    expect(content).not.toContain('outline')
    expect(textOf(content)).toBe('WOLKEC')
  })

  it('removes a picture from elsewhere with its frame and keeps the text of a linked section', () => {
    const { content } = cleaned({
      body:
        p(`LAMPEA${image('https://example.org/TASSEB.png')}${image('../WOLKEC.png')}`) +
        `<text:section text:name="s"><text:section-source xlink:href="https://example.org/KASTOL.odt"/>${p('NEBRUF')}</text:section>`,
    })
    expect(content).not.toMatch(/draw:frame|TASSEB|WOLKEC|KASTOL|section-source/)
    expect(content).toContain('NEBRUF')
  })

  it('takes the copies of a heading a passage was deleted from', () => {
    const body = [
      `<text:tracked-changes><text:changed-region text:id="x"><text:deletion><text:p>TASSEB</text:p></text:deletion></text:changed-region></text:tracked-changes>`,
      heading(1, '<text:bookmark-start text:name="b1"/>KORVAN<text:change text:change-id="x"/><text:bookmark-end text:name="b1"/>'),
      p('CEMPUR <text:bookmark-ref text:ref-name="b1">KORVAN TASSEB</text:bookmark-ref>'),
    ].join('')
    const { content, styles, leftOut } = cleaned({ body, header: p('<text:chapter text:display="name">KORVAN TASSEB</text:chapter>') })
    expect(content + styles).not.toContain('TASSEB')
    expect(leftOut.references).toBe(2)
  })

  it('keeps a cross reference to words that are all there when another reference to them was left out', () => {
    const ref = '<text:bookmark-ref text:ref-name="b1">KORVAN</text:bookmark-ref>'
    const body = heading(1, '<text:bookmark-start text:name="b1"/>KORVAN<text:bookmark-end text:name="b1"/>') +
      p(`CEMPUR ${span('T1', ref)}`) + p(`NOKTAB ${ref}`)
    const { content, leftOut } = cleaned({ body })
    expect(content.match(/text:bookmark-ref /g)).toHaveLength(1)
    expect(leftOut.references).toBe(0)
  })

  it('keeps an index and a cross reference when nothing was left out, a comment apart', () => {
    const body = [
      `<text:table-of-content text:name="i"><text:index-body>${p('DASLIM')}</text:index-body></text:table-of-content>`,
      heading(1, '<text:bookmark-start text:name="b1"/>KORVAN<text:bookmark-end text:name="b1"/>'),
      p('CEMPUR <text:bookmark-ref text:ref-name="b1">KORVAN</text:bookmark-ref><office:annotation><text:p>ZAFTIR</text:p></office:annotation>'),
    ].join('')
    const { content, leftOut } = cleaned({ body, header: p('<text:chapter text:display="name">KORVAN</text:chapter>') })
    expect(content).toContain('DASLIM')
    expect(content).toContain('text:bookmark-ref')
    expect(leftOut).toEqual({ ...NONE, comments: 1 })
  })

  it('keeps a cross reference to words that are all there, and the chapter name, when only the body lost words', () => {
    const body = [
      heading(1, '<text:bookmark-start text:name="b1"/>KORVAN<text:bookmark-end text:name="b1"/>'),
      p(`CEMPUR <text:bookmark-ref text:ref-name="b1">KORVAN</text:bookmark-ref> ${words}`),
    ].join('')
    const { content, styles, leftOut } = cleaned({ body, header: p('<text:chapter text:display="name">KORVAN</text:chapter>') })
    expect(content).toContain('text:bookmark-ref')
    expect(styles).toContain('text:chapter')
    expect(leftOut.references).toBe(0)
  })
})

describe('what is refused', () => {
  it.each(['object', 'object-ole', 'plugin', 'applet', 'floating-frame'])('an embedded draw:%s', (element) => {
    expect(reasonOf(odt({ body: p(`LAMPEA<draw:frame><draw:${element} xlink:href="./Object 1"/></draw:frame>`) }))).toBe('embedded')
  })

  it.each<[string, Buffer]>([
    ['no word at all', odt({ body: p('') })],
    ['only a comment', odt({ body: p(comment('ZAFTIR')) })],
    ['no bytes', Buffer.alloc(0)],
  ])('a document with %s as empty', (_what, file) => {
    expect(reasonOf(file)).toBe('empty')
  })

  it.each<[string, Buffer]>([
    ['every word struck', odt({ body: p(span('T1', 'LAMPEA')) + p('TASSEB', 'P1') })],
    ['every word hidden', odt({ body: p('LAMPEA', 'P3') })],
    ['every word deleted', odt({ body: changes(region('x', 'deletion', p('LAMPEA'))) + p(at('x')) })],
  ])('a document with %s as one where all was left out', (_what, file) => {
    expect(reasonOf(file)).toBe('allLeftOut')
  })

  it('accepts a document that is only a picture', () => {
    expect(reasonOf(odt({ body: p(image('Pictures/a.png')), extra: [['Pictures/a.png', PNG, 'image/png']] }))).toBe('accepted')
  })

  const withContent = (content: Buffer | string) =>
    zip([['mimetype', ODT_MIME], ['content.xml', content], ['META-INF/manifest.xml', manifestXml([['content.xml', 'text/xml']])]])
  const plain = contentXml(p('LAMPEA'))

  it.each<[string, Buffer | string]>([
    ['a document type declaration', plain.replace('?>\n', '?>\n<!DOCTYPE office:document-content [<!ENTITY a "b">]>')],
    ['UTF-16', Buffer.from(`\uFEFF${plain}`, 'utf16le')],
    ['UTF-16 without a byte order mark', Buffer.from(plain, 'utf16le')],
    ['a NUL character', contentXml(p('LAMPEA\u0000'))],
    ['bytes that are no UTF-8', Buffer.concat([Buffer.from(plain), Buffer.from([0xff])])],
    ['XML that does not close', plain.replace('</office:body>', '')],
    ['XML that has to be repaired', plain.replace('office:version="1.3"', 'office:version=1.3')],
    ['a change that nothing describes', contentXml(p('LAMPEA<text:change text:change-id="x"/>'))],
    ['a change that starts and does not end', contentXml(`<text:tracked-changes><text:changed-region text:id="x"><text:insertion/></text:changed-region></text:tracked-changes>${p('LAMPEA<text:change-start text:change-id="x"/>')}`)],
    ['a change that ends and did not start', contentXml(`<text:tracked-changes><text:changed-region text:id="x"><text:deletion/></text:changed-region></text:tracked-changes>${p('LAMPEA<text:change-end text:change-id="x"/>')}`)],
    ['a list of changes inside a change', contentXml(`<text:tracked-changes><text:changed-region text:id="x"><text:deletion><text:tracked-changes/></text:deletion></text:changed-region></text:tracked-changes>${p('LAMPEA')}`)],
    ['a change of an unknown kind', contentXml(`<text:tracked-changes><text:changed-region text:id="x"/></text:tracked-changes>${p('LAMPEA')}`)],
    ['elements nested too deep', contentXml(p(`${'<text:span>'.repeat(200)}LAMPEA${'</text:span>'.repeat(200)}`))],
    ['a run that names more styles than any editor does', contentXml(p(`<text:span text:class-names="${'T5 '.repeat(100)}">LAMPEA</text:span>`))],
    ['too many elements', contentXml(p(`LAMPEA${'<text:s/>'.repeat(100_000)}`))],
  ])('%s', (_what, content) => {
    expect(reasonOf(withContent(content))).toBe('unreadable')
  })

  it('reads a byte order mark and a replacement character as what they are', () => {
    expect(reasonOf(withContent(`\uFEFF${contentXml(p('LAMPEA \uFFFD'))}`))).toBe('accepted')
  })
})

describe('the written XML', () => {
  it('says what the file said, where nothing was to change', () => {
    const { odt: file } = CASES['14']()
    const before = entries(file).get('styles.xml')!
    const after = entries(cleanOdt(file).bytes).get('styles.xml')!
    const body = (xml: string) => xml.slice(xml.indexOf('<office:document-styles')).replaceAll('&apos;', "'").trim()
    expect(body(after)).toBe(body(before))
  })

  it('keeps line breaks and tabs in an attribute', () => {
    const { bytes } = cleaned({ body: p('LAMPEA<draw:frame draw:name="a&#10;b&#9;c"><draw:text-box/></draw:frame>') })
    expect(contentOf(cleanOdt(bytes).bytes)).toBe(contentOf(bytes))
    expect(contentOf(bytes)).not.toContain('"a b c"')
  })

  it('reads and writes content.xml of 10 MB in seconds', () => {
    const unit = `<text:p text:style-name="Standard">${'wort '.repeat(60)}<text:span text:style-name="T1">weg</text:span> ${'wort '.repeat(60)}</text:p>`
    const body = unit.repeat(Math.floor((10 * 1024 * 1024 - 16_384) / unit.length))
    const file = odt({ body })
    const started = performance.now()
    const { leftOut } = cleanOdt(file)
    expect(performance.now() - started).toBeLessThan(30_000)
    expect(leftOut.struck).toBeGreaterThan(14_000)
  }, 60_000)
})

// The work blocks the process: it grows with the size of a file, not with its square.
const [SPANS_RUNS, BOX_RUNS, LOST_RUNS] = [99_000, 98_000, 99_000]
const [PICTURES, STYLED, LEADING] = [66_000, 5_000, 48_000]
describe('a file that repeats one thing many times', () => {
  const seconds = (file: Buffer) => {
    const started = performance.now()
    cleanOdt(file)
    return (performance.now() - started) / 1000
  }
  const many = (count: number, one: (i: number) => string) => Array.from({ length: count }, (_, i) => one(i)).join('')

  it('many changes that are open at once, in no more than twice the time they take one after another', () => {
    const regions = many(14_000, (i) => `<text:changed-region text:id="c${i}"><text:insertion/></text:changed-region>`)
    const start = (i: number) => `<text:change-start text:change-id="c${i}"/>a`
    const end = (i: number) => `<text:change-end text:change-id="c${i}"/>`
    const file = (inner: string) => odt({ body: `<text:tracked-changes>${regions}</text:tracked-changes>${p(inner)}` })
    const alone = seconds(file(many(14_000, (i) => start(i) + end(i))))
    expect(seconds(file(many(14_000, start) + many(14_000, end)))).toBeLessThan(2 * alone)
  }, 60_000)

  it('many marked ranges around many left-out runs, in no more than a few times what each takes alone', () => {
    const starts = many(17_000, (i) => `<text:bookmark-start text:name="b${i}"/>`)
    const ends = many(17_000, (i) => `<text:bookmark-end text:name="b${i}"/>`)
    const runs = many(17_000, () => span('T1', 'a') + 'b')
    const alone = seconds(odt({ body: p(`a${starts}${ends}`) })) + seconds(odt({ body: p(runs) }))
    expect(seconds(odt({ body: p(starts + runs + ends) }))).toBeLessThan(2.5 * alone)
  }, 60_000)

  it('a long chain of parent styles under many runs', () => {
    const common = many(3_000, (i) => textStyle(`S${i}`, 'fo:font-weight="bold"', i ? `S${i - 1}` : undefined))
    expect(seconds(odt({ body: p(many(10_000, () => span('S2999', 'a'))), common }))).toBeLessThan(5)
  }, 60_000)

// as many names as one element may list, on each of many elements around one another
  const names = Array.from({ length: 32 }, (_, i) => `n${i}`).join(' ')
  const deep = (open: string, inner: string, close: string, levels: number) => open.repeat(levels) + inner + close.repeat(levels)
  const NAMING = `<text:span text:style-name="${names}" text:class-names="${names}" text:visited-style-name="${names}">`

  it('runs inside spans nested deep, each naming many styles', () => {
    const body = p(deep(NAMING, 'a<text:s/>'.repeat(SPANS_RUNS), '</text:span>', 150))
    expect(seconds(odt({ body }))).toBeLessThan(15)
  }, 120_000)

  it('runs inside text boxes nested deep, each naming many styles', () => {
    const open = `<text:p text:style-name="Standard"><draw:frame draw:style-name="${names}" draw:text-style-name="${names}"><draw:text-box>`
    const body = deep(open, p('a<text:s/>'.repeat(BOX_RUNS)), '</draw:text-box></draw:frame></text:p>', 60)
    expect(seconds(odt({ body }))).toBeLessThan(15)
  }, 120_000)

  it('spans nested deep that are all left out', () => {
    const body = p('LAMPEA') + p(deep('<text:span text:style-name="T1">', 'a<text:s/>'.repeat(LOST_RUNS), '</text:span>', 190))
    expect(seconds(odt({ body }))).toBeLessThan(15)
  }, 120_000)

  it('many pictures from elsewhere in one frame', () => {
    const body = p(`LAMPEA<draw:frame>${'<draw:image xlink:href="https://example.org/a.png"/>'.repeat(PICTURES)}</draw:frame>`)
    expect(seconds(odt({ body }))).toBeLessThan(5)
  }, 120_000)

  it('many hidden paragraphs that each need a style of their own', () => {
    const automatic = many(4_000, (i) => paragraphStyle(`H${i}`, 'text:display="none"'))
    const body = many(4_000, (i) => p(span('T4', 'a'), `H${i}`))
    expect(seconds(odt({ body, automatic }))).toBeLessThan(5)
  }, 60_000)

  it('many hidden paragraphs beside many elements before the styles, in no more than a few times what each takes alone', () => {
    const file = (hidden: number, leading: number) => {
      const automatic = many(hidden, (i) => paragraphStyle(`H${i}`, 'text:display="none"'))
      const content = contentXml(p('LAMPEA') + many(hidden, (i) => p(span('T4', 'a'), `H${i}`)), automatic)
        .replace('<office:automatic-styles>', `${'<office:scripts/>'.repeat(leading)}<office:automatic-styles>`)
      return zip([['mimetype', ODT_MIME], ['content.xml', content]])
    }
    expect(seconds(file(STYLED, LEADING))).toBeLessThan(2.5 * (seconds(file(STYLED, 0)) + seconds(file(0, LEADING))))
  }, 120_000)

  it('blanks in spans nested deep, in no more than a few times the time they take in one span', () => {
    const blanks = (levels: number) => odt({ body: p('LAMPEA') + p(deep('<text:span text:style-name="T1">', ` ${'<text:s/>'.repeat(98_000)}`, '</text:span>', levels)) })
    expect(seconds(blanks(195))).toBeLessThan(2.5 * seconds(blanks(1)))
  }, 120_000)

  it('is refused where it declares more namespaces than any editor does', () => {
    const declaring = (count: number) =>
      zip([['mimetype', ODT_MIME], ['content.xml', contentXml(p('LAMPEA')).replace('office:version="1.3">', `office:version="1.3"${many(count, (i) => ` xmlns:n${i}="u"`)}>`)]])
    expect(reasonOf(declaring(400))).toBe('accepted')
    expect(reasonOf(declaring(501))).toBe('unreadable')
  })
})

describe('files of a package', () => {
  it('are only those of the short list', () => {
    const { odt: file } = CASES['12']()
    expect([...entries(cleanOdt(file).bytes).keys()]).toEqual(['mimetype', 'content.xml', 'styles.xml', 'META-INF/manifest.xml'])
  })

  it('lose the links to embedded fonts, which are left behind', () => {
    const fonts = `${XML}<office:document-styles ${NS}><office:font-face-decls><style:font-face style:name="f"><svg:font-face-src><svg:font-face-uri xlink:href="Fonts/TASSEB.ttf"/></svg:font-face-src></style:font-face></office:font-face-decls></office:document-styles>`
    const file = zip([['mimetype', ODT_MIME], ['content.xml', contentXml(p('LAMPEA'))], ['styles.xml', fonts], ['Fonts/TASSEB.ttf', 'x']])
    expect(entries(cleanOdt(file).bytes).get('styles.xml')).not.toContain('TASSEB')
  })

  it('refuses parents of a style that go round in a circle', () => {
    const file = zip([
      ['mimetype', ODT_MIME],
      ['content.xml', contentXml(p(span('A', 'LAMPEA')))],
      ['styles.xml', stylesXml({ common: textStyle('A', 'fo:font-weight="bold"', 'B') + textStyle('B', 'fo:font-weight="bold"', 'A') })],
    ])
    expect(reasonOf(file)).toBe('unreadable')
  })
})

// content.xml, styles.xml and settings.xml are held at the same time and share one budget of 200,000
// of the characters < > = &
describe('the markup budget of a document', () => {
  const BUDGET = 200_000
  const markup = (...texts: string[]) => texts.join('').match(/[<>=&]/g)?.length ?? 0
  /** Adds that much markup to a part, as text: each `&amp;` holds one of the counted characters. */
  const amounts = (count: number) => '&amp;'.repeat(count)
  const settingsXml = (inner: string) => `${XML}<office:document-settings ${NS}><office:settings>${inner}</office:settings></office:document-settings>`
  const file = (content: number, styles: number, settings: number) => {
    const parts = {
      'content.xml': contentXml(p(`LAMPEA${amounts(content)}`)),
      'styles.xml': stylesXml({ header: p(`TASSEB${amounts(styles)}`) }),
      'settings.xml': settingsXml(amounts(settings)),
    }
    return { odt: zip([['mimetype', ODT_MIME], ...Object.entries(parts)]), markup: markup(...Object.values(parts)) }
  }
  /** What the three parts hold before anything is added. */
  const bare = file(0, 0, 0).markup
  const half = 110_000

  it.each<[string, [number, number, number]]>([
    ['content.xml', [half, 0, 0]],
    ['styles.xml', [0, half, 0]],
    ['settings.xml', [0, 0, half]],
  ])('leaves room for a large %s', (_part, added) => {
    expect(reasonOf(file(...added).odt)).toBe('accepted')
  })

  it.each<[string, (rest: number) => [number, number, number]]>([
    ['content.xml and styles.xml', (rest) => [half, rest, 0]],
    ['content.xml and settings.xml', (rest) => [half, 0, rest]],
    ['styles.xml and settings.xml', (rest) => [0, half, rest]],
  ])('is shared by %s', (_parts, added) => {
    const full = file(...added(BUDGET - bare - half))
    expect(full.markup).toBe(BUDGET)
    expect(reasonOf(full.odt)).toBe('accepted')
    expect(reasonOf(file(...added(BUDGET - bare - half + 1)).odt)).toBe('unreadable')
  })
})

describe('a style that a file defines twice', () => {
  const twice = (name: string, first: string, second: string) => textStyle(name, first) + textStyle(name, second)
  const BOLD = 'fo:font-weight="bold"'

  it.each<[string, string, string]>([
    ['the first', LINE, NO_LINE],
    ['the second', NO_LINE, LINE],
  ])('is struck where %s definition says so', (_which, first, second) => {
    const { content, leftOut } = cleaned({ body: p(`LAMPEA ${span('D1', 'TASSEB')}`), automatic: twice('D1', first, second) })
    expect(textOf(content)).toBe('LAMPEA')
    expect(leftOut).toEqual({ ...NONE, struck: 1 })
  })

  it('is struck in styles.xml as well', () => {
    const { styles } = cleaned({ body: p('LAMPEA'), header: p(`WOLKEC ${span('D1', 'DRINOD')}`), pageStyles: twice('D1', LINE, NO_LINE) })
    expect(styles).not.toContain('DRINOD')
    expect(styles).toContain('WOLKEC')
  })

  it('is hidden where one definition says so', () => {
    const { content, leftOut } = cleaned({
      body: p(`LAMPEA ${span('D1', 'TASSEB')}`),
      automatic: twice('D1', 'text:display="none"', 'text:display="true"'),
    })
    expect(textOf(content)).toBe('LAMPEA')
    expect(leftOut).toEqual({ ...NONE, hidden: 1 })
  })

  // a definition that says nothing means "as around it", and one of the two readings is then struck
  it('is struck within a struck paragraph where one definition says nothing', () => {
    const { content } = cleaned({
      body: p(`${span('T2', 'LAMPEA')} ${span('D1', 'TASSEB')}`, 'P1'),
      automatic: twice('D1', BOLD, NO_LINE),
    })
    expect(textOf(content)).toBe('LAMPEA')
  })

  it('is not struck where no definition says so', () => {
    const { content, leftOut } = cleaned({ body: p(`LAMPEA ${span('D1', 'TASSEB')}`), automatic: twice('D1', BOLD, NO_LINE) })
    expect(textOf(content)).toBe('LAMPEA TASSEB')
    expect(leftOut).toEqual(NONE)
  })

  it('takes no longer for many definitions and many runs than for one definition', () => {
    const seconds = (document: Buffer) => {
      const started = performance.now()
      cleanOdt(document)
      return (performance.now() - started) / 1000
    }
    const runs = p(span('D1', 'a').repeat(10_000))
    const file = (definitions: number) => odt({ body: runs, automatic: textStyle('D1', BOLD).repeat(definitions) })
    expect(seconds(file(10_000))).toBeLessThan(3 * seconds(file(1)) + 2)
  }, 120_000)
})
