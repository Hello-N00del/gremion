import { describe, expect, it } from 'vitest'
import { detectFileType, FILE_KINDS } from './file-type'

const latin = (text: string): number[] => Array.from(text, (c) => c.charCodeAt(0))
const head = (...parts: (string | number[])[]): Uint8Array =>
  new Uint8Array([...parts.flatMap((part) => (typeof part === 'string' ? latin(part) : part)), 0, 0, 0, 0])
const u16 = (n: number): number[] => [n & 255, (n >> 8) & 255]
const u32 = (n: number): number[] => [...u16(n), ...u16(n >>> 16)]

/** A ZIP of uncompressed entries: local headers, the central directory and its end record. */
function zip(...entries: [name: string, content?: string][]): Uint8Array {
  const local: number[] = []
  const central: number[] = []
  for (const [name, content = ''] of entries) {
    const sizes = [...u32(0), ...u32(content.length), ...u32(content.length), ...u16(name.length)]
    central.push(...latin('PK\x01\x02'), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u32(0), ...sizes, ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(local.length), ...latin(name))
    local.push(...latin('PK\x03\x04'), ...u16(20), ...u16(0), ...u16(0), ...u32(0), ...sizes, ...u16(0), ...latin(name), ...latin(content))
  }
  const end = [...latin('PK\x05\x06'), ...u32(0), ...u16(entries.length), ...u16(entries.length), ...u32(central.length), ...u32(local.length), ...u16(0)]
  return new Uint8Array([...local, ...central, ...end])
}

const ftyp = (major: string, ...compatible: string[]) =>
  head([0, 0, 0, 16 + 4 * compatible.length], 'ftyp', major, [0, 0, 0, 0], compatible.join(''))

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
const ODF = 'application/vnd.oasis.opendocument.'
const office = (folder: string, ...more: [string][]) => zip(['[Content_Types].xml'], [`${folder}/document.xml`], ...more)
const odf = (kind: string, ...more: [string][]) => zip(['mimetype', ODF + kind], ['content.xml'], ...more)
const OGG = head('OggS', [0, 2])
const PDF = head('%PDF-1.7\n')
const WEBM = head([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 1, 0x42, 0x82, 0x84], 'webm')

const accepted: [name: string, bytes: Uint8Array, type: string][] = [
  ['a.jpg', head([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'],
  ['a.png', head([0x89], 'PNG\r\n', [0x1a, 0x0a]), 'image/png'],
  ['a.gif', head('GIF89a'), 'image/gif'],
  ['old.gif', head('GIF87a'), 'image/gif'],
  ['a.webp', head('RIFF', [0, 0, 0, 0], 'WEBP'), 'image/webp'],
  ['a.avif', ftyp('avif'), 'image/avif'],
  ['mif.avif', ftyp('mif1', 'avif'), 'image/avif'],
  ['a.heic', ftyp('heic'), 'image/heic'],
  ['mif.heic', ftyp('mif1', 'heic'), 'image/heic'],
  ['a.mp4', ftyp('isom', 'iso2', 'avc1', 'mp41'), 'video/mp4'],
  ['b.mp4', ftyp('mp42'), 'video/mp4'],
  ['msnv.mp4', ftyp('MSNV'), 'video/mp4'],
  ['m4vh.m4v', ftyp('M4VH'), 'video/mp4'],
  ['m4vp.m4v', ftyp('M4VP'), 'video/mp4'],
  ['a.mov', ftyp('qt  '), 'video/quicktime'],
  ['a.webm', WEBM, 'video/webm'],
  ['a.mp3', head('ID3', [4, 0, 0, 0, 0, 0, 0]), 'audio/mpeg'],
  ['frame.mp3', head([0xff, 0xfb, 0x90, 0x64]), 'audio/mpeg'],
  ['a.m4a', ftyp('M4A '), 'audio/mp4'],
  ['a.ogg', OGG, 'audio/ogg'],
  ['a.wav', head('RIFF', [0, 0, 0, 0], 'WAVE'), 'audio/wav'],
  ['a.pdf', PDF, 'application/pdf'],
  ['notes.TXT', new TextEncoder().encode('Grüße'), 'text/plain'],
  ['a.docx', office('word'), DOCX],
  ['a.xlsx', office('xl'), XLSX],
  ['a.PPTX', office('ppt'), PPTX],
  ['a.odt', odf('text'), `${ODF}text`],
  ['a.ods', odf('spreadsheet'), `${ODF}spreadsheet`],
  ['a.odp', odf('presentation'), `${ODF}presentation`],
  // A document that only has the empty library list of its macro folder holds no macro.
  ['lib.odt', odf('text', ['Basic/script-lc.xml'], ['Basic/Standard/script-lb.xml']), `${ODF}text`],
]

const refused: [what: string, name: string, bytes: Uint8Array][] = [
  ['SVG', 'a.svg', head('<svg xmlns="http://www.w3.org/2000/svg">')],
  ['SVG with a declaration', 'a.png', head('<?xml version="1.0"?><svg>')],
  ['HTML named .png', 'a.png', head('<!DOCTYPE html><script>')],
  ['HTML', 'a.html', head('<html>')],
  ['a program', 'a.exe', head('MZ', [0x90, 0, 3, 0])],
  ['a program named .pdf', 'a.pdf', head('MZ', [0x90, 0, 3, 0])],
  ['a program named .txt', 'a.txt', head('MZ', [0x90, 0, 3, 0])],
  ['an old .doc', 'a.doc', head([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])],
  ['a plain ZIP', 'a.zip', zip(['a.txt', 'hi'])],
  ['a plain ZIP named .docx', 'a.docx', zip(['a.txt', 'hi'])],
  ['a Word file under another ending', 'a.zip', office('word')],
  ['a Word file named .xlsx', 'a.xlsx', office('word')],
  ['a macro file named .docx', 'a.docx', office('word', ['word/vbaProject.bin'])],
  ['a macro file named .xlsx', 'a.xlsx', office('xl', ['xl/VBAProject.BIN'])],
  ['a text document with a Basic module', 'a.odt', odf('text', ['Basic/Standard/Module1.xml'])],
  ['a text document with a script', 'a.odt', odf('text', ['Scripts/python/run.py'])],
  ['a text document with a script whose name holds a line break', 'a.odt', odf('text', ['Scripts/python/a\nb.py'])],
  ['a text document named .ods', 'a.ods', odf('text')],
  ['a drawing of the OpenDocument kind', 'a.odg', odf('graphics')],
  ['a ZIP without its directory', 'a.docx', office('word').subarray(0, 60)],
  ['a ZIP whose end record counts too few entries', 'a.docx', miscounted(office('word', ['word/vbaProject.bin']))],
  ['Matroska', 'a.mkv', head([0x1a, 0x45, 0xdf, 0xa3, 0xa3, 0x42, 0x82, 0x88], 'matroska')],
  ['an unknown kind of ISO media', 'a.mp4', ftyp('abcd')],
  ['AAC without a container', 'a.aac', head([0xff, 0xf1, 0x50, 0x80])],
  ['text with a NUL byte', 'a.txt', new Uint8Array([104, 0, 105])],
  ['text under another ending', 'a.csv', new TextEncoder().encode('a;b')],
  ['a RIFF file of another kind', 'a.avi', head('RIFF', [0, 0, 0, 0], 'AVI ')],
  ['nothing', 'a.bin', new Uint8Array()],
]

function miscounted(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes)
  copy[copy.length - 22 + 10] = 2
  return copy
}

describe('the type of a file is read from its bytes', () => {
  it.each(accepted)('%s is accepted', (name, bytes, type) => {
    expect(detectFileType(bytes, name)).toBe(type)
  })

  it.each(refused)('refuses %s', (_what, name, bytes) => {
    expect(detectFileType(bytes, name)).toBeNull()
  })

  it('takes the word of the page only for WebM, which can be sound or video', () => {
    expect([
      detectFileType(WEBM, 'a.webm', 'audio'),
      detectFileType(WEBM, 'a.webm', 'video'),
      detectFileType(OGG, 'a.ogg', 'video'),
      detectFileType(PDF, 'a.pdf', 'audio'),
    ]).toEqual(['audio/webm', 'video/webm', 'audio/ogg', 'application/pdf'])
  })

  it('knows the ending and the kind of message of every type it can answer', () => {
    const types = [...accepted.map(([, , type]) => type), 'audio/webm']
    expect(types.filter((type) => !FILE_KINDS.get(type)?.endings.length)).toEqual([])
    expect([...FILE_KINDS.keys()].toSorted()).toEqual([...new Set(types)].toSorted())
  })

  it('does not take text for text when the NUL byte is within the first 4096 bytes only', () => {
    const long = new Uint8Array(5000).fill(97)
    long[4096] = 0
    const early = new Uint8Array(long)
    early[4095] = 0
    expect([detectFileType(long, 'a.txt'), detectFileType(early, 'a.txt')]).toEqual(['text/plain', null])
  })
})
