// What an uploaded file is, decided from its bytes. Its name, and what the page says the file is, count only
// where the bytes leave the kind open, and everything that is not in the list is refused.

interface FileKind {
  /** The kind of message that carries the file. */
  msgtype: 'm.image' | 'm.video' | 'm.audio' | 'm.file'
  /** The endings a file of this type may have, the usual one first. */
  endings: string[]
}

const kind = (msgtype: FileKind['msgtype'], ...endings: string[]): FileKind => ({ msgtype, endings })

const OOXML = 'application/vnd.openxmlformats-officedocument.'
const ODF = 'application/vnd.oasis.opendocument.'

// Word, Excel and PowerPoint: the ending, the folder of the document inside the ZIP and the type.
const OFFICE: [ending: string, folder: string, type: string][] = [
  ['docx', 'word/', `${OOXML}wordprocessingml.document`],
  ['xlsx', 'xl/', `${OOXML}spreadsheetml.sheet`],
  ['pptx', 'ppt/', `${OOXML}presentationml.presentation`]
]
// OpenDocument: the ending and the type, which the file says of itself.
const OPEN_DOCUMENT: [ending: string, type: string][] = [
  ['odt', `${ODF}text`],
  ['ods', `${ODF}spreadsheet`],
  ['odp', `${ODF}presentation`]
]

/** Every type that can be uploaded. */
export const FILE_KINDS: ReadonlyMap<string, FileKind> = new Map([
  ['image/jpeg', kind('m.image', 'jpg', 'jpeg')],
  ['image/png', kind('m.image', 'png')],
  ['image/gif', kind('m.image', 'gif')],
  ['image/webp', kind('m.image', 'webp')],
  ['image/avif', kind('m.image', 'avif')],
  // Most browsers cannot show it, so it is a file to download.
  ['image/heic', kind('m.file', 'heic', 'heif')],
  ['video/mp4', kind('m.video', 'mp4', 'm4v')],
  ['video/quicktime', kind('m.video', 'mov', 'qt')],
  ['video/webm', kind('m.video', 'webm')],
  ['audio/mpeg', kind('m.audio', 'mp3')],
  ['audio/mp4', kind('m.audio', 'm4a', 'm4b')],
  ['audio/ogg', kind('m.audio', 'ogg', 'oga', 'opus')],
  ['audio/webm', kind('m.audio', 'webm', 'weba')],
  ['audio/wav', kind('m.audio', 'wav')],
  ['application/pdf', kind('m.file', 'pdf')],
  ['text/plain', kind('m.file', 'txt')],
  ...OFFICE.map(([ending, , type]): [string, FileKind] => [type, kind('m.file', ending)]),
  ...OPEN_DOCUMENT.map(([ending, type]): [string, FileKind] => [type, kind('m.file', ending)])
])

const HEIF_BRANDS = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx']
const MP4_BRANDS = ['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'iso7', 'iso8', 'iso9', 'mp41', 'mp42', 'avc1', 'M4V ', 'M4VH', 'M4VP', 'MSNV', 'dash', 'XAVC']

const ascii = (bytes: Uint8Array, at: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(at, at + length))
const startsWith = (bytes: Uint8Array, start: string, at = 0): boolean => ascii(bytes, at, start.length) === start

// The boxes on the way to the kind of a track of an MP4 file.
const TRACK_KIND = ['moov', 'trak', 'mdia', 'hdlr']
// A recording has some thousand boxes at most; a file of nothing but small boxes is not read to its end.
const MAX_BOXES = 10_000

/** Whether an MP4 file has a track of pictures: a box "hdlr" of a track with the kind "vide". Only the boxes on
 *  the way are opened, every other one is stepped over by its length; a length that cannot be right ends the
 *  search of the box it is in, and after MAX_BOXES boxes the whole search ends. */
function hasVideoTrack(bytes: Uint8Array, start = 0, end = bytes.length, way = TRACK_KIND, seen = { boxes: 0 }): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const [wanted, ...rest] = way
  for (let at = start; at + 8 <= end && seen.boxes++ < MAX_BOXES; ) {
    let size = view.getUint32(at)
    let head = 8
    if (size === 1 && at + 16 <= end) {
      // The length stands after the name, in 64 bits.
      size = Number(view.getBigUint64(at + 8))
      head = 16
    } else if (size === 0) size = end - at
    if (size < head) return false
    const last = Math.min(at + size, end)
    if (startsWith(bytes, wanted!, at + 4)) {
      // The kind stands after the version and a field without meaning, four bytes each.
      const found = rest.length > 0 ? hasVideoTrack(bytes, at + head, last, rest, seen) : at + head + 12 <= last && startsWith(bytes, 'vide', at + head + 8)
      if (found) return true
    }
    at += size
  }
  return false
}

/** MP4, MOV, M4A, HEIC and AVIF are one container, told apart by the brands at its start. A general brand of
 *  MP4 does not tell sound from video, and recordings of sound carry it too: one that its ending or the page calls
 *  sound is sound, unless it has a track of pictures. */
function isoMedia(bytes: Uint8Array, ending: string, claim: string | undefined): string | null {
  const major = ascii(bytes, 8, 4)
  if (major === 'qt  ') return 'video/quicktime'
  if (major === 'M4A ' || major === 'M4B ') return 'audio/mp4'
  if (major === 'avif' || major === 'avis') return 'image/avif'
  if (HEIF_BRANDS.includes(major)) return 'image/heic'
  if (major === 'mif1' || major === 'msf1') {
    // A still picture of either codec; the compatible brands say which.
    const end = Math.min(new DataView(bytes.buffer, bytes.byteOffset).getUint32(0), bytes.length, 256)
    for (let at = 16; at + 4 <= end; at += 4) if (['avif', 'avis'].includes(ascii(bytes, at, 4))) return 'image/avif'
    return 'image/heic'
  }
  if (!MP4_BRANDS.includes(major)) return null
  const calledSound = claim === 'audio' || ending === 'm4a' || ending === 'm4b'
  return calledSound && !hasVideoTrack(bytes) ? 'audio/mp4' : 'video/mp4'
}

/** WebM is a Matroska file that says so; any other Matroska file is refused. Its bytes do not tell sound from
 *  video at the start, so there the page is asked. */
function webm(bytes: Uint8Array, claim: string | undefined): string | null {
  // The element "DocType" (0x42 0x82) of four bytes.
  for (let at = 4; at < 64; at++) {
    if (bytes[at] === 0x42 && bytes[at + 1] === 0x82 && bytes[at + 2] === 0x84 && startsWith(bytes, 'webm', at + 3)) {
      return claim === 'audio' ? 'audio/webm' : 'video/webm'
    }
  }
  return null
}

/** An MP3 without a tag begins with a frame: eleven set bits, then version, layer III, bit rate and sample rate. */
function isMp3Frame(bytes: Uint8Array): boolean {
  const [first, second = 0, third = 0] = bytes
  return (
    first === 0xff &&
    (second & 0xe0) === 0xe0 &&
    ((second >> 3) & 3) !== 1 &&
    ((second >> 1) & 3) === 1 &&
    third >> 4 !== 15 &&
    ((third >> 2) & 3) !== 3
  )
}

/** The names of the entries of a ZIP, read from its directory; null when that cannot be read as a whole. */
function zipEntries(bytes: Uint8Array): string[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // The end record stands last, followed only by a comment of at most 65535 bytes.
  let end = bytes.length - 22
  const first = Math.max(0, end - 0xffff)
  while (end >= first && !(view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length)) end--
  if (end < first) return null

  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const names: string[] = []
  const decoder = new TextDecoder()
  for (let entry = 0; entry < count; entry++) {
    if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50) return null
    const length = view.getUint16(at + 28, true)
    names.push(decoder.decode(bytes.subarray(at + 46, at + 46 + length)))
    at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  // The directory ends where the end record begins, so no entry is left out of the count.
  return at === end ? names : null
}

/** What an OpenDocument file says of itself: its first entry is the uncompressed file "mimetype". */
function openDocumentType(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 38 || view.getUint16(8, true) !== 0 || view.getUint16(26, true) !== 8 || !startsWith(bytes, 'mimetype', 30)) return ''
  return ascii(bytes, 38 + view.getUint16(28, true), Math.min(view.getUint32(18, true), 100))
}

// Where the macros of a document stand. The two lists of libraries are there also without any macro. The name
// of an entry may hold any character, line breaks too.
const OPEN_DOCUMENT_MACRO = /^(?:scripts\/|basic\/(?!(?:.*\/)?script-l[bc]\.xml$)).*[^/]$/s

/** The type of an office document by its entries and the ending of its name; no document with macros. */
function zipDocument(bytes: Uint8Array, ending: string): string | null {
  const names = zipEntries(bytes)
  if (!names) return null

  const open = OPEN_DOCUMENT.find(([own]) => own === ending)
  if (open) {
    const macros = names.some((name) => OPEN_DOCUMENT_MACRO.test(name.toLowerCase()))
    return openDocumentType(bytes) === open[1] && !macros ? open[1] : null
  }

  const office = OFFICE.find(([own]) => own === ending)
  if (!office || !names.includes('[Content_Types].xml') || !names.some((name) => name.startsWith(office[1]))) return null
  const macros = names.some((name) => /(?:^|[/\\])vbaproject\.bin$/.test(name.toLowerCase()))
  return macros ? null : office[2]
}

/** The type of the file, one of FILE_KINDS, or null for one that is refused. `claim` is the word of the page
 *  on a WebM or MP4 file, "audio" for one that holds sound only. */
export function detectFileType(bytes: Uint8Array, name: string, claim?: string): string | null {
  const ending = name.slice(name.lastIndexOf('.') + 1).toLowerCase()

  if (startsWith(bytes, '\xff\xd8\xff')) return 'image/jpeg'
  if (startsWith(bytes, '\x89PNG\r\n\x1a\n')) return 'image/png'
  if (startsWith(bytes, 'GIF87a') || startsWith(bytes, 'GIF89a')) return 'image/gif'
  if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8)) return 'image/webp'
  if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'WAVE', 8)) return 'audio/wav'
  if (startsWith(bytes, 'ftyp', 4)) return isoMedia(bytes, ending, claim)
  if (startsWith(bytes, '\x1a\x45\xdf\xa3')) return webm(bytes, claim)
  if (startsWith(bytes, 'OggS')) return 'audio/ogg'
  // A tag of version 2 to 4 before the sound.
  if (startsWith(bytes, 'ID3') && [2, 3, 4].includes(bytes[3] ?? 0)) return 'audio/mpeg'
  if (isMp3Frame(bytes)) return 'audio/mpeg'
  if (startsWith(bytes, '%PDF-')) return 'application/pdf'
  if (startsWith(bytes, 'PK\x03\x04')) return zipDocument(bytes, ending)
  // Plain text has no mark of its own: the name says it, and it holds no NUL byte.
  return ending === 'txt' && bytes.length > 0 && !bytes.subarray(0, 4096).includes(0) ? 'text/plain' : null
}
