import { describe, expect, it } from 'vitest'
import { cleanFileName } from './file-name'

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

describe('the name of an uploaded file', () => {
  it.each<[what: string, raw: string, type: string, name: string]>([
    ['is kept', 'Protokoll März.pdf', 'application/pdf', 'Protokoll März.pdf'],
    ['is put in the composed form', 'Ma\u0308rz.pdf', 'application/pdf', 'März.pdf'],
    ['keeps an emoji', 'Ausflug 🎉.jpg', 'image/jpeg', 'Ausflug 🎉.jpg'],
    ['loses control characters', 'a\u0000b\nc\td\u007f.png', 'image/png', 'abcd.png'],
    ['loses the characters that change the writing direction', 'a\u200e\u200f\u202a\u202e\u2066\u2069b.png', 'image/png', 'ab.png'],
    ['has no slashes', '../etc\\passwd.txt', 'text/plain', '_etc_passwd.txt'],
    ['loses spaces and dots at both ends', ' ..  report.pdf . . ', 'application/pdf', 'report.pdf'],
    ['is "file" when nothing is left', ' . \u0001 ', 'image/png', 'file.png'],
    ['is "file" when empty', '', 'video/quicktime', 'file.mov'],
    ['gets the ending of its type appended', 'report.exe', 'application/pdf', 'report.exe.pdf'],
    ['gets an ending when it has none', 'Plan', DOCX, 'Plan.docx'],
    ['keeps another ending of the same type', 'foto.JPEG', 'image/jpeg', 'foto.JPEG'],
    ['keeps the dot of a stem', 'v1.2 final.pdf', 'application/pdf', 'v1.2 final.pdf'],
    ['keeps its own ending when it is very long', `${'a'.repeat(5000)}.JPEG`, 'image/jpeg', `${'a'.repeat(115)}.JPEG`],
  ])('%s', (_what, raw, type, name) => {
    expect(cleanFileName(raw, type)).toBe(name)
  })

  it('has at most 120 characters, with the ending kept', () => {
    const name = cleanFileName(`${'🎉'.repeat(200)}.jpeg`, 'image/jpeg')

    expect(name).toBe(`${'🎉'.repeat(115)}.jpeg`)
    expect(Array.from(name)).toHaveLength(120)
  })

  it('has at most 120 characters with an appended ending', () => {
    expect(cleanFileName('a'.repeat(200), 'application/pdf')).toBe(`${'a'.repeat(116)}.pdf`)
  })

  it('has no space or dot left before the ending after it is cut', () => {
    expect(cleanFileName(`${'a'.repeat(114)} . ${'b'.repeat(20)}.pdf`, 'application/pdf')).toBe(`${'a'.repeat(114)}.pdf`)
  })

  it('works on the start and the end alone of a name of millions of characters', () => {
    const raw = `${'Ж'.repeat(8_000_000)}.png`
    // Reading a character lays the string out in memory, so that this is not part of the time measured.
    raw.charCodeAt(0)

    const before = performance.now()
    const name = cleanFileName(raw, 'image/png')
    const spent = performance.now() - before

    expect(name).toBe(`${'Ж'.repeat(116)}.png`)
    expect(spent).toBeLessThan(100)
  })

  it('takes a very long run of spaces and dots in the middle without a stall', () => {
    const before = Date.now()

    expect(cleanFileName(`a${' .'.repeat(100_000)}b.pdf`, 'application/pdf')).toBe('a.pdf')
    expect(Date.now() - before).toBeLessThan(2000)
  })
})
