// The pure part of the roster port's read side (user management, U6): how a kernel-model row is read as a
// legacy row. The SQL that selects the rows is exercised against a real database in read.integration.test.ts.
import { describe, expect, it } from 'vitest'
import { ASSIGNED_BY_ERASED, ASSIGNED_BY_SYSTEM, assignedByOf, electionMethodOf, endedReasonOf, isElectedOf, legacyMembershipType } from './view'

describe('legacyMembershipType (the reverse participation map)', () => {
  it.each([
    ['elected_member', 'elected'],
    ['employee', 'employee'],
    ['non_voting_helper', 'unelected'],
    ['initiative_member', 'unelected'],
  ])('%s -> %s', (kind, legacy) => {
    expect(legacyMembershipType(kind)).toBe(legacy)
  })

  it('initiative_lead exists in the kernel and must not make a read fail: it reads as unelected', () => {
    expect(legacyMembershipType('initiative_lead')).toBe('unelected')
  })

  it('a kind this build does not know reads as unelected too, never throws', () => {
    expect(legacyMembershipType('some_future_kind')).toBe('unelected')
  })
})

describe('office fields of a seat', () => {
  it('a directly elected seat reads as an elected office with the helios method', () => {
    expect(electionMethodOf('direct_election')).toBe('helios')
    expect(isElectedOf('direct_election')).toBe(true)
  })
  it('an appointed or delegated seat reads as manual and not elected', () => {
    for (const mode of ['appointment', 'delegation']) {
      expect(electionMethodOf(mode)).toBe('manual')
      expect(isElectedOf(mode)).toBe(false)
    }
  })
})

describe('endedReasonOf (a closed tenure as a history row)', () => {
  it.each([
    ['term_end', 'expired'],
    ['resigned', 'resigned'],
    ['removed', 'removed'],
    ['succeeded', 'expired'],
    ['data_correction', 'removed'],
  ])('%s -> %s', (reason, legacy) => {
    expect(endedReasonOf(reason, false)).toBe(legacy)
  })

  it('a tenure that lapsed with its grace period (no end recorded) is expired', () => {
    expect(endedReasonOf(null, false)).toBe('expired')
  })

  it('a recorded recall keeps its distinction whatever the end reason says', () => {
    expect(endedReasonOf('removed', true)).toBe('recalled')
    expect(endedReasonOf(null, true)).toBe('recalled')
  })
})

describe('assignedByOf', () => {
  it('the person who assigned it, by subject', () => {
    expect(assignedByOf('person', 'sub-1')).toBe('sub-1')
  })
  it('an erased assigner reads as the erasure marker the legacy erasure writes', () => {
    expect(assignedByOf('person', null)).toBe(ASSIGNED_BY_ERASED)
    expect(ASSIGNED_BY_ERASED).toBe('erased')
  })
  it('a system or operator act reads as system', () => {
    expect(assignedByOf('system', null)).toBe(ASSIGNED_BY_SYSTEM)
    expect(assignedByOf('operator', null)).toBe(ASSIGNED_BY_SYSTEM)
  })
})
