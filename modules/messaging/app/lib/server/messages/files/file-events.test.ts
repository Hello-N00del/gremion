// The files of an m.room.message: which messages have any, and what is read of each. Every row is content as
// a chat app could have written it.
import { describe, expect, it } from 'vitest'
import { parseFiles } from './file-events'

const MXC = 'mxc://chat.example.org/AbC_def-123'
const GROUP = 'org.gremion.message.files'

const single = (over: Record<string, unknown> = {}) => ({
  msgtype: 'm.image',
  url: MXC,
  body: 'foto.jpg',
  info: { mimetype: 'image/jpeg', size: 1234, w: 800, h: 600 },
  ...over,
})

const item = (n: number, over: Record<string, unknown> = {}) => ({
  msgtype: 'm.image',
  url: `mxc://chat.example.org/item${n}`,
  filename: `photo ${n}.jpg`,
  info: { mimetype: 'image/jpeg', size: n, w: 10, h: 20 },
  ...over,
})

const group = (items: unknown, text: unknown = '') => ({
  msgtype: 'm.image',
  url: 'mxc://chat.example.org/first',
  filename: 'first.jpg',
  body: 'first.jpg',
  info: { mimetype: 'image/jpeg' },
  [GROUP]: { text, items },
})

/** The one file of a message with one file. */
const one = (content: unknown) => parseFiles(content)!.files[0]!

describe('parseFiles: which messages have files', () => {
  it.each([
    ['a text message', { msgtype: 'm.text', body: 'hello', url: MXC }],
    ['a notice', { msgtype: 'm.notice', body: 'hello' }],
    ['a location', { msgtype: 'm.location', body: 'here' }],
    ['a redacted message', {}],
    ['no content', undefined],
    ['null', null],
    ['a text', 'm.image'],
    ['a number', 7],
    ['a list', [1, 2]],
    ['a msgtype that is no text', { msgtype: ['m.image'], url: MXC }],
    ['a msgtype naming an object member', { msgtype: '__proto__', url: MXC }],
  ])('%s has none', (_name, content) => {
    expect(parseFiles(content)).toBeNull()
  })
})

describe('parseFiles: one file, the standard form', () => {
  it('reads a photo with its address, type, size and sides', () => {
    expect(parseFiles(single())).toEqual({
      text: '',
      files: [{ mxc: MXC, name: 'foto.jpg', type: 'image/jpeg', view: 'image', size: 1234, width: 800, height: 600 }],
    })
  })

  it.each([
    ['no filename: the body is the name', { body: 'a.jpg' }, 'a.jpg', ''],
    ['an empty filename: the body is the name', { body: 'a.jpg', filename: '' }, 'a.jpg', ''],
    ['a filename that is no text', { body: 'a.jpg', filename: 5 }, 'a.jpg', ''],
    ['filename and the same body', { body: 'a.jpg', filename: 'a.jpg' }, 'a.jpg', ''],
    ['filename and another body', { body: 'Our trip', filename: 'a.jpg' }, 'a.jpg', 'Our trip'],
    ['filename and no body', { body: undefined, filename: 'a.jpg' }, 'a.jpg', ''],
    ['neither', { body: undefined }, 'file', ''],
  ])('%s', (_name, over, name, text) => {
    const parsed = parseFiles(single(over))!
    expect([parsed.files[0]!.name, parsed.text]).toEqual([name, text])
  })

  it.each([
    ['m.image', 'image/jpeg', 'image'],
    ['m.image', 'image/png', 'image'],
    ['m.image', 'image/gif', 'image'],
    ['m.image', 'image/webp', 'image'],
    ['m.image', 'image/avif', 'image'],
    ['m.video', 'video/mp4', 'video'],
    ['m.video', 'video/webm', 'video'],
    ['m.video', 'video/quicktime', 'video'],
    ['m.audio', 'audio/mpeg', 'audio'],
    ['m.audio', 'audio/mp4', 'audio'],
    ['m.audio', 'audio/ogg', 'audio'],
    ['m.audio', 'audio/webm', 'audio'],
    ['m.audio', 'audio/wav', 'audio'],
    ['m.audio', 'audio/ogg; codecs=opus', 'audio'],
    ['m.image', 'IMAGE/PNG', 'image'],
    ['m.image', 'image/svg+xml', 'download'],
    ['m.image', 'text/html', 'download'],
    ['m.image', 'image/heic', 'download'],
    ['m.image', 'video/mp4', 'download'],
    ['m.video', 'image/png', 'download'],
    ['m.audio', 'video/mp4', 'download'],
    ['m.file', 'image/jpeg', 'download'],
    ['m.file', 'application/pdf', 'download'],
    ['m.file', 'audio/mpeg', 'download'],
  ])('%s with %s is shown as %s', (msgtype, mimetype, view) => {
    expect(one(single({ msgtype, info: { mimetype } })).view).toBe(view)
  })

  it.each([
    ['is missing', {}],
    ['is no text', { mimetype: 4 }],
    ['is empty', { mimetype: '' }],
    ['holds a line break', { mimetype: 'image/png\r\nX-Other: 1' }],
    ['is very long', { mimetype: `image/${'x'.repeat(500)}` }],
  ])('a mimetype that %s is an unknown type, offered for download', (_name, info) => {
    const file = one(single({ info }))
    expect([file.type, file.view]).toEqual(['application/octet-stream', 'download'])
  })

  it('keeps the mimetype without its parameters', () => {
    expect(one(single({ msgtype: 'm.audio', info: { mimetype: 'Audio/OGG; codecs=opus' } })).type).toBe('audio/ogg')
  })

  it.each([
    ['no info', undefined],
    ['an info that is no object', 'big'],
    ['info.size as text', { mimetype: 'image/jpeg', size: '1234' }],
    ['a negative size', { mimetype: 'image/jpeg', size: -1 }],
    ['a size with a fraction', { mimetype: 'image/jpeg', size: 1.5 }],
    ['a size that is no number', { mimetype: 'image/jpeg', size: Number.NaN }],
  ])('%s gives no size', (_name, info) => {
    expect(one(single({ info }))).not.toHaveProperty('size')
  })

  it('a size of 0 is a size', () => {
    expect(one(single({ info: { size: 0 } })).size).toBe(0)
  })

  it.each([
    ['only a width', { w: 100 }],
    ['only a height', { h: 100 }],
    ['a width of 0', { w: 0, h: 100 }],
    ['a height of 20001', { w: 100, h: 20001 }],
    ['a width with a fraction', { w: 1.5, h: 100 }],
    ['sides as text', { w: '100', h: '100' }],
  ])('%s gives no sides', (_name, info) => {
    const file = one(single({ info }))
    expect([file.width, file.height]).toEqual([undefined, undefined])
  })

  it('takes sides from 1 to 20000', () => {
    const file = one(single({ info: { w: 1, h: 20000 } }))
    expect([file.width, file.height]).toEqual([1, 20000])
  })

  it.each([
    ['is missing', { url: undefined }],
    ['is no text', { url: { toString: (): string => MXC } }],
    ['is a web address', { url: 'https://chat.example.org/a.jpg' }],
    ['stands under "file" (encrypted)', { url: undefined, file: { url: MXC, key: {} } }],
    ['names no media id', { url: 'mxc://chat.example.org/' }],
    ['names no server', { url: 'mxc:///abc' }],
    ['has a second path part', { url: 'mxc://chat.example.org/abc/def' }],
    ['has dots in the media id', { url: 'mxc://chat.example.org/..' }],
    ['has a server of two dots', { url: 'mxc://../abc' }],
    ['has a server of one dot', { url: 'mxc://./abc' }],
    ['has a query', { url: 'mxc://chat.example.org/abc?x=1' }],
    ['has an escaped slash', { url: 'mxc://chat.example.org/abc%2F..' }],
    ['ends with a line break', { url: `${MXC}\n` }],
  ])('an address that %s is unavailable', (_name, over) => {
    const file = one(single(over))
    expect([file.mxc, file.view, file.name]).toEqual([null, 'unavailable', 'foto.jpg'])
  })

  it.each(['mxc://localhost:8448/abc', 'mxc://[2001:db8::1]:8448/abc', 'mxc://chat.example.org/A-b_9'])('reads the address %s', (url) => {
    expect(one(single({ url })).mxc).toBe(url)
  })
})

describe('parseFiles: names', () => {
  it.each([
    ['a line break and a tab', 'a\r\nb\tc.jpg', 'abc.jpg'],
    ['other control characters', 'a\u0000b\u007fc\u0085d.jpg', 'abcd.jpg'],
    ['line separators', 'a\u2028b\u2029.jpg', 'ab.jpg'],
    ['slashes of both directions', '../etc\\pass/wd', '.._etc_pass_wd'],
    ['a right-to-left override', 'invoice\u202Egpj.exe', 'invoicegpj.exe'],
    ['every direction character', '\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069x', 'x'],
    ['umlauts and an emoji', 'Übersicht für März 🎉.pdf', 'Übersicht für März 🎉.pdf'],
    ['half of a surrogate pair', 'a\ud83cb.jpg', 'ab.jpg'],
    ['only control characters', '\n\n', 'file'],
    ['only spaces', '   ', 'file'],
  ])('cleans %s', (_name, filename, expected) => {
    expect(one(single({ filename })).name).toBe(expected)
  })

  it('keeps at most 200 characters and cuts none in half', () => {
    const name = one(single({ filename: '🎉'.repeat(250) })).name
    expect([Array.from(name).length, encodeURIComponent(name)]).toEqual([200, encodeURIComponent('🎉'.repeat(200))])
  })
})

describe('parseFiles: a group', () => {
  it('reads the text and the items in their order, not the standard fields', () => {
    expect(parseFiles(group([item(1), item(2, { msgtype: 'm.video', info: { mimetype: 'video/mp4' } })], 'Our trip'))).toEqual({
      text: 'Our trip',
      files: [
        { mxc: 'mxc://chat.example.org/item1', name: 'photo 1.jpg', type: 'image/jpeg', view: 'image', size: 1, width: 10, height: 20 },
        { mxc: 'mxc://chat.example.org/item2', name: 'photo 2.jpg', type: 'video/mp4', view: 'video' },
      ],
    })
  })

  it('reads the first 20 of 21 items', () => {
    const parsed = parseFiles(group(Array.from({ length: 21 }, (_, n) => item(n))))!
    expect([parsed.files.length, parsed.files[19]!.mxc]).toEqual([20, 'mxc://chat.example.org/item19'])
  })

  it.each([
    ['null', null],
    ['a text', 'x'],
    ['without an address', { msgtype: 'm.image', filename: 'b.jpg' }],
  ])('an item that is %s keeps its place as unavailable', (_name, broken) => {
    const files = parseFiles(group([item(0), broken, item(2)]))!.files
    expect([files.length, files[1]!.mxc, files[1]!.view, files[2]!.mxc]).toEqual([3, null, 'unavailable', 'mxc://chat.example.org/item2'])
  })

  it('an item without a name is called "file", whatever its body says', () => {
    expect(parseFiles(group([item(0, { filename: undefined, body: 'b' })]))!.files[0]!.name).toBe('file')
  })

  it.each([
    ['is no text', 5],
    ['is missing', undefined],
  ])('a text that %s is empty', (_name, text) => {
    expect(parseFiles(group([item(1)], text))!.text).toBe('')
  })

  it.each([
    ['is null', null],
    ['is a text', 'x'],
    ['has no items', { text: 't' }],
    ['has items that are no list', { text: 't', items: { length: 1 } }],
    ['has an empty list', { text: 't', items: [] }],
  ])('a field that %s falls back to the standard fields', (_name, field) => {
    const parsed = parseFiles({ ...group([]), [GROUP]: field })!
    expect([parsed.text, parsed.files.length, parsed.files[0]!.mxc]).toEqual(['', 1, 'mxc://chat.example.org/first'])
  })
})
