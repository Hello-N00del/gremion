import { describe, it, expect } from 'vitest'
import {
  HANDOVER_STATES,
  nextState,
  canTransition,
  assertTransition,
  gateEvaluate,
  isFilled,
  signingFloorDecision,
  isValidPartyKind,
  canonicalJsonString,
} from '../../src/logic/event-state.js'

describe('handover event: transition ordering', () => {
  it('exposes the four states in procedure order', () => {
    expect(HANDOVER_STATES).toEqual(['PREPARING', 'READY', 'HANDOFF', 'SIGNED'])
  })

  it('advances one step forward at a time', () => {
    expect(nextState('PREPARING')).toBe('READY')
    expect(nextState('READY')).toBe('HANDOFF')
    expect(nextState('HANDOFF')).toBe('SIGNED')
  })

  it('has no successor past the terminal SIGNED', () => {
    expect(nextState('SIGNED')).toBeNull()
  })

  it('permits exactly the forward-by-one transitions', () => {
    expect(canTransition('PREPARING', 'READY')).toBe(true)
    expect(canTransition('READY', 'HANDOFF')).toBe(true)
    expect(canTransition('HANDOFF', 'SIGNED')).toBe(true)
  })

  it('forbids skips, backward moves, and self-transitions', () => {
    expect(canTransition('PREPARING', 'HANDOFF')).toBe(false)
    expect(canTransition('PREPARING', 'SIGNED')).toBe(false)
    expect(canTransition('READY', 'PREPARING')).toBe(false)
    expect(canTransition('SIGNED', 'HANDOFF')).toBe(false)
    expect(canTransition('READY', 'READY')).toBe(false)
  })

  it('assertTransition throws on an illegal move and is silent on a legal one', () => {
    expect(() => assertTransition('PREPARING', 'READY')).not.toThrow()
    expect(() => assertTransition('PREPARING', 'SIGNED')).toThrow(new Error('invalid_transition'))
    expect(() => assertTransition('HANDOFF', 'READY')).toThrow('invalid_transition')
  })
})

describe('handover event: completeness gate', () => {
  it('passes when every required item is filled', () => {
    const r = gateEvaluate([
      { id: 'a', filled: true, hasGap: false },
      { id: 'b', filled: true, hasGap: false },
    ])
    expect(r).toEqual({ ok: true, blocking: [] })
  })

  it('blocks on required items that are neither filled nor gapped', () => {
    const r = gateEvaluate([
      { id: 'a', filled: true, hasGap: false },
      { id: 'b', filled: false, hasGap: false },
      { id: 'c', filled: false, hasGap: false },
    ])
    expect(r.ok).toBe(false)
    expect(r.blocking).toEqual(['b', 'c'])
  })

  it('treats a documented gap as satisfying the gate (force-complete escape)', () => {
    const r = gateEvaluate([
      { id: 'a', filled: false, hasGap: true },
      { id: 'b', filled: true, hasGap: false },
    ])
    expect(r).toEqual({ ok: true, blocking: [] })
  })

  it('an empty required set trivially passes', () => {
    expect(gateEvaluate([])).toEqual({ ok: true, blocking: [] })
  })

  it('isFilled only counts non-whitespace content', () => {
    expect(isFilled('x')).toBe(true)
    expect(isFilled('  hello ')).toBe(true)
    expect(isFilled('')).toBe(false)
    expect(isFilled('   ')).toBe(false)
    expect(isFilled(null)).toBe(false)
    expect(isFilled(undefined)).toBe(false)
  })
})

describe('handover event: legal signing floor', () => {
  const base = {
    hasSignedOutgoing: false,
    hasSignedIncoming: false,
    hasSignedWitness: false,
    hasNoSuccessorGap: false,
    hasIncomingParty: false,
    countersignRequired: false,
    hasSignedCountersign: false,
  }

  it('accepts the ordinary case: outgoing + incoming', () => {
    expect(signingFloorDecision({ ...base, hasSignedOutgoing: true, hasSignedIncoming: true })).toEqual({
      ok: true,
      missing: [],
    })
  })

  it('rejects when the outgoing attestation is missing', () => {
    const r = signingFloorDecision({ ...base, hasSignedIncoming: true })
    expect(r.ok).toBe(false)
    expect(r.missing).toContain('outgoing_attestation')
  })

  it('rejects outgoing-only when a successor is expected (no witness path)', () => {
    const r = signingFloorDecision({ ...base, hasSignedOutgoing: true })
    expect(r.ok).toBe(false)
    expect(r.missing).toContain('incoming_acknowledgement_or_witness_with_no_successor_gap')
  })

  it('accepts the no-successor case: outgoing + witness + no-successor gap', () => {
    const r = signingFloorDecision({
      ...base,
      hasSignedOutgoing: true,
      hasSignedWitness: true,
      hasNoSuccessorGap: true,
    })
    expect(r).toEqual({ ok: true, missing: [] })
  })

  it('rejects a witness attestation WITHOUT the no-successor gap', () => {
    const r = signingFloorDecision({ ...base, hasSignedOutgoing: true, hasSignedWitness: true })
    expect(r.ok).toBe(false)
    expect(r.missing).toContain('incoming_acknowledgement_or_witness_with_no_successor_gap')
  })

  it('closes the witness path when a successor is designated but unsigned', () => {
    const blocked = signingFloorDecision({
      ...base,
      hasSignedOutgoing: true,
      hasIncomingParty: true,
      hasSignedWitness: true,
      hasNoSuccessorGap: true,
    })
    expect(blocked.ok).toBe(false)
    expect(blocked.missing).toEqual(['incoming_acknowledgement_or_witness_with_no_successor_gap'])
  })

  it('opens the witness path only when no incoming party is designated at all', () => {
    const met = signingFloorDecision({
      ...base,
      hasSignedOutgoing: true,
      hasIncomingParty: false,
      hasSignedWitness: true,
      hasNoSuccessorGap: true,
    })
    expect(met).toEqual({ ok: true, missing: [] })
  })

  it('requires a countersignature when the track enables Vier-Augen', () => {
    const r = signingFloorDecision({
      ...base,
      hasSignedOutgoing: true,
      hasSignedIncoming: true,
      countersignRequired: true,
    })
    expect(r).toEqual({ ok: false, missing: ['countersignature'] })
  })

  it('accepts a countersign-required track once the countersign party signs', () => {
    const r = signingFloorDecision({
      ...base,
      hasSignedOutgoing: true,
      hasSignedIncoming: true,
      countersignRequired: true,
      hasSignedCountersign: true,
    })
    expect(r).toEqual({ ok: true, missing: [] })
  })
})

describe('handover event: party-kind vocabulary', () => {
  it('accepts the four designated party kinds', () => {
    for (const k of ['outgoing', 'incoming', 'witness', 'countersign']) expect(isValidPartyKind(k)).toBe(true)
  })
  it('rejects anything outside the set', () => {
    expect(isValidPartyKind('observer')).toBe(false)
    expect(isValidPartyKind('')).toBe(false)
  })
})

describe('handover event: canonical JSON for the content hash', () => {
  it('sorts keys recursively, as the content hash needs', () => {
    expect(canonicalJsonString({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}')
  })
  it('is insensitive to object key insertion order', () => {
    expect(canonicalJsonString({ b: 1, a: { d: 4, c: 3 } })).toBe(canonicalJsonString({ a: { c: 3, d: 4 }, b: 1 }))
  })
  it('preserves array order (order is meaningful there)', () => {
    expect(canonicalJsonString([3, 1, 2])).toBe('[3,1,2]')
  })
})
