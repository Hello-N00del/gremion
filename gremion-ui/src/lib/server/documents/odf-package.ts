// The zip package of an OpenDocument text: read by its central directory, within limits, and written
// anew from a short list of entries. Nothing but node:zlib, and nothing outside the bytes given.
import { crc32, inflateRawSync } from 'node:zlib'

/** Why a document is not published. */
export type OdtRefusalReason = 'empty' | 'allLeftOut' | 'notOdt' | 'protected' | 'embedded' | 'tooLarge' | 'unreadable' | 'notClean'

export class OdtRefusal extends Error {
  constructor(readonly reason: OdtRefusalReason) {
    super(`document refused: ${reason}`)
    this.name = 'OdtRefusal'
  }
}

const ODT_MIMETYPE = 'application/vnd.oasis.opendocument.text'

const MB = 1024 * 1024
/** The limits of a document that is read. */
const PACKAGE_LIMITS = {
  draftBytes: 30 * MB,
  entries: 1000,
  /** content.xml, styles.xml, settings.xml and the manifest, unpacked, together */
  xmlBytes: 10 * MB,
  totalBytes: 80 * MB,
} as const

export interface OdtParts {
  readonly content: Buffer
  readonly styles?: Buffer
  readonly settings?: Buffer
  readonly pictures: ReadonlyMap<string, Buffer>
}

interface DirectoryEntry {
  name: string
  method: number
  crc: number
  packed: number
  size: number
  offset: number
}

const MANIFEST = 'META-INF/manifest.xml'
const XML_PARTS = ['content.xml', 'styles.xml', 'settings.xml', MANIFEST]

function refuse(reason: OdtRefusalReason): never {
  throw new OdtRefusal(reason)
}

/** The entries as the central directory lists them. */
function directory(file: Buffer): DirectoryEntry[] {
  let end = -1
  // the end record is 22 bytes long and may be followed by a comment of up to 65535
  for (let at = file.length - 22; at >= Math.max(0, file.length - 22 - 0xffff); at--) {
    if (file.readUInt32LE(at) === 0x06054b50 && at + 22 + file.readUInt16LE(at + 20) === file.length) {
      end = at
      break
    }
  }
  if (end < 0) refuse('notOdt')
  const count = file.readUInt16LE(end + 10)
  let at = file.readUInt32LE(end + 16)
  const severalDisks = file.readUInt16LE(end + 4) !== 0 || file.readUInt16LE(end + 6) !== 0 || file.readUInt16LE(end + 8) !== count
  const zip64 = count === 0xffff || at === 0xffffffff || (end >= 20 && file.readUInt32LE(end - 20) === 0x07064b50)
  if (severalDisks || zip64) refuse('unreadable')
  if (count > PACKAGE_LIMITS.entries) refuse('tooLarge')

  const utf8 = new TextDecoder('utf-8', { fatal: true })
  const names = new Set<string>()
  const entries: DirectoryEntry[] = []
  for (let i = 0; i < count; i++) {
    if (file.readUInt32LE(at) !== 0x02014b50) refuse('unreadable')
    // bit 0 and bit 6: the entry is encrypted
    if (file.readUInt16LE(at + 8) & 0x41) refuse('protected')
    const method = file.readUInt16LE(at + 10)
    const packed = file.readUInt32LE(at + 20)
    const size = file.readUInt32LE(at + 24)
    const nameLength = file.readUInt16LE(at + 28)
    const offset = file.readUInt32LE(at + 42)
    const name = utf8.decode(file.subarray(at + 46, at + 46 + nameLength))
    if (method !== 0 && method !== 8) refuse('unreadable')
    if (packed === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) refuse('unreadable')
    if (names.has(name) || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) refuse('unreadable')
    names.add(name)
    entries.push({ name, method, crc: file.readUInt32LE(at + 16), packed, size, offset })
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32)
  }
  return entries
}

/** One entry unpacked. The sizes in the file are not trusted: unpacking stops at `room`. */
function unpack(file: Buffer, entry: DirectoryEntry, room: number): Buffer {
  const { offset, packed, method } = entry
  if (file.readUInt32LE(offset) !== 0x04034b50) refuse('unreadable')
  const start = offset + 30 + file.readUInt16LE(offset + 26) + file.readUInt16LE(offset + 28)
  if (start + packed > file.length) refuse('unreadable')
  const stored = file.subarray(start, start + packed)
  let data: Buffer
  try {
    data = method === 0 ? stored : inflateRawSync(stored, { maxOutputLength: Math.max(1, room) })
  } catch (e) {
    refuse((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? 'tooLarge' : 'unreadable')
  }
  if (data.length > room) refuse('tooLarge')
  if (data.length !== entry.size || crc32(data) !== entry.crc) refuse('unreadable')
  return data
}

function readParts(file: Buffer): OdtParts {
  const entries = directory(file)
  const byName = new Map(entries.map((e) => [e.name, e]))
  let total = 0
  let xml = 0
  const read = (name: string): Buffer | undefined => {
    const entry = byName.get(name)
    if (!entry) return undefined
    const left = PACKAGE_LIMITS.totalBytes - total
    const isXml = XML_PARTS.includes(name)
    const data = unpack(file, entry, isXml ? Math.min(PACKAGE_LIMITS.xmlBytes - xml, left) : left)
    total += data.length
    if (isXml) xml += data.length
    return data
  }

  if (read('mimetype')?.toString('latin1') !== ODT_MIMETYPE) refuse('notOdt')
  if (/<(?:[\w.-]+:)?encryption-data[\s/>]/.test(read(MANIFEST)?.toString('utf8') ?? '')) refuse('protected')
  const content = read('content.xml')
  if (!content) refuse('unreadable')
  const pictures = new Map<string, Buffer>()
  for (const { name } of entries) {
    if (name.startsWith('Pictures/') && !name.endsWith('/')) pictures.set(name, read(name)!)
  }
  return { content, styles: read('styles.xml'), settings: read('settings.xml'), pictures }
}

/** The parts of a text document that are kept; everything else in the package is left behind. */
export function readPackage(file: Buffer): OdtParts {
  if (file.length === 0) refuse('empty')
  if (file.length > PACKAGE_LIMITS.draftBytes) refuse('tooLarge')
  try {
    return readParts(file)
  } catch (e) {
    if (e instanceof OdtRefusal) throw e
    // a length that points outside the file, or a name that is no UTF-8
    refuse('unreadable')
  }
}

const MEDIA_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml',
  bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', webp: 'image/webp', emf: 'image/x-emf', wmf: 'image/x-wmf',
}
const escaped = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
const fileEntry = (path: string, type: string) =>
  `<manifest:file-entry manifest:full-path="${escaped(path)}" manifest:media-type="${type}"/>`

/**
 * The version for the manifest: the one the root of content.xml names. The converter refuses a package where the two
 * differ, and takes one whose manifest names none, which is what a document without a readable version gets.
 */
function versionAttribute(content: Buffer): string {
  const root = /<[^?!][^>]*>/.exec(content.toString('utf8', 0, 64 * 1024))?.[0] ?? ''
  const version = /\soffice:version=["'](\d\.\d{1,2})["']/.exec(root)?.[1]
  return version ? ` manifest:version="${version}"` : ''
}

/**
 * The package written anew: `mimetype` first, then the parts in a fixed order and a manifest of its
 * own, every entry stored with a fixed date. The same parts give the same bytes.
 */
export function writePackage({ content, styles, settings, pictures }: OdtParts): Buffer {
  const files: Array<[name: string, data: Buffer, type: string]> = [['content.xml', content, 'text/xml']]
  if (styles) files.push(['styles.xml', styles, 'text/xml'])
  if (settings) files.push(['settings.xml', settings, 'text/xml'])
  for (const name of [...pictures.keys()].toSorted()) {
    files.push([name, pictures.get(name)!, MEDIA_TYPES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? ''])
  }
  const manifest =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"${versionAttribute(content)}>` +
    fileEntry('/', ODT_MIMETYPE) +
    files.map(([name, , type]) => fileEntry(name, type)).join('') +
    '</manifest:manifest>'

  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  const entries: Array<[string, Buffer]> = [
    ['mimetype', Buffer.from(ODT_MIMETYPE)],
    ...files.map(([name, data]): [string, Buffer] => [name, data]),
    [MANIFEST, Buffer.from(manifest)],
  ]
  for (const [name, data] of entries) {
    const nameBytes = Buffer.from(name, 'utf8')
    // what local and central header share: flags, method, date, checksum, sizes, name length
    const shared = Buffer.alloc(24)
    shared.writeUInt16LE(nameBytes.length === name.length ? 0 : 0x0800, 0)
    shared.writeUInt16LE(0x0021, 6) // 1 January 1980
    shared.writeUInt32LE(crc32(data), 8)
    shared.writeUInt32LE(data.length, 12)
    shared.writeUInt32LE(data.length, 16)
    shared.writeUInt16LE(nameBytes.length, 20)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    shared.copy(local, 6)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    shared.copy(central, 8)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, data)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + data.length
  }
  const list = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, list, end])
}
