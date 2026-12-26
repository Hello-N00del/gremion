// @vitest-environment node
// The package of a text document is read by its directory, within limits, and written anew from a
// short list of entries.
import { describe, it, expect } from 'vitest'
import { deflateRawSync } from 'node:zlib'
import { PNG, ODT_MIME, manifestXml, odt, p, unzip, zip, type Entry } from '../../../../tests/helpers/odt'
import { OdtRefusal, readPackage, writePackage, type OdtRefusalReason } from './odf-package'

const MB = 1024 * 1024
const CONTENT = '<office:document-content/>'
const basic = (...more: Entry[]) => zip([['mimetype', ODT_MIME], ['content.xml', CONTENT], ...more])

function reasonOf(call: () => unknown): OdtRefusalReason | 'accepted' {
  try {
    call()
    return 'accepted'
  } catch (e) {
    if (e instanceof OdtRefusal) return e.reason
    throw e
  }
}
const refused = (file: Buffer) => reasonOf(() => readPackage(file))

describe('reading the package', () => {
  it('reads the parts, stored or deflated, and leaves every other entry behind', () => {
    const read = readPackage(
      basic(
        { name: 'styles.xml', data: '<a/>', deflate: true },
        ['settings.xml', '<b/>'],
        ['meta.xml', '<c/>'],
        ['Versions/Version1', 'old'],
        ['Thumbnails/thumbnail.png', PNG],
        ['Pictures/', ''],
        { name: 'Pictures/dot.png', data: PNG, deflate: true },
      ),
    )
    expect(read.content.toString()).toBe(CONTENT)
    expect(read.styles?.toString()).toBe('<a/>')
    expect(read.settings?.toString()).toBe('<b/>')
    expect([...read.pictures.keys()]).toEqual(['Pictures/dot.png'])
    expect(read.pictures.get('Pictures/dot.png')?.equals(PNG)).toBe(true)
  })

  it('reads a document of an editor that puts the sizes after the data and names in UTF-8', () => {
    expect(refused(basic({ name: 'Pictures/ä.png', data: PNG, flags: 0x0808 }))).toBe('accepted')
  })

  it.each<[string, Buffer, OdtRefusalReason]>([
    ['no bytes', Buffer.alloc(0), 'empty'],
    ['no zip', Buffer.from('document bytes'), 'notOdt'],
    ['a Word file', zip([['[Content_Types].xml', '<Types/>'], ['word/document.xml', '<w/>']]), 'notOdt'],
    ['a spreadsheet', zip([['mimetype', 'application/vnd.oasis.opendocument.spreadsheet'], ['content.xml', CONTENT]]), 'notOdt'],
    ['an encrypted entry', basic({ name: 'styles.xml', data: '<a/>', flags: 1 }), 'protected'],
    ['encryption in the manifest', basic(['META-INF/manifest.xml', manifestXml([]).replace('/>', '><manifest:encryption-data/></manifest:file-entry>')]), 'protected'],
    ['two entries of one name', basic(['content.xml', CONTENT]), 'unreadable'],
    ['a name that goes up', basic(['Pictures/../x', 'x']), 'unreadable'],
    ['a name from the root', basic(['/x', 'x']), 'unreadable'],
    ['a name with a backslash', basic(['Pictures\\x', 'x']), 'unreadable'],
    ['another compression', basic({ name: 'styles.xml', data: '<a/>', method: 12 }), 'unreadable'],
    ['no content.xml', zip([['mimetype', ODT_MIME]]), 'unreadable'],
    ['a wrong checksum', basic({ name: 'styles.xml', data: '<a/>', crc: 1 }), 'unreadable'],
    ['a wrong size', basic({ name: 'styles.xml', data: '<a/>', deflate: true, size: 9 }), 'unreadable'],
    ['a broken compressed stream', basic({ name: 'styles.xml', data: 'no stream', method: 8 }), 'unreadable'],
    ['more than 1000 entries', basic(...Array.from({ length: 1000 }, (_, i): Entry => [`x${i}`, ''])), 'tooLarge'],
    ['a content.xml and a styles.xml over 10 MB together', zip([['mimetype', ODT_MIME], ...['content.xml', 'styles.xml'].map((name) => ({ name, data: Buffer.alloc(5 * MB + 1, 32), deflate: true }))]), 'tooLarge'],
    ['a content.xml over 10 MB', zip([['mimetype', ODT_MIME], { name: 'content.xml', data: Buffer.alloc(10 * MB + 1, 32), deflate: true }]), 'tooLarge'],
  ])('refuses %s', (_what, file, reason) => {
    expect(refused(file)).toBe(reason)
  })

  it('refuses a directory of more than one disk and the large form of a zip', () => {
    const file = basic()
    const end = file.length - 22
    const disk = Buffer.from(file)
    disk.writeUInt16LE(1, end + 4)
    expect(refused(disk)).toBe('unreadable')
    const large = Buffer.from(file)
    large.writeUInt32LE(0xffffffff, end + 16)
    expect(refused(large)).toBe('unreadable')
  })

  it('refuses a file over 30 MB before looking inside', () => {
    expect(refused(Buffer.alloc(30 * MB + 1))).toBe('tooLarge')
  })

  it('stops a much larger content than the headers say at the limit', () => {
    const bomb = zip([['mimetype', ODT_MIME], { name: 'content.xml', data: Buffer.alloc(40 * MB), deflate: true, size: 10 }])
    expect(bomb.length).toBeLessThan(MB)
    expect(refused(bomb)).toBe('tooLarge')
  })

  it('does not unpack past the limit: a stream that breaks off further on is never read to there', () => {
    const stream = deflateRawSync(Buffer.alloc(40 * MB)).subarray(0, -100)
    const cut = zip([['mimetype', ODT_MIME], { name: 'content.xml', data: stream, method: 8, size: 10 }])
    expect(refused(cut)).toBe('tooLarge')
  })

  it('refuses entries that are more than 80 MB together', () => {
    const picture = (name: string): Entry => ({ name, data: Buffer.alloc(27 * MB), deflate: true })
    expect(refused(basic(picture('Pictures/a'), picture('Pictures/b'), picture('Pictures/c')))).toBe('tooLarge')
  })
})

describe('writing the package', () => {
  const parts = () =>
    readPackage(
      odt({
        body: p('LAMPEA'),
        meta: '<dc:title>SARBUN</dc:title>',
        settings: '<office:document-settings/>',
        extra: [
          ['Pictures/b.svg', '<svg/>', 'image/svg+xml'],
          ['Pictures/a.png', PNG, 'image/png'],
          ['Thumbnails/thumbnail.png', PNG, 'image/png'],
        ],
      }),
    )

  it('writes mimetype first, then a short list of entries in a fixed order, all stored', () => {
    const file = writePackage(parts())
    expect(unzip(file).map(([name]) => name)).toEqual([
      'mimetype', 'content.xml', 'styles.xml', 'settings.xml', 'Pictures/a.png', 'Pictures/b.svg', 'META-INF/manifest.xml',
    ])
    expect(file.toString('utf8', 30, 38)).toBe('mimetype')
    expect(file.toString('utf8', 38, 38 + ODT_MIME.length)).toBe(ODT_MIME)
    expect(file.readUInt16LE(8)).toBe(0)
    const manifest = new Map(unzip(file)).get('META-INF/manifest.xml')!.toString()
    expect(manifest).toContain('manifest:full-path="Pictures/a.png" manifest:media-type="image/png"')
    expect(manifest).toContain('manifest:full-path="content.xml" manifest:media-type="text/xml"')
    expect(manifest).not.toContain('Thumbnails')
    expect(manifest).not.toContain('meta.xml')
  })

  it.each([
    ['office:version="1.2"', ' manifest:version="1.2"'],
    ['office:version="1.4"', ' manifest:version="1.4"'],
    ['', null],
    ['office:version="1.x"', null],
  ])('names the version of content.xml in the manifest: %s', (attribute, expected) => {
    const { content, ...rest } = parts()
    const file = writePackage({ ...rest, content: Buffer.from(content.toString().replace('office:version="1.3"', attribute)) })
    const manifest = new Map(unzip(file)).get('META-INF/manifest.xml')!.toString()
    expect(/ manifest:version="[^"]*"/.exec(manifest)?.[0] ?? null).toBe(expected)
  })

  it('writes the same bytes for the same parts, also after a round trip', () => {
    const first = writePackage(parts())
    expect(writePackage(parts()).equals(first)).toBe(true)
    expect(writePackage(readPackage(first)).equals(first)).toBe(true)
  })
})
