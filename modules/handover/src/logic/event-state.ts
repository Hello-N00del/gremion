// Pure decision logic of the handover event (no database, no IO): the state machine, the
// completeness gate verdict, the legal signing floor and the canonical JSON the snapshot hash is
// taken over. The store layer imports these and never re-implements the rules.

// State machine

/** The event procedure, in strict order. */
export const HANDOVER_STATES = ['PREPARING', 'READY', 'HANDOFF', 'SIGNED'] as const
export type HandoverState = (typeof HANDOVER_STATES)[number]

/** The gate is crossed leaving PREPARING: READY means the required set is satisfied. */
export const GATE_FROM: HandoverState = 'PREPARING'

/** The single legal transition out of `s`, or null at the terminal SIGNED. */
export function nextState(s: HandoverState): HandoverState | null {
  const i = HANDOVER_STATES.indexOf(s)
  return i >= 0 && i < HANDOVER_STATES.length - 1 ? HANDOVER_STATES[i + 1] : null
}

/** Only a single forward step is legal: no skips, no backward moves, no self. */
export function canTransition(from: HandoverState, to: HandoverState): boolean {
  return nextState(from) === to
}

/** Throws `Error('invalid_transition')` unless `from -> to` is the one legal forward step. */
export function assertTransition(from: HandoverState, to: HandoverState): void {
  if (!canTransition(from, to)) throw new Error('invalid_transition')
}

// Completeness gate

/**
 * One item the gate must clear. `filled` = the item has content; `hasGap` = a documented gap was
 * recorded for it (the force-complete escape hatch).
 */
export interface RequiredItem {
  id: string
  filled: boolean
  hasGap: boolean
}

export interface GateResult {
  ok: boolean
  /** ids of required items that are neither filled nor covered by a documented gap. */
  blocking: string[]
}

/** The event cannot leave PREPARING while a required item is neither filled nor gapped. */
export function gateEvaluate(items: RequiredItem[]): GateResult {
  const blocking = items.filter((i) => !i.filled && !i.hasGap).map((i) => i.id)
  return { ok: blocking.length === 0, blocking }
}

/** A body counts as filled only when it carries non-whitespace content. */
export function isFilled(body: string | null | undefined): boolean {
  return typeof body === 'string' && body.trim().length > 0
}

// Legal signing floor and the optional countersignature

export type PartyKind = 'outgoing' | 'incoming' | 'witness' | 'countersign'
export const PARTY_KINDS: readonly PartyKind[] = ['outgoing', 'incoming', 'witness', 'countersign']

export function isValidPartyKind(k: string): k is PartyKind {
  return (PARTY_KINDS as readonly string[]).includes(k)
}

export interface SigningFloorInput {
  /** at least one OUTGOING party has signed. */
  hasSignedOutgoing: boolean
  /** at least one INCOMING party has signed. */
  hasSignedIncoming: boolean
  /** at least one WITNESS party has signed (the no-successor path). */
  hasSignedWitness: boolean
  /** a 'no_successor' documented gap is on record (permits the witness path). */
  hasNoSuccessorGap: boolean
  /**
   * An INCOMING (successor) party is designated at all, signed or not. The witness path is legal
   * ONLY when no successor is designated, so a designated-but-unsigned successor can never be
   * bypassed by a witness.
   */
  hasIncomingParty: boolean
  /** this track requires a second (countersign) signature. */
  countersignRequired: boolean
  /** at least one COUNTERSIGN party has signed. */
  hasSignedCountersign: boolean
}

export interface SigningFloorResult {
  ok: boolean
  /** machine-readable list of unmet floor requirements. */
  missing: string[]
}

/**
 * The legal floor that must hold before SIGNED:
 *   - one OUTGOING attestation, AND
 *   - one INCOMING acknowledgement, OR, when no successor is designated, one WITNESS attestation
 *     together with a 'no successor' documented gap;
 *   - plus, when the track enables it, a COUNTERSIGN signature.
 * The store layer supplies the booleans from the signatory rows, the gaps and the track config.
 */
export function signingFloorDecision(i: SigningFloorInput): SigningFloorResult {
  const missing: string[] = []
  if (!i.hasSignedOutgoing) missing.push('outgoing_attestation')
  const incomingOk = i.hasSignedIncoming || (!i.hasIncomingParty && i.hasSignedWitness && i.hasNoSuccessorGap)
  if (!incomingOk) missing.push('incoming_acknowledgement_or_witness_with_no_successor_gap')
  if (i.countersignRequired && !i.hasSignedCountersign) missing.push('countersignature')
  return { ok: missing.length === 0, missing }
}

export interface SigningReachInput {
  /** an OUTGOING party is designated. */
  hasOutgoingParty: boolean
  /** an INCOMING (successor) party is designated. */
  hasIncomingParty: boolean
  /** a WITNESS party is designated. */
  hasWitnessParty: boolean
  /** this track requires a second (countersign) signature. */
  countersignRequired: boolean
  /** a COUNTERSIGN party is designated. */
  hasCountersignParty: boolean
}

/**
 * Whether the floor CAN still be met by the people designated right now. The designation is closed by the
 * first signature, so an event whose designated people can never satisfy the floor is a dead end from that
 * moment on; the first signature is refused instead. The no-successor gap is not asked for here: a gap can
 * still be recorded after a signature, a designation cannot.
 */
export function signingFloorReachable(i: SigningReachInput): SigningFloorResult {
  const missing: string[] = []
  if (!i.hasOutgoingParty) missing.push('outgoing_attestation')
  if (!i.hasIncomingParty && !i.hasWitnessParty) missing.push('incoming_acknowledgement_or_witness_with_no_successor_gap')
  if (i.countersignRequired && !i.hasCountersignParty) missing.push('countersignature')
  return { ok: missing.length === 0, missing }
}

// Canonical serialization for the snapshot content hash

/**
 * Deterministic JSON with recursively sorted object keys, so the snapshot's content hash is stable
 * regardless of property insertion order. Pure (no crypto); the caller feeds it to sha-256.
 */
export function canonicalJsonString(value: unknown): string {
  return JSON.stringify(sortDeep(value))
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep)
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>
    // fromEntries defines every key, so an own '__proto__' key is kept; an assignment would lose it
    return Object.fromEntries(Object.keys(source).sort().map((key) => [key, sortDeep(source[key])]))
  }
  return value
}
