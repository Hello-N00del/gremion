// TEMPORARY, never merged: the invented documents of the conversion proof
// (.github/workflows/proof-document-convert.yml). The words mean nothing, and each stands in one place. The
// zip writer and reader are the proof's own.
import { crc32, inflateRawSync } from 'node:zlib'

export type Entry = [name: string, data: Buffer | string]
/** A document as it goes to the converter, with the words to look for in what comes back. */
export interface Source {
  odt: Buffer
  words: string[]
}

/** Every entry stored, in the order given. */
export function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, content] of entries) {
    const data = Buffer.from(content)
    const nameBytes = Buffer.from(name, 'utf8')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    locals.push(local, nameBytes, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc32(data), 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

/** The entries of a zip the converter wrote (stored or deflated). */
export function unzip(file: Buffer): Array<[string, Buffer]> {
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0) throw new Error('the answer is not a zip')
  let at = file.readUInt32LE(end + 16)
  const out: Array<[string, Buffer]> = []
  for (let i = 0; i < file.readUInt16LE(end + 10); i++) {
    const method = file.readUInt16LE(at + 10)
    const size = file.readUInt32LE(at + 20)
    const nameLength = file.readUInt16LE(at + 28)
    const local = file.readUInt32LE(at + 42)
    const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28)
    const data = file.subarray(start, start + size)
    out.push([file.toString('utf8', at + 46, at + 46 + nameLength), method === 0 ? data : inflateRawSync(data)])
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32)
  }
  return out
}

/** The words of the proof are the runs of six or more capitals. */
export const wordsOf = (...texts: string[]): string[] => [
  ...new Set(texts.join(' ').match(/(?<![A-Za-zÄÖÜäöü])[A-ZÄÖÜ]{6,}(?![a-zäöü])/g) ?? [])
]

const ODT = 'application/vnd.oasis.opendocument.text'
const NS = [
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"',
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"',
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"',
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"',
  'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"',
  'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"',
  'xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"',
  'xmlns:xlink="http://www.w3.org/1999/xlink"',
  'xmlns:dc="http://purl.org/dc/elements/1.1/"',
  'xmlns:ooow="http://openoffice.org/2004/writer"',
  'office:version="1.3"'
].join(' ')
const XML = '<?xml version="1.0" encoding="UTF-8"?>\n'

// One set of automatic text and paragraph styles for every hand-made document.
const textStyle = (name: string, properties: string) =>
  `<style:style style:name="${name}" style:family="text"><style:text-properties ${properties}/></style:style>`
const paragraphStyle = (name: string, properties: string, parent = 'Standard') =>
  `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:text-properties ${properties}/></style:style>`
const LINE = 'style:text-line-through-style="solid" style:text-line-through-type="single"'
const NO_LINE = 'style:text-line-through-style="none" style:text-line-through-type="none"'
const AUTOMATIC = [
  textStyle('T1', LINE),
  textStyle('T2', NO_LINE),
  textStyle('T3', 'text:display="none"'),
  textStyle('T4', 'text:display="true"'),
  textStyle('T5', 'fo:font-weight="bold"'),
  paragraphStyle('P1', LINE),
  paragraphStyle('P2', LINE),
  paragraphStyle('P3', 'text:display="none"'),
  '<text:list-style style:name="L1"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."/></text:list-style>'
].join('')

const headingStyle = (level: number) =>
  `<style:style style:name="Heading_20_${level}" style:display-name="Heading ${level}" style:family="paragraph" style:parent-style-name="Standard" style:default-outline-level="${level}"/>`
const COMMON = [
  '<style:style style:name="Standard" style:family="paragraph"/>',
  headingStyle(1),
  headingStyle(2),
  '<text:outline-style style:name="Outline"><text:outline-level-style text:level="1" style:num-format="1"/><text:outline-level-style text:level="2" style:num-format="1" text:display-levels="2"/></text:outline-style>'
].join('')
const PAGE =
  '<style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="210mm" fo:page-height="297mm" fo:margin="20mm"/><style:header-style/><style:footer-style/></style:page-layout>'

interface Parts {
  body: string
  /** further common styles */
  common?: string
  /** automatic styles of styles.xml */
  pageStyles?: string
  header?: string
  footer?: string
  meta?: string
  extra?: Array<[name: string, data: Buffer | string, mediaType: string]>
}

export function odt(parts: Parts): Source {
  const content = `${XML}<office:document-content ${NS}><office:automatic-styles>${AUTOMATIC}</office:automatic-styles><office:body><office:text>${parts.body}</office:text></office:body></office:document-content>`
  const master = `${parts.header ? `<style:header>${parts.header}</style:header>` : ''}${parts.footer ? `<style:footer>${parts.footer}</style:footer>` : ''}`
  const styles = `${XML}<office:document-styles ${NS}><office:styles>${COMMON}${parts.common ?? ''}</office:styles><office:automatic-styles>${PAGE}${parts.pageStyles ?? ''}</office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1">${master}</style:master-page></office:master-styles></office:document-styles>`
  const files: Array<[string, Buffer | string, string]> = [
    ['content.xml', content, 'text/xml'],
    ['styles.xml', styles, 'text/xml'],
    ...(parts.meta
      ? [['meta.xml', `${XML}<office:document-meta ${NS}><office:meta>${parts.meta}</office:meta></office:document-meta>`, 'text/xml'] as [string, string, string]]
      : []),
    ...(parts.extra ?? [])
  ]
  const entry = (path: string, type: string) => `<manifest:file-entry manifest:full-path="${path}" manifest:media-type="${type}"/>`
  const manifest = `${XML}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">${entry('/', ODT)}${files.map(([name, , type]) => entry(name, type)).join('')}</manifest:manifest>`
  return {
    odt: zip([['mimetype', ODT], ...files.map(([name, data]) => [name, data] as Entry), ['META-INF/manifest.xml', manifest]]),
    words: wordsOf(...files.map(([, data]) => data.toString()))
  }
}

const p = (inner: string, style = 'Standard') => `<text:p text:style-name="${style}">${inner}</text:p>`
const span = (style: string, inner: string) => `<text:span text:style-name="${style}">${inner}</text:span>`
const heading = (level: number, inner: string) =>
  `<text:h text:style-name="Heading_20_${level}" text:outline-level="${level}">${inner}</text:h>`
const cells = (...inner: string[]) =>
  `<table:table table:name="Table1"><table:table-column table:number-columns-repeated="${inner.length}"/><table:table-row>${inner.map((c) => `<table:table-cell office:value-type="string">${c}</table:table-cell>`).join('')}</table:table-row></table:table>`
const footnote = (inner: string) =>
  `<text:note text:id="ftn1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body>${p(inner)}</text:note-body></text:note>`
const when = '2026-01-01T10:00:00'
const comment = (inner: string, author = '', name = '') =>
  `<office:annotation${name ? ` office:name="${name}"` : ''}>${author ? `<dc:creator>${author}</dc:creator>` : ''}<dc:date>${when}</dc:date>${p(inner)}</office:annotation>`
const region = (id: string, kind: 'deletion' | 'insertion' | 'format-change', stored = '', author = '') =>
  `<text:changed-region xml:id="${id}" text:id="${id}"><text:${kind}><office:change-info><dc:creator>${author}</dc:creator><dc:date>${when}</dc:date></office:change-info>${stored}</text:${kind}></text:changed-region>`
const changes = (...regions: string[]) => `<text:tracked-changes>${regions.join('')}</text:tracked-changes>`
const at = (id: string) => `<text:change text:change-id="${id}"/>`
const between = (id: string, inner: string) =>
  `<text:change-start text:change-id="${id}"/>${inner}<text:change-end text:change-id="${id}"/>`
const link = (href: string, inner: string) => `<text:a xlink:type="simple" xlink:href="${href}">${inner}</text:a>`

// a black square of 4 by 4 points
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAAAAACMmsGiAAAAC0lEQVR4nGNgwAQAABQAAX3+Hu4AAAAASUVORK5CYII=', 'base64')

const properties = (title: string, subject: string, keyword: string, description: string, first: string, last: string, own: string) =>
  `<dc:title>${title}</dc:title><dc:subject>${subject}</dc:subject><meta:keyword>${keyword}</meta:keyword><dc:description>${description}</dc:description><meta:initial-creator>${first}</meta:initial-creator><dc:creator>${last}</dc:creator><meta:user-defined meta:name="Extra">${own}</meta:user-defined>`

/** The hand-made documents, by case number. Cases 13 to 15 are written by the converter, see below. */
export const handMade: Record<number, () => Source> = {
  1: () =>
    odt({
      header: p('GRIBOM'),
      body: [
        heading(1, 'LAMPEA'),
        heading(2, 'TASSEB'),
        p('MÜRÖLÄ'),
        `<text:list text:style-name="L1"><text:list-item>${p('WOLKEC')}</text:list-item><text:list-item>${p('DRINOD')}</text:list-item></text:list>`,
        cells(p('PRAVEF'), p('SUMBOG')),
        p(`FARUKA${footnote('HOPSEL')}`),
        p('<draw:frame draw:name="Picture1" text:anchor-type="as-char" svg:width="10mm" svg:height="10mm"><draw:image xlink:href="Pictures/dot.png" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame>')
      ].join(''),
      extra: [['Pictures/dot.png', PNG, 'image/png']]
    }),
  2: () =>
    odt({
      body: [
        p(`BEMIRA ${comment('ZAFTIR', 'QUENDO')} LUDOKE`),
        p(`RASPUM ${comment('MIBLOR', 'HEKSAN', 'c2')}SEGLIN<office:annotation-end office:name="c2"/> TOVRAK`)
      ].join('')
    }),
  3: () => odt({ body: p(`DULPAS ${comment('HTML:&lt;p&gt;VERKOL&lt;/p&gt;')} ${comment('&lt;!--JUNTEB--&gt;')} FIGRAN`) }),
  4: () =>
    odt({
      body: [
        changes(region('c1', 'deletion', p('PIRNET'), 'TRIMOK'), region('c2', 'deletion', p('QUASTI') + p('LOBRUN'))),
        p(`BOSKAL ${at('c1')} GOMVUS`),
        p(`MELDOR ${at('c2')} SERVIK`)
      ].join('')
    }),
  5: () =>
    odt({
      header: changes(region('h1', 'deletion', p('IVAPOR'))) + p(`RUNDAS ${at('h1')}`),
      footer: changes(region('f1', 'deletion', p('ZUTHIN'))) + p(`CLOMBE ${at('f1')}`),
      body: [
        changes(region('c1', 'deletion', p('OBSGAR')), region('c2', 'deletion', p('ASKOVI'))),
        cells(p(`NAPTUL ${at('c1')}`), p('FLIMEK')),
        p(`KRAMPO${footnote(`YELTUD ${at('c2')}`)}`)
      ].join('')
    }),
  6: () =>
    odt({
      body: changes(region('c1', 'deletion')) + p(`HUPLOM ${between('c1', 'DETRAV')} GINSOR`)
    }),
  7: () =>
    odt({
      body:
        changes(region('c1', 'insertion'), region('c2', 'format-change')) +
        p(`PELVAT ${between('c1', 'BRUKON')} ${between('c2', span('T5', 'SOLTIG'))} WEMPAD`)
    }),
  8: () =>
    odt({
      common: paragraphStyle('Base', LINE) + textStyle('MarkBase', LINE) + '<style:style style:name="MarkChild" style:family="text" style:parent-style-name="MarkBase"/>',
      body: [
        p(`MOVRIC ${span('T1', 'KASTOL')}`),
        p(`ORVIDA ${span('MarkChild', 'NEBRUF')}`),
        p('DILMAS', 'Base'),
        p('TEGNOK')
      ].join('')
    }),
  9: () =>
    odt({
      // the same style name as in content.xml, with other properties
      pageStyles: paragraphStyle('P1', NO_LINE),
      header: p('MIRTON', 'P1'),
      body: [p(`FRULEN ${span('T2', 'BADOXI')} SUNGET`, 'P2'), p('COVLAP', 'P1'), p('PADREK')].join('')
    }),
  10: () =>
    odt({
      body: [
        p(`WABSOL ${span('T3', 'HENKUR')}`),
        `<text:section text:name="Section1" text:display="none">${p('LOTSAF')}</text:section>`,
        p('<text:hidden-paragraph text:condition="ooow:1==1" text:is-hidden="true"/>VOXNEM'),
        p('<text:hidden-text text:condition="ooow:1==1" text:string-value="JARPUL" text:is-hidden="true">JARPUL</text:hidden-text>'),
        p(`GUMTEC ${span('T4', 'RIFODA')}`, 'P3'),
        p('SEBKIN')
      ].join('')
    }),
  11: () =>
    odt({
      header: p('<text:chapter text:display="name" text:outline-level="1">ETSOVU</text:chapter>'),
      body: [
        `<text:table-of-content text:name="Index1" text:protected="true"><text:table-of-content-source text:outline-level="10"/><text:index-body>${p('DASLIM<text:tab/>1')}${p('PUNTEK<text:tab/>1')}</text:index-body></text:table-of-content>`,
        heading(1, `<text:bookmark-start text:name="b1"/>${span('T1', 'KORVAN')}<text:bookmark-end text:name="b1"/>`),
        p('CEMPUR <text:bookmark-ref text:reference-format="text" text:ref-name="b1">AMBRIS</text:bookmark-ref>'),
        p(link('#KORVAN|outline', 'LIVGAR')),
        heading(1, 'NOKTAB')
      ].join('')
    }),
  12: () => {
    const older = odt({ body: p('IRMAST') })
    const list = `${XML}<VL:version-list xmlns:VL="http://openoffice.org/2001/versions-list" xmlns:dc="http://purl.org/dc/elements/1.1/"><VL:version-entry VL:title="Version1" VL:comment="HOLVEN" VL:creator="" dc:date-time="${when}"/></VL:version-list>`
    return odt({
      meta: properties('SARBUN', 'KOMETI', 'PLOVAN', 'DRAXIL', 'UNGERA', 'FOSPIT', 'BELQUO'),
      body: p('VIRGEL'),
      extra: [
        ['VersionList.xml', list, 'text/xml'],
        ['Versions/Version1', older.odt, '']
      ]
    })
  },
  16: () =>
    odt({
      meta: properties('BINGAS', 'CRUVEL', 'MAFTIN', 'ORPHEL', 'STUBRA', 'KLEVON', 'WIMBRA'),
      header: p('<text:title>JOLTAR</text:title>'),
      body: p('GONDIL')
    }),
  17: () =>
    odt({
      body: [
        p(`NIRBOL ${link('mailto:ADREMO@example.org', span('T1', 'PRELUK'))}`),
        p(link('https://example.org/SCHOTA', span('T1', 'VUNTAM'))),
        p(link('https://example.org/LEBRIK', `DOSVEN ${span('T1', 'HALMOT')}`))
      ].join('')
    })
}

/** The two versions the converter compares in case 14. */
export const versions = () => ({
  older: odt({ body: p('RUVIEK SNAPDO OXTARI') + p('QUIBEN') }),
  newer: odt({ body: p('RUVIEK OXTARI HAVLIM') })
})

// The Word file of cases 13 and 15: the converter makes an ODT of it.
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const run = (inner: string, properties = '', tag = 't') =>
  `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}<w:${tag} xml:space="preserve">${inner}</w:${tag}></w:r>`
const paragraph = (inner: string) => `<w:p>${inner}</w:p>`
const marked = (id: number) => `w:id="${id}" w:author="proof" w:date="${when}Z"`

export function wordFile(): { docx: Buffer; words: string[] } {
  const body = [
    paragraph(run('TAMSIR ') + `<w:ins ${marked(1)}>${run('CUVLON')}</w:ins>`),
    paragraph(`<w:del ${marked(2)}>${run('GEDRAP', '', 'delText')}</w:del>`),
    paragraph(`<w:moveFromRangeStart ${marked(3)} w:name="move1"/><w:moveFrom ${marked(4)}>${run('WIKNOS')}</w:moveFrom><w:moveFromRangeEnd w:id="3"/>`),
    paragraph(`<w:moveToRangeStart ${marked(5)} w:name="move1"/><w:moveTo ${marked(6)}>${run('BORFEN')}</w:moveTo><w:moveToRangeEnd w:id="5"/>`),
    paragraph(`<w:commentRangeStart w:id="0"/>${run('LAGTUM')}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>`),
    paragraph(run('EVRILO', '<w:strike/>')),
    paragraph(run('PLOGUN', '<w:dstrike/>')),
    paragraph(run('ZEMKAT', '<w:vanish/>'))
  ].join('')
  const document = `${XML}<w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`
  const comments = `${XML}<w:comments ${W}><w:comment w:id="0" w:author="MUNKAD" w:date="${when}Z" w:initials="m">${paragraph(run('SPIRVO'))}</w:comment></w:comments>`
  const office = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const relationships = (type: string, target: string) =>
    `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relations}/${type}" Target="${target}"/></Relationships>`
  const docx = zip([
    [
      '[Content_Types].xml',
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${office}.document.main+xml"/><Override PartName="/word/comments.xml" ContentType="${office}.comments+xml"/></Types>`
    ],
    ['_rels/.rels', relationships('officeDocument', 'word/document.xml')],
    ['word/_rels/document.xml.rels', relationships('comments', 'comments.xml')],
    ['word/document.xml', document],
    ['word/comments.xml', comments]
  ])
  return { docx, words: wordsOf(document, comments) }
}

/** The same ODT with the setting that says whether Writer shows changes written as given. */
export function withChangesShown(file: Buffer, shown: boolean): Buffer {
  const item = `<config:config-item config:name="ShowRedlineChanges" config:type="boolean">${shown}</config:config-item>`
  const entries = unzip(file)
  const found = entries.find(([name]) => name === 'settings.xml')
  if (!found) throw new Error('the ODT of the converter has no settings.xml')
  let settings = found[1].toString('utf8')
  const present = /<config:config-item config:name="ShowRedlineChanges"[^>]*>[^<]*<\/config:config-item>/
  const view = /<config:config-item-set config:name="ooo:view-settings">/
  const all = /<office:settings>/
  if (present.test(settings)) settings = settings.replace(present, item)
  else if (view.test(settings)) settings = settings.replace(view, (open) => open + item)
  else if (all.test(settings))
    settings = settings.replace(all, (open) => `${open}<config:config-item-set config:name="ooo:view-settings">${item}</config:config-item-set>`)
  else throw new Error('settings.xml has no place for the setting')
  return zip(entries.map(([name, data]) => [name, name === 'settings.xml' ? settings : data] as Entry))
}
