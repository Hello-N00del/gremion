// @vitest-environment node
// Two people with the same name are told apart by a short mark made from the opaque account id (person-mark.ts).
import { describe, expect, it } from 'vitest'
import { markNamesakes, namesakeMarks, personMark } from './person-mark'

const A = '00000000-0000-7000-8000-000000000001'
const B = '00000000-0000-7000-8000-000000000002'
const C = '00000000-0000-7000-8000-000000000003'
const MARK = /^#[2-9A-HJKMNP-Z]{4}$/

describe('personMark', () => {
  it('is four characters that cannot be mistaken for each other, the same every time, another for another account', () => {
    expect(personMark(A)).toMatch(MARK)
    expect(personMark(A)).toBe(personMark(A))
    expect(personMark(A)).not.toBe(personMark(B))
  })
})

describe('namesakeMarks and markNamesakes', () => {
  it('two accounts with one name get two different labels, the others stay as they are', () => {
    const out = markNamesakes([
      { subject: A, name: 'Ada Example' },
      { subject: B, name: 'Ada Example' },
      { subject: C, name: 'Grace Sample' },
    ])
    expect(out.get(A)).toBe(`Ada Example (${personMark(A)})`)
    expect(out.get(B)).toBe(`Ada Example (${personMark(B)})`)
    expect(out.get(A)).not.toBe(out.get(B))
    expect(out.has(C)).toBe(false)
  })

  it('takes names that differ only in case, spacing or the way the letters are composed for one name', () => {
    const marks = namesakeMarks([
      { subject: A, name: 'Zo\u00eb  Example' },
      { subject: B, name: ' zoe\u0308 EXAMPLE ' },
    ])
    expect([...marks.keys()]).toEqual([A, B])
  })

  it('two namesakes whose short marks are the same get longer ones', () => {
    // found by search: these two ids share one four-character mark
    const X = '00000000-0000-7000-8000-000000000488'
    const Y = '00000000-0000-7000-8000-000000001939'
    expect(personMark(X)).toBe(personMark(Y))
    const marks = namesakeMarks([{ subject: X, name: 'Ada Example' }, { subject: Y, name: 'Ada Example' }])
    expect(marks.get(X)).toMatch(/^#[2-9A-HJKMNP-Z]{8}$/)
    expect(marks.get(X)).not.toBe(marks.get(Y))
  })

  it('one account listed twice is not a namesake of itself, and an empty name is nobody', () => {
    expect(namesakeMarks([{ subject: A, name: 'Ada Example' }, { subject: A, name: 'Ada Example' }]).size).toBe(0)
    expect(namesakeMarks([{ subject: A, name: '' }, { subject: B, name: '  ' }]).size).toBe(0)
  })
})
