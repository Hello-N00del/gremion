import { describe, expect, it } from 'vitest'
import { formatDay, isDay } from './format'

describe('isDay', () => {
  it.each([['2027-03-31', true], ['2028-02-29', true], ['2027-02-29', false], ['2027-13-01', false], ['2027-3-1', false], ['', false], ['2027-03-31T10:00:00Z', false]])(
    '%j is %s',
    (value, expected) => {
      expect(isDay(value)).toBe(expected)
    },
  )
  it('a non-string is no day', () => {
    for (const v of [null, undefined, 20270331, {}]) expect(isDay(v)).toBe(false)
  })
})

describe('formatDay', () => {
  it('prints a day in the language of the page, on the same calendar day in every time zone', () => {
    expect(formatDay('2027-03-31', 'de')).toBe('31. März 2027')
    expect(formatDay('2027-03-31', 'en')).toBe('31 March 2027')
    expect(formatDay('2027-01-01', 'de')).toBe('1. Januar 2027')
  })
  it('a missing or malformed day is an empty text, never "Invalid Date"', () => {
    for (const v of [null, undefined, '', '2027-13-45', 'tomorrow']) expect(formatDay(v, 'de')).toBe('')
  })
})
