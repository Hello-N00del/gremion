// modules/handover/src/store/events.ts
//
// The store ops of the handover event: create, read, list, the state machine, the signatories and their
// signatures, gaps, module steps and the questions of the successor. Freeze, finalize and the snapshot
// reads are in ./snapshots.ts, the records of a person in ./people.ts; both build on what is exported here.
//
// Every op that changes an event does so in ONE transaction that first locks the event row
// (SELECT ... FOR UPDATE, lockEvent). Sign, designate, transition, gaps, steps, questions, freeze and
// finalize therefore run one after the other per event: a frozen snapshot cannot miss a signature or a
// gap that was accepted, and a SIGNED event always has its finalized snapshot. The lock is taken on the
// event row only and always first; the snapshot tables are locked by their own functions, never here.
//
// The rules (state machine, gate, signing floor) are decided in ../logic; this file supplies the facts.
// A refusal is an HttpError with a stable code, answered by the route's wrap().
import type postgres from 'postgres'
import { HttpError } from '../http/routes/support.js'
import {
  canTransition,
  isValidPartyKind,
  signingFloorDecision,
  signingFloorReachable,
  type HandoverState,
  type PartyKind,
} from '../logic/event-state.js'
import { buildGateItems, gateBlocking, type GateItem } from '../logic/gate.js'
import { retainUntil } from '../logic/retention.js'
import { looksLikeSecret } from '../logic/secret-guard.js'
import type { Sql } from './index.js'

export type Tx = postgres.TransactionSql<{}>

/** How long every free-text field may be, in characters. Checked BEFORE the secret guard runs. */
export const LIMITS = {
  name: 200,
  capacity: 120,
  note: 2000,
  question: 2000,
  answer: 4000,
  userId: 200,
  actor: 200,
  code: 64,
  moduleId: 64,
  stepId: 64,
  steps: 100,
  signatories: 20,
} as const

export const NO_SUCCESSOR_CODE = 'no_successor'
const CODE_RE = /^[a-z][a-z0-9_]{0,63}$/
const ID_PART_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
export const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
/** A step-up time may run this far ahead of the leaf's clock (skew between the app and the leaf). */
const STEP_UP_SKEW_MS = 5 * 60_000

export interface Signatory {
  id: string
  partyKind: PartyKind
  userId: string
  displayName: string
  capacity: string | null
  stepUpAt: string | null
  signedAt: string | null
}

export interface Gap {
  id: string
  sectionId: string | null
  stepKey: string | null
  code: string
  note: string | null
  createdBy: string
  createdAt: string
}

export interface Step {
  moduleId: string
  stepId: string
  key: string
  required: boolean
  completedAt: string | null
  completedBy: string | null
}

export interface Contribution {
  moduleId: string
  sectionType: string
  status: 'ok' | 'inactive' | 'unavailable'
  payload: unknown
  fetchedAt: string
}

export interface Question {
  id: string
  askedBy: string
  question: string
  answeredBy: string | null
  answer: string | null
  createdAt: string
  answeredAt: string | null
}

export interface EventView {
  id: string
  trackId: string
  state: HandoverState
  outgoingUserId: string
  incomingUserId: string | null
  termEnd: string | null
  signatories: Signatory[]
  gaps: Gap[]
  steps: Step[]
  contributions: Contribution[]
  questions: Question[]
  gate: { ok: boolean; items: GateItem[] }
  floor: { ok: boolean; missing: string[] }
  frozen: boolean
  snapshotPending: boolean
  snapshotId: string | null
  createdAt: string
  signedAt: string | null
}

export interface EventSummary {
  id: string
  trackId: string
  state: HandoverState
  outgoingUserId: string
  incomingUserId: string | null
  termEnd: string | null
  frozen: boolean
  snapshotId: string | null
  createdAt: string
  signedAt: string | null
}

export interface SectionRow {
  id: string
  sectionType: string
  sourceKind: 'module' | 'guided' | 'free'
  moduleId: string | null
  title: string
  body: string | null
  required: boolean
  sortOrder: number
}

export interface EventRow {
  id: string
  trackId: string
  state: HandoverState
  outgoingUserId: string
  incomingUserId: string | null
  termEnd: string | null
  frozenAt: string | null
  signedAt: string | null
  createdAt: string
  countersignRequired: boolean
  snapshotId: string | null
}

export interface EventParts {
  sections: SectionRow[]
  signatories: Signatory[]
  gaps: Gap[]
  steps: Step[]
  contributions: Contribution[]
  questions: Question[]
}

const iso = (d: Date | string | null): string | null => (d === null ? null : d instanceof Date ? d.toISOString() : new Date(d).toISOString())
const isoReq = (d: Date | string): string => iso(d) as string

// Validation of what a caller sent

/** A free text: trimmed (it may be empty), within its cap, and (when asked) not a secret. The cap runs first. */
export function checkText(text: string, cap: number, opts: { secretGuard?: boolean } = {}): string {
  if (text.length > cap) throw new HttpError(422, 'text_too_long', { max: cap })
  const trimmed = text.trim()
  if (opts.secretGuard && trimmed !== '' && looksLikeSecret(trimmed).hit) throw new HttpError(422, 'looks_like_secret')
  return trimmed
}

function checkUserId(userId: string): string {
  const id = userId.trim()
  if (id === '') throw new HttpError(422, 'user_required')
  if (id.length > LIMITS.userId) throw new HttpError(422, 'text_too_long', { max: LIMITS.userId })
  return id
}

export function checkActor(actorId: string): string {
  const id = actorId.trim()
  if (id === '') throw new HttpError(400, 'actor_required')
  if (id.length > LIMITS.actor) throw new HttpError(400, 'actor_required')
  return id
}

function checkTermEnd(termEnd: string | null): string | null {
  if (termEnd === null) return null
  // year 0000 passes JavaScript and is no date for Postgres: refused here, never an internal error
  if (!DATE_RE.test(termEnd) || termEnd.startsWith('0000')) throw new HttpError(422, 'invalid_term_end')
  try {
    retainUntil(termEnd)
  } catch {
    throw new HttpError(422, 'invalid_term_end')
  }
  return termEnd
}

/** True for an error raised by Postgres with the given SQLSTATE (and constraint, when named). */
export function isPgError(err: unknown, code: string, constraint?: string): boolean {
  const e = err as { code?: unknown; constraint_name?: unknown } | null
  return e?.code === code && (constraint === undefined || e.constraint_name === constraint)
}

// Reading

const EVENT_COLUMNS = `
  e.id, e.track_id, e.state, e.outgoing_user_id, e.incoming_user_id, e.term_end::text AS term_end,
  e.frozen_at, e.signed_at, e.created_at, t.countersign_required, s.id AS snapshot_id`

interface EventDbRow {
  id: string
  track_id: string
  state: HandoverState
  outgoing_user_id: string
  incoming_user_id: string | null
  term_end: string | null
  frozen_at: Date | null
  signed_at: Date | null
  created_at: Date
  countersign_required: boolean
  snapshot_id: string | null
}

function toEventRow(r: EventDbRow): EventRow {
  return {
    id: r.id,
    trackId: r.track_id,
    state: r.state,
    outgoingUserId: r.outgoing_user_id,
    incomingUserId: r.incoming_user_id,
    termEnd: r.term_end,
    frozenAt: iso(r.frozen_at),
    signedAt: iso(r.signed_at),
    createdAt: isoReq(r.created_at),
    countersignRequired: r.countersign_required,
    snapshotId: r.snapshot_id,
  }
}

/** The event under the row lock held until the transaction ends. 404 `event_not_found` when there is none. */
export async function lockEvent(tx: Tx, eventId: string): Promise<EventRow> {
  const rows = await tx.unsafe<EventDbRow[]>(
    `SELECT ${EVENT_COLUMNS}
       FROM handover_event e
       JOIN handover_track t ON t.id = e.track_id
       LEFT JOIN handover_snapshot s ON s.event_id = e.id
      WHERE e.id = $1
        FOR UPDATE OF e`,
    [eventId],
  )
  if (!rows[0]) throw new HttpError(404, 'event_not_found')
  return toEventRow(rows[0])
}

async function readEvent(tx: Tx, eventId: string): Promise<EventRow> {
  const rows = await tx.unsafe<EventDbRow[]>(
    `SELECT ${EVENT_COLUMNS}
       FROM handover_event e
       JOIN handover_track t ON t.id = e.track_id
       LEFT JOIN handover_snapshot s ON s.event_id = e.id
      WHERE e.id = $1`,
    [eventId],
  )
  if (!rows[0]) throw new HttpError(404, 'event_not_found')
  return toEventRow(rows[0])
}

export async function loadParts(tx: Tx, row: EventRow): Promise<EventParts> {
  const sections = await tx<
    { id: string; section_type: string; source_kind: SectionRow['sourceKind']; module_id: string | null; title: string; body: string | null; required: boolean; sort_order: number }[]
  >`SELECT id, section_type, source_kind, module_id, title, body, required, sort_order
      FROM handover_section WHERE track_id = ${row.trackId} ORDER BY sort_order, created_at, id`
  const signatories = await tx<
    { id: string; party_kind: PartyKind; user_id: string; display_name: string; capacity: string | null; step_up_at: Date | null; signed_at: Date | null }[]
  >`SELECT id, party_kind, user_id, display_name, capacity, step_up_at, signed_at
      FROM handover_event_signatory WHERE event_id = ${row.id}
     ORDER BY CASE party_kind WHEN 'outgoing' THEN 1 WHEN 'incoming' THEN 2 WHEN 'witness' THEN 3 ELSE 4 END, created_at, id`
  const gaps = await tx<
    { id: string; section_id: string | null; step_key: string | null; code: string; note: string | null; created_by: string; created_at: Date }[]
  >`SELECT id, section_id, step_key, code, note, created_by, created_at
      FROM handover_event_gap WHERE event_id = ${row.id} ORDER BY created_at, id`
  const steps = await tx<
    { module_id: string; step_id: string; required: boolean; completed_at: Date | null; completed_by: string | null }[]
  >`SELECT module_id, step_id, required, completed_at, completed_by
      FROM handover_event_step WHERE event_id = ${row.id} ORDER BY module_id, step_id`
  const contributions = await tx<
    { module_id: string; section_type: string; status: Contribution['status']; payload: unknown; fetched_at: Date }[]
  >`SELECT module_id, section_type, status, payload, fetched_at
      FROM handover_event_contribution WHERE event_id = ${row.id} ORDER BY module_id, section_type`
  const questions = await tx<
    { id: string; asked_by: string; question: string; answered_by: string | null; answer: string | null; created_at: Date; answered_at: Date | null }[]
  >`SELECT id, asked_by, question, answered_by, answer, created_at, answered_at
      FROM handover_event_question WHERE event_id = ${row.id} ORDER BY created_at, id`
  return {
    sections: sections.map((s) => ({
      id: s.id,
      sectionType: s.section_type,
      sourceKind: s.source_kind,
      moduleId: s.module_id,
      title: s.title,
      body: s.body,
      required: s.required,
      sortOrder: s.sort_order,
    })),
    signatories: signatories.map(toSignatory),
    gaps: gaps.map(toGap),
    steps: steps.map((s) => ({
      moduleId: s.module_id,
      stepId: s.step_id,
      key: `${s.module_id}:${s.step_id}`,
      required: s.required,
      completedAt: iso(s.completed_at),
      completedBy: s.completed_by,
    })),
    contributions: contributions.map((c) => ({ moduleId: c.module_id, sectionType: c.section_type, status: c.status, payload: c.payload, fetchedAt: isoReq(c.fetched_at) })),
    questions: questions.map(toQuestion),
  }
}

function toSignatory(r: { id: string; party_kind: PartyKind; user_id: string; display_name: string; capacity: string | null; step_up_at: Date | null; signed_at: Date | null }): Signatory {
  return {
    id: r.id,
    partyKind: r.party_kind,
    userId: r.user_id,
    displayName: r.display_name,
    capacity: r.capacity,
    stepUpAt: iso(r.step_up_at),
    signedAt: iso(r.signed_at),
  }
}

function toGap(r: { id: string; section_id: string | null; step_key: string | null; code: string; note: string | null; created_by: string; created_at: Date }): Gap {
  return { id: r.id, sectionId: r.section_id, stepKey: r.step_key, code: r.code, note: r.note, createdBy: r.created_by, createdAt: isoReq(r.created_at) }
}

function toQuestion(r: { id: string; asked_by: string; question: string; answered_by: string | null; answer: string | null; created_at: Date; answered_at: Date | null }): Question {
  return { id: r.id, askedBy: r.asked_by, question: r.question, answeredBy: r.answered_by, answer: r.answer, createdAt: isoReq(r.created_at), answeredAt: iso(r.answered_at) }
}

/** The gate and the signing floor of one event, decided by ../logic from the rows. */
export function evaluate(row: EventRow, parts: EventParts): { gate: EventView['gate']; floor: EventView['floor'] } {
  const items = buildGateItems({
    sections: parts.sections.map((s) => ({ id: s.id, sourceKind: s.sourceKind, moduleId: s.moduleId, sectionType: s.sectionType, required: s.required, body: s.body })),
    steps: parts.steps.map((s) => ({ moduleId: s.moduleId, stepId: s.stepId, required: s.required, completedAt: s.completedAt })),
    gaps: parts.gaps.map((g) => ({ sectionId: g.sectionId, stepKey: g.stepKey })),
    contributions: parts.contributions.map((c) => ({ moduleId: c.moduleId, sectionType: c.sectionType, status: c.status })),
  })
  const signed = (kind: PartyKind): boolean => parts.signatories.some((s) => s.partyKind === kind && s.signedAt !== null)
  const floor = signingFloorDecision({
    hasSignedOutgoing: signed('outgoing'),
    hasSignedIncoming: signed('incoming'),
    hasSignedWitness: signed('witness'),
    hasNoSuccessorGap: parts.gaps.some((g) => g.code === NO_SUCCESSOR_CODE && g.sectionId === null && g.stepKey === null),
    hasIncomingParty: parts.signatories.some((s) => s.partyKind === 'incoming'),
    countersignRequired: row.countersignRequired,
    hasSignedCountersign: signed('countersign'),
  })
  return { gate: { ok: gateBlocking(items).length === 0, items }, floor }
}

export function viewOf(row: EventRow, parts: EventParts): EventView {
  const { gate, floor } = evaluate(row, parts)
  const frozen = row.frozenAt !== null
  return {
    id: row.id,
    trackId: row.trackId,
    state: row.state,
    outgoingUserId: row.outgoingUserId,
    incomingUserId: row.incomingUserId,
    termEnd: row.termEnd,
    signatories: parts.signatories,
    gaps: parts.gaps,
    steps: parts.steps,
    contributions: parts.contributions,
    questions: parts.questions,
    gate,
    floor,
    frozen,
    snapshotPending: frozen && row.state !== 'SIGNED',
    snapshotId: row.snapshotId,
    createdAt: row.createdAt,
    signedAt: row.signedAt,
  }
}

/** The view of an event as it is right now, inside a transaction that already holds (or does not need) the lock. */
export async function viewIn(tx: Tx, eventId: string): Promise<EventView> {
  const row = await readEvent(tx, eventId)
  return viewOf(row, await loadParts(tx, row))
}

/** One consistent read of an event. 404 `event_not_found` when there is none. */
export async function getEventView(sql: Sql, eventId: string): Promise<EventView> {
  return sql.begin('isolation level repeatable read read only', (tx) => viewIn(tx, eventId))
}

export interface EventFilter {
  trackId?: string
  state?: HandoverState
  termFrom?: string
  termTo?: string
  userId?: string
}

const LIST_LIMIT = 500

export async function listEvents(sql: Sql, f: EventFilter): Promise<EventSummary[]> {
  const rows = await sql<EventDbRow[]>`
    SELECT e.id, e.track_id, e.state, e.outgoing_user_id, e.incoming_user_id, e.term_end::text AS term_end,
           e.frozen_at, e.signed_at, e.created_at, false AS countersign_required, s.id AS snapshot_id
      FROM handover_event e
      LEFT JOIN handover_snapshot s ON s.event_id = e.id
     WHERE true
       ${f.trackId ? sql`AND e.track_id = ${f.trackId}` : sql``}
       ${f.state ? sql`AND e.state = ${f.state}` : sql``}
       ${f.termFrom ? sql`AND e.term_end >= ${f.termFrom}::date` : sql``}
       ${f.termTo ? sql`AND e.term_end <= ${f.termTo}::date` : sql``}
       ${
         f.userId
           ? sql`AND (e.outgoing_user_id = ${f.userId} OR e.incoming_user_id = ${f.userId}
                      OR EXISTS (SELECT 1 FROM handover_event_signatory g WHERE g.event_id = e.id AND g.user_id = ${f.userId}))`
           : sql``
       }
     ORDER BY e.created_at DESC, e.id
     LIMIT ${LIST_LIMIT}`
  return rows.map((r) => {
    const e = toEventRow(r)
    return {
      id: e.id,
      trackId: e.trackId,
      state: e.state,
      outgoingUserId: e.outgoingUserId,
      incomingUserId: e.incomingUserId,
      termEnd: e.termEnd,
      frozen: e.frozenAt !== null,
      snapshotId: e.snapshotId,
      createdAt: e.createdAt,
      signedAt: e.signedAt,
    }
  })
}

// Creating

export interface CreateEventInput {
  trackId: string
  outgoingUserId: string
  outgoingName: string
  incomingUserId: string | null
  incomingName: string
  termEnd: string | null
  requiredSteps: { moduleId: string; stepId: string }[]
  actorId: string
}

export async function createEvent(sql: Sql, input: CreateEventInput): Promise<EventView> {
  checkActor(input.actorId)
  const outgoingUserId = checkUserId(input.outgoingUserId)
  const incomingUserId = input.incomingUserId === null ? null : checkUserId(input.incomingUserId)
  const outgoingName = checkText(input.outgoingName, LIMITS.name, { secretGuard: true })
  const incomingName = checkText(input.incomingName, LIMITS.name, { secretGuard: true })
  if (outgoingName === '') throw new HttpError(422, 'name_required')
  if (incomingUserId !== null && incomingName === '') throw new HttpError(422, 'name_required')
  if (incomingUserId === outgoingUserId) throw new HttpError(422, 'same_person')
  const termEnd = checkTermEnd(input.termEnd)
  if (input.requiredSteps.length > LIMITS.steps) throw new HttpError(422, 'too_many_steps', { max: LIMITS.steps })
  const steps = new Map<string, { moduleId: string; stepId: string }>()
  for (const s of input.requiredSteps) {
    if (!ID_PART_RE.test(s.moduleId) || !ID_PART_RE.test(s.stepId)) throw new HttpError(422, 'invalid_step')
    steps.set(`${s.moduleId}:${s.stepId}`, s)
  }

  try {
    return await sql.begin(async (tx) => {
      const [track] = await tx<{ archived_at: Date | null }[]>`SELECT archived_at FROM handover_track WHERE id = ${input.trackId} FOR SHARE`
      if (!track) throw new HttpError(404, 'track_not_found')
      if (track.archived_at !== null) throw new HttpError(409, 'track_archived')
      const [ev] = await tx<{ id: string }[]>`
        INSERT INTO handover_event (track_id, outgoing_user_id, incoming_user_id, term_end)
        VALUES (${input.trackId}, ${outgoingUserId}, ${incomingUserId}, ${termEnd}::date) RETURNING id`
      await tx`INSERT INTO handover_event_signatory (event_id, party_kind, user_id, display_name) VALUES (${ev!.id}, 'outgoing', ${outgoingUserId}, ${outgoingName})`
      if (incomingUserId !== null) {
        await tx`INSERT INTO handover_event_signatory (event_id, party_kind, user_id, display_name) VALUES (${ev!.id}, 'incoming', ${incomingUserId}, ${incomingName})`
      }
      for (const s of steps.values()) {
        await tx`INSERT INTO handover_event_step (event_id, module_id, step_id, required) VALUES (${ev!.id}, ${s.moduleId}, ${s.stepId}, true)`
      }
      return viewIn(tx, ev!.id)
    })
  } catch (err) {
    if (isPgError(err, '23505', 'uq_handover_event_open')) throw new HttpError(409, 'event_open')
    throw err
  }
}

// The state machine

/**
 * One step forward. PREPARING -> READY and READY -> HANDOFF need the gate clear (checked on both: a
 * section can be emptied in between); HANDOFF -> SIGNED is never a transition, only `finalize` sets it.
 */
export async function transition(sql: Sql, eventId: string, to: HandoverState, _actorId: string): Promise<EventView> {
  return sql.begin(async (tx) => {
    const row = await lockEvent(tx, eventId)
    if (to === 'SIGNED') throw new HttpError(409, 'finalize_required')
    if (!canTransition(row.state, to)) throw new HttpError(409, 'invalid_transition', { from: row.state, to })
    const parts = await loadParts(tx, row)
    const { gate } = evaluate(row, parts)
    if (!gate.ok) throw new HttpError(422, 'gate_open', { blocking: gateBlocking(gate.items) })
    await tx`UPDATE handover_event SET state = ${to}, updated_at = now() WHERE id = ${eventId}`
    return viewIn(tx, eventId)
  })
}

// Signatories and signatures

/** True for an id that is already a pseudonym (the erasure in people.ts writes it): nobody signs with it. */
export function isPseudonym(userId: string): boolean {
  return userId.startsWith('erased-')
}

interface Designated {
  party_kind: string
  user_id: string
  signed: boolean
}

/** A designated person who was erased before they signed: the signature can never come. */
const isVacant = (d: Designated): boolean => !d.signed && isPseudonym(d.user_id)

/**
 * Refuses (422 `floor_unreachable`) a designation that can never meet the signing floor. A vacant party
 * counts for nothing, and a vacant incoming party still closes the witness path (the floor allows a witness
 * only when no successor is designated), so it has to be replaced or removed.
 */
function assertFloorReachable(designated: Designated[], countersignRequired: boolean): void {
  const has = (kind: PartyKind): boolean => designated.some((d) => d.party_kind === kind && !isVacant(d))
  const reach = signingFloorReachable({
    hasOutgoingParty: has('outgoing'),
    hasIncomingParty: has('incoming'),
    hasWitnessParty: has('witness') && !designated.some((d) => d.party_kind === 'incoming'),
    countersignRequired,
    hasCountersignParty: has('countersign'),
  })
  if (!reach.ok) throw new HttpError(422, 'floor_unreachable', { missing: reach.missing })
}

/**
 * After the first signature the designation is closed (409 `signatories_locked`), with one exception: a
 * vacant party may be replaced. Everybody else stays as they are, at most one person is added per vacant
 * party that goes, in the same role, or as a witness for a successor; the result must reach the floor.
 */
function assertOnlyVacantReplaced(existing: Designated[], wanted: { partyKind: PartyKind; userId: string }[], countersignRequired: boolean): void {
  const same = (d: Designated, w: { partyKind: string; userId: string }): boolean => d.party_kind === w.partyKind && d.user_id === w.userId
  const removed = existing.filter((d) => !wanted.some((w) => same(d, w)))
  if (removed.length === 0 || !removed.every(isVacant)) throw new HttpError(409, 'signatories_locked')
  const open = removed.map((d) => d.party_kind)
  const added = wanted.filter((w) => !existing.some((d) => same(d, w)))
  // the exact roles first, so that a witness does not take the place of a successor who is named too
  for (const w of [...added.filter((a) => a.partyKind !== 'witness'), ...added.filter((a) => a.partyKind === 'witness')]) {
    const exact = open.indexOf(w.partyKind)
    const at = exact < 0 && w.partyKind === 'witness' ? open.indexOf('incoming') : exact
    if (at < 0) throw new HttpError(409, 'signatories_locked')
    open.splice(at, 1)
  }
  const kept = existing.filter((d) => !removed.includes(d))
  assertFloorReachable([...kept, ...added.map((w) => ({ party_kind: w.partyKind, user_id: w.userId, signed: false }))], countersignRequired)
}

export interface SignatoryInput {
  partyKind: string
  userId: string
  displayName: string
}

/**
 * Replaces the designation (who signs, in which role) while nobody has signed and the event is not frozen;
 * after a signature only a party who was erased unsigned can be replaced (assertOnlyVacantReplaced).
 * Rows of people who stay keep their id. A person holds one role only; one outgoing party is required, at
 * most one countersignature, and one is required when the track asks for it.
 */
export async function designateSignatories(sql: Sql, eventId: string, list: SignatoryInput[]): Promise<EventView> {
  if (list.length > LIMITS.signatories) throw new HttpError(422, 'too_many_signatories', { max: LIMITS.signatories })
  const wanted = list.map((s) => {
    if (!isValidPartyKind(s.partyKind)) throw new HttpError(422, 'invalid_party_kind')
    const displayName = checkText(s.displayName, LIMITS.name, { secretGuard: true })
    if (displayName === '') throw new HttpError(422, 'name_required')
    return { partyKind: s.partyKind, userId: checkUserId(s.userId), displayName }
  })
  const roleOf = new Map<string, PartyKind>()
  for (const w of wanted) {
    const seen = roleOf.get(w.userId)
    if (seen !== undefined) throw new HttpError(422, seen === w.partyKind ? 'duplicate_signatory' : 'same_person')
    roleOf.set(w.userId, w.partyKind)
  }
  const ofKind = (k: PartyKind) => wanted.filter((w) => w.partyKind === k)
  if (ofKind('outgoing').length === 0) throw new HttpError(422, 'outgoing_required')
  if (ofKind('countersign').length > 1) throw new HttpError(422, 'too_many_countersign')

  try {
    return await sql.begin(async (tx) => {
      const row = await lockEvent(tx, eventId)
      if (row.frozenAt !== null) throw new HttpError(409, 'signatories_locked')
      const now = await tx<Designated[]>`
        SELECT party_kind, user_id, signed_at IS NOT NULL AS signed FROM handover_event_signatory WHERE event_id = ${eventId}`
      const signatureExists = now.some((d) => d.signed)
      if (signatureExists && !now.some(isVacant)) throw new HttpError(409, 'signatories_locked')
      if (row.countersignRequired && ofKind('countersign').length === 0) throw new HttpError(422, 'countersign_required')
      if (signatureExists) assertOnlyVacantReplaced(now, wanted, row.countersignRequired)

      // The rows of this event are locked by id, in id order, BEFORE any of them is written: the erasure of a
      // person locks every signatory row in id order too, so the two can wait for each other but never
      // deadlock. The writes below then run on rows this transaction already holds.
      const existing = await tx<{ id: string; party_kind: string; user_id: string }[]>`
        SELECT id, party_kind, user_id FROM handover_event_signatory WHERE event_id = ${eventId} ORDER BY id FOR UPDATE`
      const keep = new Set<string>()
      for (const w of wanted) {
        const hit = existing.find((e) => e.party_kind === w.partyKind && e.user_id === w.userId)
        if (hit) {
          keep.add(hit.id)
          // after a signature the people who stay keep the name they were entered under
          if (!signatureExists) await tx`UPDATE handover_event_signatory SET display_name = ${w.displayName} WHERE id = ${hit.id}`
        } else {
          const [ins] = await tx<{ id: string }[]>`
            INSERT INTO handover_event_signatory (event_id, party_kind, user_id, display_name)
            VALUES (${eventId}, ${w.partyKind}, ${w.userId}, ${w.displayName}) RETURNING id`
          keep.add(ins!.id)
        }
      }
      for (const e of existing) {
        if (!keep.has(e.id)) await tx`DELETE FROM handover_event_signatory WHERE id = ${e.id}`
      }
      const outgoing = ofKind('outgoing')
      const incoming = ofKind('incoming')
      const outgoingUserId = (outgoing.find((o) => o.userId === row.outgoingUserId) ?? outgoing[0]!).userId
      const incomingUserId = incoming.length === 0 ? null : (incoming.find((i) => i.userId === row.incomingUserId) ?? incoming[0]!).userId
      await tx`
        UPDATE handover_event SET outgoing_user_id = ${outgoingUserId}, incoming_user_id = ${incomingUserId}, updated_at = now()
         WHERE id = ${eventId}`
      return viewIn(tx, eventId)
    })
  } catch (err) {
    if (isPgError(err, '23505', 'uq_handover_event_open')) throw new HttpError(409, 'event_open')
    throw err
  }
}

export interface SignInput {
  stepUpAt: string
  capacity: string
}

/**
 * Records the signature of the designated person. Only that person signs (403); a repeat returns the
 * stored row and writes nothing, also after the freeze (a late double click); a new signature needs the
 * event in HANDOFF and not frozen (409), a capacity (422) that is not a secret, and a step-up time in
 * the one form the database gives back unchanged, so the snapshot holds it exactly as it was sent. The
 * designated people must also be able to meet the signing floor (422 `floor_unreachable`; a person who was
 * erased unsigned cannot): the first signature closes the designation, so a signature that leaves the
 * event unable to ever pass the freeze is refused while the designation can still be fixed.
 */
export async function sign(sql: Sql, eventId: string, signatoryId: string, input: SignInput, actorId: string): Promise<Signatory> {
  const actor = checkActor(actorId)
  return sql.begin(async (tx) => {
    const row = await lockEvent(tx, eventId)
    const [s] = await tx<
      { id: string; party_kind: PartyKind; user_id: string; display_name: string; capacity: string | null; step_up_at: Date | null; signed_at: Date | null }[]
    >`SELECT id, party_kind, user_id, display_name, capacity, step_up_at, signed_at
        FROM handover_event_signatory WHERE id = ${signatoryId} AND event_id = ${eventId}`
    if (!s) throw new HttpError(404, 'signatory_not_found')
    if (s.user_id !== actor) throw new HttpError(403, 'not_signatory')
    if (s.signed_at !== null) return toSignatory(s)

    const capacity = checkText(input.capacity, LIMITS.capacity, { secretGuard: true })
    if (capacity === '') throw new HttpError(422, 'capacity_required')
    const stepUp = new Date(input.stepUpAt)
    // year 0000 passes JavaScript and is no timestamp for Postgres: refused here, never an internal error
    if (
      !ISO_RE.test(input.stepUpAt) ||
      input.stepUpAt.startsWith('0000') ||
      Number.isNaN(stepUp.getTime()) ||
      stepUp.toISOString() !== input.stepUpAt ||
      stepUp.getTime() > Date.now() + STEP_UP_SKEW_MS
    ) {
      throw new HttpError(422, 'invalid_step_up')
    }
    if (row.frozenAt !== null) throw new HttpError(409, 'frozen')
    if (row.state !== 'HANDOFF') throw new HttpError(409, 'wrong_state', { state: row.state })
    // The first signature closes the designation. If the people designated now can never meet the floor, the
    // event would be stuck: nobody can be added and the freeze can never pass. Refuse instead.
    const designated = await tx<Designated[]>`
      SELECT party_kind, user_id, signed_at IS NOT NULL AS signed FROM handover_event_signatory WHERE event_id = ${eventId}`
    assertFloorReachable(designated, row.countersignRequired)

    const [done] = await tx<
      { id: string; party_kind: PartyKind; user_id: string; display_name: string; capacity: string | null; step_up_at: Date | null; signed_at: Date | null }[]
    >`UPDATE handover_event_signatory SET capacity = ${capacity}, step_up_at = ${input.stepUpAt}::timestamptz, signed_at = now()
       WHERE id = ${signatoryId}
   RETURNING id, party_kind, user_id, display_name, capacity, step_up_at, signed_at`
    await tx`UPDATE handover_event SET updated_at = now() WHERE id = ${eventId}`
    return toSignatory(done!)
  })
}

// Gaps, steps, questions: what an event accepts until it is frozen

export function assertOpenForChange(row: EventRow): void {
  if (row.frozenAt !== null) throw new HttpError(409, 'frozen')
}

export interface GapInput {
  sectionId: string | null
  stepKey: string | null
  code: string
  note: string | null
}

/**
 * Records why something is missing. The same target and code again is the same gap: a note that is not sent
 * leaves the stored one alone, and a note that changes it names the person who changed it.
 */
export async function addGap(sql: Sql, eventId: string, input: GapInput, actorId: string): Promise<{ gap: Gap; created: boolean }> {
  const actor = checkActor(actorId)
  if (!CODE_RE.test(input.code)) throw new HttpError(422, 'invalid_gap_code')
  if (input.sectionId !== null && input.stepKey !== null) throw new HttpError(422, 'gap_target_ambiguous')
  // an event-level statement that opens the witness path: never a remark on one section or step
  if (input.code === NO_SUCCESSOR_CODE && (input.sectionId !== null || input.stepKey !== null)) throw new HttpError(422, 'invalid_gap_code')
  const note = input.note === null ? null : checkText(input.note, LIMITS.note, { secretGuard: true })
  return sql.begin(async (tx) => {
    const row = await lockEvent(tx, eventId)
    assertOpenForChange(row)
    if (input.sectionId !== null) {
      const [s] = await tx`SELECT 1 FROM handover_section WHERE id = ${input.sectionId} AND track_id = ${row.trackId}`
      if (!s) throw new HttpError(404, 'section_not_found')
    }
    if (input.stepKey !== null) {
      const [s] = await tx`SELECT 1 FROM handover_event_step WHERE event_id = ${eventId} AND module_id || ':' || step_id = ${input.stepKey}`
      if (!s) throw new HttpError(404, 'step_not_found')
    }
    const [same] = await tx<{ id: string }[]>`
      SELECT id FROM handover_event_gap
       WHERE event_id = ${eventId} AND code = ${input.code}
         AND section_id IS NOT DISTINCT FROM ${input.sectionId}::uuid AND step_key IS NOT DISTINCT FROM ${input.stepKey}`
    let id: string
    let created = false
    if (same) {
      id = same.id
      if (note !== null) await tx`UPDATE handover_event_gap SET note = ${note}, created_by = ${actor} WHERE id = ${id} AND note IS DISTINCT FROM ${note}`
    } else {
      const [ins] = await tx<{ id: string }[]>`
        INSERT INTO handover_event_gap (event_id, section_id, step_key, code, note, created_by)
        VALUES (${eventId}, ${input.sectionId}, ${input.stepKey}, ${input.code}, ${note}, ${actor}) RETURNING id`
      id = ins!.id
      created = true
    }
    await tx`UPDATE handover_event SET updated_at = now() WHERE id = ${eventId}`
    const [g] = await tx<{ id: string; section_id: string | null; step_key: string | null; code: string; note: string | null; created_by: string; created_at: Date }[]>`
      SELECT id, section_id, step_key, code, note, created_by, created_at FROM handover_event_gap WHERE id = ${id}`
    return { gap: toGap(g!), created }
  })
}

/** Marks a module step done. A repeat returns the stored row (the first person stays recorded). */
export async function completeStep(sql: Sql, eventId: string, stepKey: string, actorId: string): Promise<Step> {
  const actor = checkActor(actorId)
  return sql.begin(async (tx) => {
    const row = await lockEvent(tx, eventId)
    const [s] = await tx<{ module_id: string; step_id: string; required: boolean; completed_at: Date | null; completed_by: string | null }[]>`
      SELECT module_id, step_id, required, completed_at, completed_by FROM handover_event_step
       WHERE event_id = ${eventId} AND module_id || ':' || step_id = ${stepKey}`
    if (!s) throw new HttpError(404, 'step_not_found')
    let cur = s
    if (s.completed_at === null) {
      assertOpenForChange(row)
      const [done] = await tx<{ module_id: string; step_id: string; required: boolean; completed_at: Date | null; completed_by: string | null }[]>`
        UPDATE handover_event_step SET completed_at = now(), completed_by = ${actor}
         WHERE event_id = ${eventId} AND module_id = ${s.module_id} AND step_id = ${s.step_id}
     RETURNING module_id, step_id, required, completed_at, completed_by`
      await tx`UPDATE handover_event SET updated_at = now() WHERE id = ${eventId}`
      cur = done!
    }
    return {
      moduleId: cur.module_id,
      stepId: cur.step_id,
      key: `${cur.module_id}:${cur.step_id}`,
      required: cur.required,
      completedAt: iso(cur.completed_at),
      completedBy: cur.completed_by,
    }
  })
}

export async function addQuestion(sql: Sql, eventId: string, text: string, actorId: string): Promise<Question> {
  const actor = checkActor(actorId)
  const question = checkText(text, LIMITS.question, { secretGuard: true })
  if (question === '') throw new HttpError(422, 'question_required')
  return sql.begin(async (tx) => {
    const row = await lockEvent(tx, eventId)
    assertOpenForChange(row)
    const [q] = await tx<{ id: string; asked_by: string; question: string; answered_by: string | null; answer: string | null; created_at: Date; answered_at: Date | null }[]>`
      INSERT INTO handover_event_question (event_id, asked_by, question) VALUES (${eventId}, ${actor}, ${question})
   RETURNING id, asked_by, question, answered_by, answer, created_at, answered_at`
    await tx`UPDATE handover_event SET updated_at = now() WHERE id = ${eventId}`
    return toQuestion(q!)
  })
}

export async function answerQuestion(sql: Sql, questionId: string, text: string, actorId: string): Promise<Question> {
  const actor = checkActor(actorId)
  const answer = checkText(text, LIMITS.answer, { secretGuard: true })
  if (answer === '') throw new HttpError(422, 'answer_required')
  const [owner] = await sql<{ event_id: string }[]>`SELECT event_id FROM handover_event_question WHERE id = ${questionId}`
  if (!owner) throw new HttpError(404, 'question_not_found')
  return sql.begin(async (tx) => {
    const row = await lockEvent(tx, owner.event_id)
    assertOpenForChange(row)
    const [q] = await tx<{ id: string; asked_by: string; question: string; answered_by: string | null; answer: string | null; created_at: Date; answered_at: Date | null }[]>`
      UPDATE handover_event_question SET answer = ${answer}, answered_by = ${actor}, answered_at = now()
       WHERE id = ${questionId}
   RETURNING id, asked_by, question, answered_by, answer, created_at, answered_at`
    if (!q) throw new HttpError(404, 'question_not_found')
    await tx`UPDATE handover_event SET updated_at = now() WHERE id = ${owner.event_id}`
    return toQuestion(q)
  })
}
