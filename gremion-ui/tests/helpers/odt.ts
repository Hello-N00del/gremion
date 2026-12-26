// Small ODT documents for tests, written by hand: a zip writer and reader of the tests' own (not the
// product's writer) and the XML blocks the documents are built from. The words in them mean nothing.
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

export interface ZipEntry {
  name: string
  data: Buffer | string
  deflate?: boolean
  /** Values written into the headers in place of the true ones, to build a file that lies. */
  flags?: number
  method?: number
  size?: number
  crc?: number
}
export type Entry = ZipEntry | [name: string, data: Buffer | string]

export function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const e: ZipEntry = Array.isArray(entry) ? { name: entry[0], data: entry[1] } : entry
    const data = Buffer.from(e.data)
    const stored = e.deflate ? deflateRawSync(data) : data
    const method = e.method ?? (e.deflate ? 8 : 0)
    const nameBytes = Buffer.from(e.name, 'utf8')
    const header = (buffer: Buffer, at: number) => {
      buffer.writeUInt16LE(e.flags ?? 0, at)
      buffer.writeUInt16LE(method, at + 2)
      buffer.writeUInt32LE(e.crc ?? crc32(data), at + 8)
      buffer.writeUInt32LE(stored.length, at + 12)
      buffer.writeUInt32LE(e.size ?? data.length, at + 16)
      buffer.writeUInt16LE(nameBytes.length, at + 20)
    }
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    header(local, 6)
    locals.push(local, nameBytes, stored)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    header(central, 8)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + stored.length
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

/** The entries of a zip, in the order of its directory (stored or deflated). */
export function unzip(file: Buffer): Array<[string, Buffer]> {
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0) throw new Error('not a zip')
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

export const ODT_MIME = 'application/vnd.oasis.opendocument.text'
export const NS = [
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"',
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"',
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"',
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"',
  'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"',
  'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"',
  'xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"',
  'xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"',
  'xmlns:script="urn:oasis:names:tc:opendocument:xmlns:script:1.0"',
  'xmlns:xlink="http://www.w3.org/1999/xlink"',
  'xmlns:dc="http://purl.org/dc/elements/1.1/"',
  'xmlns:ooow="http://openoffice.org/2004/writer"',
  'xmlns:field="urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0"',
  'xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"',
  'office:version="1.3"',
].join(' ')
export const XML = '<?xml version="1.0" encoding="UTF-8"?>\n'

export const textStyle = (name: string, properties: string, parent?: string) =>
  `<style:style style:name="${name}" style:family="text"${parent ? ` style:parent-style-name="${parent}"` : ''}><style:text-properties ${properties}/></style:style>`
export const paragraphStyle = (name: string, properties: string, parent = 'Standard') =>
  `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:text-properties ${properties}/></style:style>`
export const LINE = 'style:text-line-through-style="solid" style:text-line-through-type="single"'
export const NO_LINE = 'style:text-line-through-style="none" style:text-line-through-type="none"'

// One set of automatic styles for every hand-made document: T1 struck, T2 not struck, T3 hidden,
// T4 shown, T5 bold, P1 and P2 struck paragraphs, P3 a hidden paragraph.
const AUTOMATIC = [
  textStyle('T1', LINE),
  textStyle('T2', NO_LINE),
  textStyle('T3', 'text:display="none"'),
  textStyle('T4', 'text:display="true"'),
  textStyle('T5', 'fo:font-weight="bold"'),
  paragraphStyle('P1', LINE),
  paragraphStyle('P2', LINE),
  paragraphStyle('P3', 'text:display="none"'),
  '<text:list-style style:name="L1"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."/></text:list-style>',
].join('')

const headingStyle = (level: number) =>
  `<style:style style:name="Heading_20_${level}" style:display-name="Heading ${level}" style:family="paragraph" style:parent-style-name="Standard" style:default-outline-level="${level}"/>`
const COMMON = [
  '<style:style style:name="Standard" style:family="paragraph"/>',
  headingStyle(1),
  headingStyle(2),
  '<text:outline-style style:name="Outline"><text:outline-level-style text:level="1" style:num-format="1"/><text:outline-level-style text:level="2" style:num-format="1" text:display-levels="2"/></text:outline-style>',
].join('')
const PAGE =
  '<style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="210mm" fo:page-height="297mm" fo:margin="20mm"/><style:header-style/><style:footer-style/></style:page-layout>'

export interface Parts {
  body: string
  /** further common styles */
  common?: string
  /** further automatic styles of content.xml */
  automatic?: string
  /** automatic styles of styles.xml */
  pageStyles?: string
  header?: string
  footer?: string
  meta?: string
  settings?: string
  extra?: Array<[name: string, data: Buffer | string, mediaType: string]>
}

export const contentXml = (body: string, automatic = '') =>
  `${XML}<office:document-content ${NS}><office:automatic-styles>${AUTOMATIC}${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`

export function stylesXml(parts: Pick<Parts, 'common' | 'pageStyles' | 'header' | 'footer'> = {}): string {
  const master = `${parts.header ? `<style:header>${parts.header}</style:header>` : ''}${parts.footer ? `<style:footer>${parts.footer}</style:footer>` : ''}`
  return `${XML}<office:document-styles ${NS}><office:styles>${COMMON}${parts.common ?? ''}</office:styles><office:automatic-styles>${PAGE}${parts.pageStyles ?? ''}</office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1">${master}</style:master-page></office:master-styles></office:document-styles>`
}

/** `version` has to be the document's own (office:version of content.xml): the converter refuses a package where the two differ. */
export function manifestXml(files: Array<[name: string, mediaType: string]>, version = '1.3'): string {
  const entry = (path: string, type: string) =>
    `<manifest:file-entry manifest:full-path="${path}" manifest:media-type="${type}"/>`
  return `${XML}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="${version}">${entry('/', ODT_MIME)}${files.map(([name, type]) => entry(name, type)).join('')}</manifest:manifest>`
}

export function odt(parts: Parts): Buffer {
  const files: Array<[string, Buffer | string, string]> = [
    ['content.xml', contentXml(parts.body, parts.automatic), 'text/xml'],
    ['styles.xml', stylesXml(parts), 'text/xml'],
  ]
  if (parts.meta)
    files.push(['meta.xml', `${XML}<office:document-meta ${NS}><office:meta>${parts.meta}</office:meta></office:document-meta>`, 'text/xml'])
  if (parts.settings) files.push(['settings.xml', parts.settings, 'text/xml'])
  files.push(...(parts.extra ?? []))
  return zip([
    ['mimetype', ODT_MIME],
    ...files.map(([name, data]) => [name, data] as Entry),
    ['META-INF/manifest.xml', manifestXml(files.map(([name, , type]) => [name, type]))],
  ])
}

export const p = (inner: string, style = 'Standard') => `<text:p text:style-name="${style}">${inner}</text:p>`
export const span = (style: string, inner: string) => `<text:span text:style-name="${style}">${inner}</text:span>`
export const heading = (level: number, inner: string, style = `Heading_20_${level}`) =>
  `<text:h text:style-name="${style}" text:outline-level="${level}">${inner}</text:h>`
export const cells = (...inner: string[]) =>
  `<table:table table:name="Table1"><table:table-column table:number-columns-repeated="${inner.length}"/><table:table-row>${inner.map((c) => `<table:table-cell office:value-type="string">${c}</table:table-cell>`).join('')}</table:table-row></table:table>`
export const footnote = (inner: string) =>
  `<text:note text:id="ftn1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body>${p(inner)}</text:note-body></text:note>`
const when = '2026-01-01T10:00:00'
export const comment = (inner: string, author = '', name = '') =>
  `<office:annotation${name ? ` office:name="${name}"` : ''}>${author ? `<dc:creator>${author}</dc:creator>` : ''}<dc:date>${when}</dc:date>${p(inner)}</office:annotation>`
export const region = (id: string, kind: 'deletion' | 'insertion' | 'format-change', stored = '', author = '') =>
  `<text:changed-region xml:id="${id}" text:id="${id}"><text:${kind}><office:change-info><dc:creator>${author}</dc:creator><dc:date>${when}</dc:date></office:change-info>${stored}</text:${kind}></text:changed-region>`
export const changes = (...regions: string[]) => `<text:tracked-changes>${regions.join('')}</text:tracked-changes>`
export const at = (id: string) => `<text:change text:change-id="${id}"/>`
export const between = (id: string, inner: string) =>
  `<text:change-start text:change-id="${id}"/>${inner}<text:change-end text:change-id="${id}"/>`
export const link = (href: string, inner: string) => `<text:a xlink:type="simple" xlink:href="${href}">${inner}</text:a>`
/** A form field to choose from a list, with its first entry chosen: the words are attributes. */
export const dropdown = (...entries: string[]) =>
  `<field:fieldmark text:name="Dropdown1" field:type="vnd.oasis.opendocument.field.FORMDROPDOWN">${entries.map((e) => `<field:param field:name="Dropdown_ListEntry" field:value="${e}"/>`).join('')}<field:param field:name="Dropdown_Selected" field:value="0"/></field:fieldmark>`
export const image = (href: string) =>
  `<draw:frame draw:name="Picture1" text:anchor-type="as-char" svg:width="10mm" svg:height="10mm"><draw:image xlink:href="${href}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame>`

/** A black square of 4 by 4 points. */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAAAAACMmsGiAAAAC0lEQVR4nGNgwAQAABQAAX3+Hu4AAAAASUVORK5CYII=',
  'base64',
)

/** The smallest document a route test needs: one paragraph per text given. */
export const odtOf = (...paragraphs: string[]) => odt({ body: paragraphs.map((text) => p(text)).join('') })
