// The indented list the operator types or pastes for a new customer's committees. Made-up names only.
import { describe, expect, it } from 'vitest'
import { readList, withoutBullet, writeList } from './structure-list'

const tree = (text: string) => readList(text).units.map((u) => [u.name, u.parent])
const faults = (text: string) => readList(text).problems

const PLAIN = 'Assembly\n  Board\n    Audit\n  Events'
const WANT = [
  ['Assembly', null],
  ['Board', 0],
  ['Audit', 1],
  ['Events', 0],
]

describe('indentation means below', () => {
  it.each([
    ['two spaces', PLAIN],
    ['four spaces', 'Assembly\n    Board\n        Audit\n    Events'],
    ['three spaces', 'Assembly\n   Board\n      Audit\n   Events'],
    ['tabs', 'Assembly\n\tBoard\n\t\tAudit\n\tEvents'],
    ['tabs and spaces, as a mail brings them', 'Assembly\n\tBoard\n        Audit\n    Events'],
    ['a tab and spaces in one line', 'Assembly\n    Board\n\t    Audit\n    Events'],
    ['non-breaking spaces', 'Assembly\n\u00a0\u00a0Board\n\u00a0\u00a0\u00a0\u00a0Audit\n\u00a0\u00a0Events'],
    ['the line ends a form sends', PLAIN.replace(/\n/g, '\r\n')],
    ['old and typographic line ends', 'Assembly\r  Board\u2028    Audit\u2029  Events'],
    ['everything indented alike, as in a quoted mail', 'Assembly\n  Board\n    Audit\n  Events'.replace(/^/gm, '   ')],
    ['empty lines, blank lines and invisible characters between them', '\ufeffAssembly\n\n  Board\u200b\n   \n    Audit\n\t\n  Events\n'],
  ])('%s', (_name, text) => {
    expect(faults(text)).toEqual([])
    expect(tree(text)).toEqual(WANT)
  })

  it('counts the lines as typed, the empty ones too', () => {
    expect(readList('\nAssembly\n\n  Board\n').units.map((u) => u.line)).toEqual([2, 4])
  })

  it('an empty text has no unit and no problem', () => {
    expect(readList(' \n\t\n')).toEqual({ units: [], problems: [] })
  })
})

describe('bullets and numbers of a pasted list are removed', () => {
  it.each(['- ', '* ', '+ ', '• ', '•', '\u00b7\t', '– ', '— ', '◦ ', '▪ ', 'o\t', 'o   ', 'o ', 'o\u00a0', '§\t', '§ ', '# ', '#\t', '\uf0b7 ', '\uf0b7', '\uf0a7\t', '\uf0d8 ', '1. ', '1) ', '(1) ', '12.\t', '1.2 ', '1.2.3. ', 'a) ', 'B. ', 'iv. ', 'IX) ', '➢ ', '► ', '▸\t', '✓ ', '✔\ufe0f ', '∙ ', '⁃ ', '→ ', '❖\t', '> ', '👉 ', 'Ø\t', 'ü\t'])(
    'the marker %j',
    (marker) => {
      expect(tree(`${marker}Assembly\n  ${marker}Board`)).toEqual([
        ['Assembly', null],
        ['Board', 0],
      ])
    },
  )

  it.each(['3D Lab', '2024 Team', 'e.V. Friends', 'oikos', '#team', '§218 Desk', 'St. Mary Circle', 'X-Team', '-Board', '1.FC Club', 'IT', 'Ana.', '„Forum“ Kreis', '„ Forum “', '« Amis »', '» Amis «', '" Chor "', "' Chor '", '(AG) Sport', '( AG ) Sport', '[ alt ] Archiv', '{ neu } Team', 'Ø Schnitt', 'Ø-Team', 'ü 30', 'ü30', '✓Check', '` tick `', '´ Kreis ´', '\uff02 Chor \uff02', '\uff07 Chor \uff07', '\xa8 Kreis \xa8', '^ Kreis ^', '\u2032 Chor \u2032', '\u2033 Chor \u2033'])('%j keeps what only looks like one', (name) => {
    expect(tree(`Assembly\n  ${name}`)[1]).toEqual([name, 0])
  })

  it('a pasted mail list whose bullet changes with the level', () => {
    const mail = '  * Assembly\r\n      o Board\r\n          + Audit\r\n              # Press\r\n      o Events'
    expect(faults(mail)).toEqual([])
    expect(tree(mail)).toEqual([
      ['Assembly', null],
      ['Board', 0],
      ['Audit', 1],
      ['Press', 2],
      ['Events', 0],
    ])
  })

  it('the bullets a word processor or a PDF brings from a symbol font', () => {
    const list = 'Assembly\r\n  \uf0b7 Board\r\n  \uf0a7\tAudit'
    expect(tree(list)).toEqual([
      ['Assembly', null],
      ['Board', 0],
      ['Audit', 0],
    ])
  })

  it.each(['o Office', '# Office', '§ Office', '\uf0b7\tOffice', '➢ Office', '✓\tOffice', '⁃ Office', 'Ø\tOffice', 'ü\tOffice'])('in a list of office titles too: %j', (line) => {
    expect(withoutBullet(line)).toBe('Office')
  })

  it.each(['„Sprecheramt“', '(kommissarisch) Vorsitz', 'Ø Beauftragte', 'ü 30 Vertretung', '` kommissarisch ` Vorsitz', '´ Vorsitz ´', '\uff02 Sprecheramt \uff02', '\uff07 Sprecheramt \uff07', '\xa8 Vorsitz', '^ Vorsitz', '\u2032 Vorsitz', '\u2033 Vorsitz'])('a title keeps what is no bullet: %j', (title) => {
    expect(withoutBullet(title)).toBe(title)
  })

  it('removes one marker only, so a name that begins with a number can be written after a bullet', () => {
    expect(tree('Assembly\n  - 1. Team')[1]).toEqual(['1. Team', 0])
  })

  it('a marker with nothing after it is a unit with an empty name', () => {
    expect(readList('Assembly\n  -\n  2.\n').units.map((u) => [u.name, u.line])).toEqual([
      ['Assembly', 1],
      ['', 2],
      ['', 3],
    ])
  })
})

describe('what is refused, by line', () => {
  it('a jump of two levels', () => {
    expect(faults('Assembly\n  Board\n      Audit')).toEqual([{ code: 'jump', line: 3 }])
    expect(faults('Assembly\n    Board\n  Events\n        Audit')).toEqual([
      { code: 'jump', line: 2 },
      { code: 'jump', line: 4 },
    ])
  })
  it('a second top line, level with the first or left of it', () => {
    expect(faults('Assembly\n  Board\nEvents')).toEqual([{ code: 'top_second', line: 3 }])
    expect(faults('  Assembly\n    Board\nEvents')).toEqual([{ code: 'top_second', line: 3 }])
    expect(faults('- Assembly\n- Board\n- Events')).toEqual([
      { code: 'top_second', line: 2 },
      { code: 'top_second', line: 3 },
    ])
  })
  it('an indentation that fits no level', () => {
    expect(faults('Assembly\n    Board\n    Events\n      Audit')).toEqual([{ code: 'indent', line: 4 }])
  })
})

describe('writeList', () => {
  it('writes two spaces for each level, each unit below its parent', () => {
    const units = [
      { name: 'Assembly', parent: null },
      { name: 'Board', parent: 0 },
      { name: 'Events', parent: 0 },
      { name: 'Audit', parent: 1 },
    ]
    expect(writeList(units)).toBe('Assembly\n  Board\n    Audit\n  Events')
  })
  it('is read back as written, a name that looks numbered included', () => {
    const units = [
      { name: 'Assembly', parent: null },
      { name: '1. Team', parent: 0 },
      { name: '- Desk', parent: 1 },
      { name: 'o Circle', parent: 0 },
      { name: '➢ Lab', parent: 0 },
    ]
    expect(readList(writeList(units)).units.map(({ name, parent }) => ({ name, parent }))).toEqual(units)
  })
})
