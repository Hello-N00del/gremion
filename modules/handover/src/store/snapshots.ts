// modules/handover/src/store/snapshots.ts
//
// Freeze, finalize, snapshot reads and redactions.
//
// The finish of a handover spans two databases (this one and the kernel's audit chain) that cannot share
// a transaction, so the order is fixed and every step is safe to repeat:
//   1. freeze    builds the sealed snapshot once (idempotent: a second call returns the stored one),
//   2. (the app writes the audit entry carrying the snapshot's content hash),
//   3. finalize  records the audit anchor through handover_finalize_snapshot and sets SIGNED.
// A crash after 1 or 2 leaves the event in HANDOFF with `snapshotPending`; the retry finishes it.
//
// Freeze and finalize run under the event row lock (see ./events.ts), so a signature, gap or
// designation either lands before the freeze and is in the snapshot, or after it and is refused.
import { HttpError } from '../http/routes/support.js'
import { SNAPSHOT_RETENTION, TRACK_RETENTION, retainUntil, retentionAnchor } from '../logic/retention.js'
import { buildSnapshot, verifySnapshot, type SnapshotStructure, type StoredSnapshotValue } from '../logic/snapshot.js'
import { checkActor, evaluate, isPgError, loadParts, lockEvent, type EventParts, type EventRow, type Tx } from './events.js'
import type { Sql } from './index.js'

/** Redaction reasons are codes, never free text: the reason of a redaction is itself sealed and cannot be erased. */
export const REDACTION_REASONS = ['erasure_request', 'rectification', 'person_erasure'] as const
export type RedactionReason = (typeof REDACTION_REASONS)[number]

const VALUE_CHUNK = 1000
const DIGITS_RE = /^\d{1,18}$/

export interface FrozenSnapshot {
  snapshotId: string
  contentHash: string
}

/**
 * The document the snapshot seals: the facts of one event at the moment of the freeze. Strings only as
 * values at array-indexed paths, never as object keys, so a redaction can reach every person's data by path.
 */
export function buildDocument(row: EventRow, parts: EventParts, track: { id: string; key: string; name: string }, frozenAt: string): Record<string, unknown> {
  const signedTimes = parts.signatories.flatMap((s) => (s.signedAt === null ? [] : [s.signedAt])).sort()
  const lastSigned = signedTimes[signedTimes.length - 1] ?? frozenAt
  const anchor = retentionAnchor(row.termEnd, lastSigned)
  return {
    v: 1,
    frozenAt,
    track,
    event: {
      id: row.id,
      trackId: row.trackId,
      outgoingUserId: row.outgoingUserId,
      incomingUserId: row.incomingUserId,
      termEnd: row.termEnd,
      createdAt: row.createdAt,
    },
    sections: parts.sections.map((s) => ({
      id: s.id,
      sectionType: s.sectionType,
      sourceKind: s.sourceKind,
      moduleId: s.moduleId,
      title: s.title,
      body: s.body,
      required: s.required,
      sortOrder: s.sortOrder,
    })),
    signatories: parts.signatories.map((s) => ({
      id: s.id,
      partyKind: s.partyKind,
      userId: s.userId,
      displayName: s.displayName,
      capacity: s.capacity,
      stepUpAt: s.stepUpAt,
      signedAt: s.signedAt,
    })),
    gaps: parts.gaps.map((g) => ({ id: g.id, sectionId: g.sectionId, stepKey: g.stepKey, code: g.code, note: g.note, createdBy: g.createdBy, createdAt: g.createdAt })),
    steps: parts.steps.map((s) => ({ moduleId: s.moduleId, stepId: s.stepId, required: s.required, completedAt: s.completedAt, completedBy: s.completedBy })),
    contributions: parts.contributions.map((c) => ({ moduleId: c.moduleId, sectionType: c.sectionType, status: c.status, payload: c.payload, fetchedAt: c.fetchedAt })),
    questions: parts.questions.map((q) => ({ id: q.id, askedBy: q.askedBy, question: q.question, answeredBy: q.answeredBy, answer: q.answer, createdAt: q.createdAt, answeredAt: q.answeredAt })),
    retention: {
      rowId: TRACK_RETENTION.rowId,
      snapshotRowId: SNAPSHOT_RETENTION.rowId,
      years: TRACK_RETENTION.years,
      anchor: anchor.anchor,
      anchorDate: anchor.date,
      retainUntil: retainUntil(anchor.date),
    },
  }
}

/**
 * Seals the event. HANDOFF only, with the signing floor met and the gate clear (422 `floor_not_met` with
 * `missing`, 422 `gate_open` with `blocking`). Idempotent: once a snapshot exists the same
 * `{ snapshotId, contentHash }` is returned and nothing is built again (a rebuild would draw new salts).
 */
export async function freeze(sql: Sql, eventId: string): Promise<FrozenSnapshot> {
  return sql.begin(async (tx) => {
    const row = await lockEvent(tx, eventId)
    const [existing] = await tx<{ id: string; content_hash: string }[]>`SELECT id, content_hash FROM handover_snapshot WHERE event_id = ${eventId}`
    if (existing) return { snapshotId: existing.id, contentHash: existing.content_hash }
    if (row.state !== 'HANDOFF') throw new HttpError(409, 'wrong_state', { state: row.state })

    // The track and its playbook are read under a share lock: the erasure of a person rewrites them under
    // an exclusive one, so it either finishes before this read or waits until this snapshot is committed
    // (and then finds the name in it). Same order as the erasure: track, then sections by id.
    await tx`SELECT 1 FROM handover_track WHERE id = ${row.trackId} FOR SHARE`
    await tx`SELECT 1 FROM handover_section WHERE track_id = ${row.trackId} ORDER BY id FOR SHARE`
    const parts = await loadParts(tx, row)
    const { gate, floor } = evaluate(row, parts)
    if (!floor.ok) throw new HttpError(422, 'floor_not_met', { missing: floor.missing })
    if (!gate.ok) throw new HttpError(422, 'gate_open', { blocking: gate.items.filter((i) => i.required && i.state === 'open').map((i) => i.id) })

    const [track] = await tx<{ id: string; key: string; name: string }[]>`SELECT id, key, name FROM handover_track WHERE id = ${row.trackId}`
    const [clock] = await tx<{ ts: Date }[]>`SELECT now() AS ts`
    const built = buildSnapshot(buildDocument(row, parts, track!, clock!.ts.toISOString()))

    const [snap] = await tx<{ id: string }[]>`
      INSERT INTO handover_snapshot (event_id, payload, content_hash)
      VALUES (${eventId}, ${tx.json(built.payload as never)}, ${built.contentHash}) RETURNING id`
    for (let i = 0; i < built.values.length; i += VALUE_CHUNK) {
      const rows = built.values.slice(i, i + VALUE_CHUNK).map((v) => ({ snapshot_id: snap!.id, path: v.path, value: v.value, salt: v.salt }))
      await tx`INSERT INTO handover_snapshot_value ${tx(rows, 'snapshot_id', 'path', 'value', 'salt')}`
    }
    await tx`UPDATE handover_event SET frozen_at = now(), updated_at = now() WHERE id = ${eventId}`
    return { snapshotId: snap!.id, contentHash: built.contentHash }
  })
}

/**
 * Records the audit anchor and sets SIGNED. Needs a frozen snapshot (409 `not_frozen`). The same ids again
 * change nothing (the stored `signed_at` stays); other ids are 409 `audit_mismatch`.
 */
export async function finalize(sql: Sql, eventId: string, anchor: { auditLogId: string; auditRowHash: string }): Promise<FrozenSnapshot & { eventId: string }> {
  if (!DIGITS_RE.test(anchor.auditLogId)) throw new HttpError(400, 'invalid_audit_log_id')
  if (anchor.auditRowHash.trim() === '') throw new HttpError(400, 'invalid_audit_row_hash')
  return sql.begin(async (tx) => {
    const row = await lockEvent(tx, eventId)
    const [snap] = await tx<{ id: string; content_hash: string }[]>`SELECT id, content_hash FROM handover_snapshot WHERE event_id = ${eventId}`
    if (!snap || row.frozenAt === null) throw new HttpError(409, 'not_frozen')
    if (row.state !== 'HANDOFF' && row.state !== 'SIGNED') throw new HttpError(409, 'wrong_state', { state: row.state })
    try {
      await tx`SELECT public.handover_finalize_snapshot(${snap.id}::uuid, ${anchor.auditLogId}::bigint, ${anchor.auditRowHash})`
    } catch (err) {
      if ((err as { message?: unknown } | null)?.message === 'audit_mismatch') throw new HttpError(409, 'audit_mismatch')
      throw err
    }
    await tx`UPDATE handover_event SET state = 'SIGNED', signed_at = COALESCE(signed_at, now()), updated_at = now() WHERE id = ${eventId}`
    return { eventId, snapshotId: snap.id, contentHash: snap.content_hash }
  })
}

export interface SnapshotView {
  id: string
  eventId: string
  contentHash: string
  auditLogId: string | null
  auditRowHash: string | null
  finalizedAt: string | null
  createdAt: string
  /** The sealed structure with every string leaf replaced by its value; a redacted leaf is null. */
  document: unknown
  redactions: { path: string; reason: string; actor: string; createdAt: string }[]
  verification: { ok: boolean; badPaths: string[] }
}

function escapeToken(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1')
}

function isLeaf(node: unknown): node is { h: string } {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return false
  const keys = Object.keys(node)
  return keys.length === 1 && keys[0] === 'h' && typeof (node as { h: unknown }).h === 'string'
}

/** The stored structure with the stored values put back at their paths. */
export function joinDocument(payload: SnapshotStructure, values: readonly StoredSnapshotValue[]): unknown {
  const byPath = new Map(values.map((v) => [v.path, v.value]))
  const walk = (node: unknown, path: string): unknown => {
    if (isLeaf(node)) return byPath.get(path) ?? null
    if (Array.isArray(node)) return node.map((child, i) => walk(child, `${path}/${i}`))
    if (node !== null && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, walk(child, `${path}/${escapeToken(key)}`)]))
    }
    return node
  }
  return walk(payload, '')
}

export async function getSnapshot(sql: Sql, snapshotId: string): Promise<SnapshotView> {
  return sql.begin('isolation level repeatable read read only', async (tx) => {
    const [snap] = await tx<
      { id: string; event_id: string; payload: SnapshotStructure; content_hash: string; audit_log_id: string | null; audit_row_hash: string | null; finalized_at: Date | null; created_at: Date }[]
    >`SELECT id, event_id, payload, content_hash, audit_log_id::text AS audit_log_id, audit_row_hash, finalized_at, created_at
        FROM handover_snapshot WHERE id = ${snapshotId}`
    if (!snap) throw new HttpError(404, 'snapshot_not_found')
    const values = await tx<StoredSnapshotValue[]>`SELECT path, value, salt FROM handover_snapshot_value WHERE snapshot_id = ${snapshotId} ORDER BY path`
    const redactions = await tx<{ path: string; reason: string; actor: string; created_at: Date }[]>`
      SELECT path, reason, actor, created_at FROM handover_snapshot_redaction WHERE snapshot_id = ${snapshotId} ORDER BY created_at, path`
    return {
      id: snap.id,
      eventId: snap.event_id,
      contentHash: snap.content_hash,
      auditLogId: snap.audit_log_id,
      auditRowHash: snap.audit_row_hash,
      finalizedAt: snap.finalized_at === null ? null : snap.finalized_at.toISOString(),
      createdAt: snap.created_at.toISOString(),
      document: joinDocument(snap.payload, values),
      redactions: redactions.map((r) => ({ path: r.path, reason: r.reason, actor: r.actor, createdAt: r.created_at.toISOString() })),
      verification: verifySnapshot(snap.payload, values, redactions.map((r) => r.path), snap.content_hash),
    }
  })
}

/** Redacts one field in a transaction that holds the event lock (the same order every state change uses). */
export async function redactIn(tx: Tx, snapshotId: string, path: string, reason: RedactionReason, actor: string): Promise<void> {
  try {
    await tx`SELECT public.handover_redact_value(${snapshotId}::uuid, ${path}, ${reason}, ${actor})`
  } catch (err) {
    const message = (err as { message?: unknown } | null)?.message
    if (message === 'snapshot_value_not_found') throw new HttpError(404, 'value_not_found')
    if (isPgError(err, '23503')) throw new HttpError(404, 'snapshot_not_found')
    throw err
  }
}

/** Erases one field of a sealed snapshot; the commitment and the content hash stay. Idempotent per path. */
export async function redactValue(sql: Sql, snapshotId: string, path: string, reason: string, actorId: string): Promise<{ path: string; redacted: true }> {
  const actor = checkActor(actorId)
  if (!(REDACTION_REASONS as readonly string[]).includes(reason)) throw new HttpError(422, 'invalid_reason', { allowed: [...REDACTION_REASONS] })
  if (!path.startsWith('/') || path.length > 2000) throw new HttpError(404, 'value_not_found')
  return sql.begin(async (tx) => {
    const [snap] = await tx<{ event_id: string }[]>`SELECT event_id FROM handover_snapshot WHERE id = ${snapshotId}`
    if (!snap) throw new HttpError(404, 'snapshot_not_found')
    await lockEvent(tx, snap.event_id)
    await redactIn(tx, snapshotId, path, reason as RedactionReason, actor)
    return { path, redacted: true as const }
  })
}
