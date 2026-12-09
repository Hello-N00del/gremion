import { describe, it, expect } from 'vitest'
import { TRACK_RETENTION, SNAPSHOT_RETENTION, retainUntil, retentionAnchor } from '../../src/logic/retention.js'

describe('handover retention rows', () => {
  it('pins the track row: 2 years from the office term end, content erasable in place', () => {
    expect(TRACK_RETENTION).toEqual({
      rowId: 'RC-HND-TRACK',
      years: 2,
      from: 'office_term_end',
      contentErasableInPlace: true,
    })
  })
  it('pins the snapshot row: commitments only, on the audit window', () => {
    expect(SNAPSHOT_RETENTION).toEqual({ rowId: 'RC-HND-SNAP', window: 'audit', commitmentsOnly: true })
  })
})

describe('retainUntil', () => {
  it('adds two years by default', () => {
    expect(retainUntil('2027-03-31')).toBe('2029-03-31')
  })
  it('clamps a leap day to the last day of February', () => {
    expect(retainUntil('2028-02-29')).toBe('2030-02-28')
  })
  it('keeps a leap day when the target year is a leap year too', () => {
    expect(retainUntil('2028-02-29', 4)).toBe('2032-02-29')
  })
  it('honours an explicit number of years', () => {
    expect(retainUntil('2027-12-31', 5)).toBe('2032-12-31')
  })
  it('rejects an impossible month', () => {
    expect(() => retainUntil('2027-13-01')).toThrow('invalid_date')
  })
  it('rejects an impossible day and non-date text', () => {
    expect(() => retainUntil('2027-02-30')).toThrow('invalid_date')
    expect(() => retainUntil('31.03.2027')).toThrow('invalid_date')
    expect(() => retainUntil('')).toThrow('invalid_date')
  })
  it('rejects a non-integer or negative span', () => {
    expect(() => retainUntil('2027-03-31', 1.5)).toThrow('invalid_years')
    expect(() => retainUntil('2027-03-31', -1)).toThrow('invalid_years')
  })
})

describe('retentionAnchor', () => {
  it('falls back to the signing date when the track has no term end', () => {
    expect(retentionAnchor(null, '2027-04-02T10:00:00Z')).toEqual({ anchor: 'signed_at', date: '2027-04-02' })
  })
  it('uses the term end when there is one', () => {
    expect(retentionAnchor('2027-03-31', '2027-04-02T10:00:00Z')).toEqual({ anchor: 'term_end', date: '2027-03-31' })
  })
  it('takes the UTC calendar day of the signing time', () => {
    expect(retentionAnchor(null, '2027-04-02T23:30:00-02:00')).toEqual({ anchor: 'signed_at', date: '2027-04-03' })
  })
  it('rejects an invalid term end or signing time instead of guessing', () => {
    expect(() => retentionAnchor('2027-13-01', '2027-04-02T10:00:00Z')).toThrow('invalid_date')
    expect(() => retentionAnchor(null, 'not a time')).toThrow('invalid_date')
  })
})
