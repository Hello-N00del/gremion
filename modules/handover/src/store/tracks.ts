// modules/handover/src/store/tracks.ts
//
// The store ops for tracks, bindings, the contribution selection and the playbook. Every op takes an explicit
// `sql` handle (one tenant's handover database) as its first argument and answers failures as TrackError(status,
// code, details), which the routes turn into the leaf's error envelope.
//
// Visibility (one rule, enforced here, in the query, not in the caller): a caller sees a track when they are an
// admin, or (the track is not archived and) one of their org units is a binding of it (a role binding counts by
// the unit it resolved to), or they are a designated signatory of any event of it, or the track has no binding
// and they created it. An op that is given a `scope` answers a track outside it exactly as one that does not
// exist (404 not_found), before it answers anything else about the track.
//
// Free text: every free-text write (track name and description, the title and body of every section type)
// passes a length cap FIRST (422 too_long), a check for characters the database refuses (NUL: 422 invalid_input)
// and the secret guard LAST (422 looks_like_secret with the reason). A section (and a track: name and description) is guarded once more as a whole,
// title and body together, because a label in the title with its value in the body is one secret.
// The cap comes first so that the guard never scans an unbounded text. The playbook records where something is
// kept and who holds it, never the secret itself; the guard is a guard, not a promise.
import { randomBytes } from 'node:crypto'
import { looksLikeSecret } from '../logic/secret-guard.js'
import { assertSectionShape, type SectionSourceKind } from '../logic/section-types.js'
import type { Sql } from './index.js'

/** Caps on every free-text field and every list a request can send. */
export const TRACK_LIMITS = {
  name: 120,
  description: 2000,
  title: 200,
  body: 20000,
  sectionsPerTrack: 30,
  bindings: 50,
  modules: 20,
  units: 200,
  /** The playbook order is a position, not a count: a small bound keeps `max + 1` far from the int4 end. */
  sortOrderMin: -1_000_000,
  sortOrderMax: 1_000_000,
} as const

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KEY = /^[a-z0-9][a-z0-9-]{0,62}$/
const MODULE_ID = /^[a-z][a-z0-9-]{0,39}$/
/** A module section's type is the id of what its provider answers (open_cards): an identifier, never prose. */
const SECTION_TYPE = /^[a-z][a-z0-9_]{0,39}$/

/** A refusal of a store op: the status the leaf answers, a stable code and extra fields of the body. */
export class TrackError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(code)
  }
}

const notFound = (): TrackError => new TrackError(404, 'not_found')
const invalid = (field: string, why?: string): TrackError => new TrackError(422, 'invalid_input', { field, ...(why ? { why } : {}) })

/** Who asks, as far as visibility is concerned. */
export interface TrackScope {
  /** The org units of the caller (uuids). Ignored for an admin. */
  unitIds: readonly string[]
  admin: boolean
  /** The caller's user id: signatory of an event, or creator of an unbound track. */
  actorId: string
}

export interface TrackBinding {
  id: string
  kind: 'role' | 'org_unit'
  roleId: string | null
  orgUnitId: string | null
  resolvedOrgUnitId: string | null
}

export interface TrackRow {
  id: string
  key: string
  name: string
  description: string | null
  countersignRequired: boolean
  proposalWindowDays: number
  createdBy: string | null
  createdAt: string
  archivedAt: string | null
}

export interface TrackView extends TrackRow {
  bindings: TrackBinding[]
  modules: string[]
}

export interface SectionRow {
  id: string
  trackId: string
  sectionType: string
  sourceKind: SectionSourceKind
  moduleId: string | null
  title: string
  body: string | null
  required: boolean
  sortOrder: number
  updatedBy: string | null
  createdAt: string
  updatedAt: string
}

export type BindingInput = { kind: 'role'; roleId: string; resolvedOrgUnitId: string } | { kind: 'org_unit'; orgUnitId: string }

interface DbTrack {
  id: string
  key: string
  name: string
  description: string | null
  countersign_required: boolean
  proposal_window_days: number
  created_by: string | null
  created_at: Date
  archived_at: Date | null
}

interface DbSection {
  id: string
  track_id: string
  section_type: string
  source_kind: SectionSourceKind
  module_id: string | null
  title: string
  body: string | null
  required: boolean
  sort_order: number
  updated_by: string | null
  created_at: Date
  updated_at: Date
}

const iso = (d: Date): string => d.toISOString()

function toTrackRow(r: DbTrack): TrackRow {
  return {
    id: r.id,
    key: r.key,
    name: r.name,
    description: r.description,
    countersignRequired: r.countersign_required,
    proposalWindowDays: r.proposal_window_days,
    createdBy: r.created_by,
    createdAt: iso(r.created_at),
    archivedAt: r.archived_at ? iso(r.archived_at) : null,
  }
}

function toSectionRow(r: DbSection): SectionRow {
  return {
    id: r.id,
    trackId: r.track_id,
    sectionType: r.section_type,
    sourceKind: r.source_kind,
    moduleId: r.module_id,
    title: r.title,
    body: r.body,
    required: r.required,
    sortOrder: r.sort_order,
    updatedBy: r.updated_by,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  }
}

/** Runs `fn` in one transaction (rolled back when it throws). */
async function inTx<T>(sql: Sql, fn: (tx: Sql) => Promise<T>): Promise<T> {
  return (await sql.begin((tx) => fn(tx as unknown as Sql) as never)) as T
}

function constraintOf(err: unknown): string | undefined {
  const c = (err as { constraint_name?: unknown } | null)?.constraint_name
  return typeof c === 'string' ? c : undefined
}

function isUniqueViolation(err: unknown, constraint?: string): boolean {
  return (err as { code?: unknown } | null)?.code === '23505' && (constraint === undefined || constraintOf(err) === constraint)
}

// ---------------------------------------------------------------- text rules

/** Length cap first, then the characters the database refuses, then the secret guard. Returns the text unchanged. */
function checkText(field: string, text: string, max: number): string {
  if (text.length > max) throw new TrackError(422, 'too_long', { field, max })
  if (text.includes('\u0000')) throw invalid(field, 'nul')
  const verdict = looksLikeSecret(text)
  if (verdict.hit) throw new TrackError(422, 'looks_like_secret', { field, reason: verdict.reason })
  return text
}

/** The playbook position: an integer inside the bound (undefined is no position). */
function checkSortOrder(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < TRACK_LIMITS.sortOrderMin || value > TRACK_LIMITS.sortOrderMax) throw invalid('sortOrder')
  return value
}

/**
 * A text and the text beside it (a section's title and body, a track's name and description) are read as one:
 * 'Passwort:' in the title with its value in the body is one secret. When the label stands at the end of the first
 * text and the second reads as a place ('Tresor im Keller': at least two plain words or small numbers, as a
 * location is written), it is not refused. A single word or a mixed token after the label stays refused, and so
 * does everything else the guard knows. A passphrase of plain words set after a label passes this way; the guard
 * is a guard, not a promise.
 */
function checkAsWhole(head: string, tail: string | null, field: string): void {
  if (tail === null) return
  const verdict = looksLikeSecret(`${head}
${tail}`)
  if (!verdict.hit) return
  if (verdict.reason === 'password_label' && readsAsLocation(tail)) return
  throw new TrackError(422, 'looks_like_secret', { field, reason: verdict.reason })
}

const LOCATION_WORD_RE = /^(?:\p{L}[\p{L}'-]*|\d{1,3})$/u
// The lookbehind starts a match only at the beginning of a punctuation run, so the cost stays linear.
const WRAPPING_PUNCTUATION_RE = /^\(+|(?<![.,;:!?)])[.,;:!?)]+$/g

function readsAsLocation(text: string): boolean {
  const words = text.trim().split(/\s+/)
  return words.length >= 2 && words.every((w) => LOCATION_WORD_RE.test(w.replace(WRAPPING_PUNCTUATION_RE, '')))
}

/** Characters that take no room: a text of only these says nothing. */
const INVISIBLE_RE = /[\u200b-\u200d\u2060\ufeff]/g
const isBlank = (value: string): boolean => value.replace(INVISIBLE_RE, '').trim() === ''

/** A required single-line-ish text: trimmed, not blank, capped, guarded. */
function requiredText(field: string, value: unknown, max: number): string {
  if (typeof value !== 'string') throw invalid(field)
  if (isBlank(value)) throw invalid(field, 'blank')
  return checkText(field, value.trim(), max)
}

/** An optional text: null (or blank) is no text. */
function optionalText(field: string, value: unknown, max: number): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw invalid(field)
  if (isBlank(value)) return null
  return checkText(field, value.trim(), max)
}

// ---------------------------------------------------------------- visibility

function assertUnitIds(unitIds: readonly string[]): void {
  if (unitIds.length > TRACK_LIMITS.units || unitIds.some((u) => !UUID.test(u))) throw new TrackError(400, 'invalid_units')
}

/** The visibility predicate over the alias `t` (handover_track). */
function visible(sql: Sql, scope: TrackScope | undefined) {
  if (!scope || scope.admin) return sql`TRUE`
  assertUnitIds(scope.unitIds)
  const units = scope.unitIds.join(',')
  return sql`(
    t.archived_at IS NULL AND (
      EXISTS (
        SELECT 1 FROM handover_track_binding b
         WHERE b.track_id = t.id
           AND (b.resolved_org_unit_id = ANY(string_to_array(${units}, ',')::uuid[])
             OR b.org_unit_id = ANY(string_to_array(${units}, ',')::uuid[]))
      )
      OR EXISTS (
        SELECT 1 FROM handover_event e JOIN handover_event_signatory s ON s.event_id = e.id
         WHERE e.track_id = t.id AND s.user_id = ${scope.actorId}
      )
      OR (t.created_by = ${scope.actorId} AND NOT EXISTS (SELECT 1 FROM handover_track_binding b2 WHERE b2.track_id = t.id))
    )
  )`
}

async function attach(sql: Sql, rows: DbTrack[]): Promise<TrackView[]> {
  if (rows.length === 0) return []
  const ids = rows.map((r) => r.id)
  const bindings = await sql<{ id: string; track_id: string; bind_kind: 'role' | 'org_unit'; role_id: string | null; org_unit_id: string | null; resolved_org_unit_id: string | null }[]>`
    SELECT id, track_id, bind_kind, role_id, org_unit_id, resolved_org_unit_id
      FROM handover_track_binding WHERE track_id IN ${sql(ids)} ORDER BY created_at, id`
  const modules = await sql<{ track_id: string; module_id: string }[]>`
    SELECT track_id, module_id FROM handover_track_module WHERE track_id IN ${sql(ids)} ORDER BY module_id`
  return rows.map((r) => ({
    ...toTrackRow(r),
    bindings: bindings
      .filter((b) => b.track_id === r.id)
      .map((b) => ({ id: b.id, kind: b.bind_kind, roleId: b.role_id, orgUnitId: b.org_unit_id, resolvedOrgUnitId: b.resolved_org_unit_id })),
    modules: modules.filter((m) => m.track_id === r.id).map((m) => m.module_id),
  }))
}

/** The tracks `q` may see: every one for an admin (archived last), else the visible, unarchived ones. */
export async function listTracks(sql: Sql, q: { unitIds: string[]; admin: boolean; actorId: string }): Promise<TrackView[]> {
  const rows = await sql<DbTrack[]>`
    SELECT t.* FROM handover_track t
     WHERE ${visible(sql, q)}
     ORDER BY (t.archived_at IS NOT NULL), t.name, t.created_at, t.id`
  return attach(sql, rows)
}

/** One track as the caller may see it, or null (not there and not visible look the same). */
export async function getTrack(sql: Sql, id: string, scope: TrackScope): Promise<TrackView | null> {
  if (!UUID.test(id)) return null
  const rows = await sql<DbTrack[]>`SELECT t.* FROM handover_track t WHERE t.id = ${id} AND ${visible(sql, scope)}`
  return (await attach(sql, rows))[0] ?? null
}

/**
 * Locks the track row for the rest of the transaction and answers it, 404 when the caller (when a scope is
 * given) cannot see it, 409 track_archived when it is archived and the op is a write on it.
 */
async function lockTrack(tx: Sql, id: string, scope: TrackScope | undefined, opts: { allowArchived?: boolean } = {}): Promise<DbTrack> {
  if (!UUID.test(id)) throw notFound()
  const rows = await tx<DbTrack[]>`SELECT t.* FROM handover_track t WHERE t.id = ${id} AND ${visible(tx, scope)} FOR UPDATE OF t`
  const row = rows[0]
  if (!row) throw notFound()
  if (row.archived_at && !opts.allowArchived) throw new TrackError(409, 'track_archived')
  return row
}

async function viewOf(sql: Sql, id: string): Promise<TrackView> {
  const rows = await sql<DbTrack[]>`SELECT t.* FROM handover_track t WHERE t.id = ${id}`
  return (await attach(sql, rows))[0]!
}

// ---------------------------------------------------------------- create

/** A readable key from a name: umlauts spelled out, ascii, hyphens. */
export function deriveTrackKey(name: string): string {
  const spelled = name
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/Ä/g, 'Ae')
    .replace(/Ö/g, 'Oe')
    .replace(/Ü/g, 'Ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
  const slug = spelled
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '')
  return slug || 'track'
}

export interface CreateTrackInput {
  /** An explicit key, or null/undefined to derive one from the name (made unique when taken). */
  key?: string | null
  name: string
  description?: string | null
  countersignRequired?: boolean
  proposalWindowDays?: number
  createdBy: string
  bindings?: BindingInput[]
  modules?: string[]
}

export async function createTrack(sql: Sql, input: CreateTrackInput): Promise<TrackView> {
  const name = requiredText('name', input.name, TRACK_LIMITS.name)
  const description = optionalText('description', input.description, TRACK_LIMITS.description)
  checkAsWhole(name, description, 'description')
  const explicitKey = input.key ?? null
  if (explicitKey !== null && !KEY.test(explicitKey)) throw invalid('key')
  const days = input.proposalWindowDays ?? 60
  if (!Number.isInteger(days) || days < 1 || days > 365) throw invalid('proposalWindowDays')
  const bindings = normaliseBindings(input.bindings ?? [])
  const modules = normaliseModules(input.modules ?? [])

  return inTx(sql, async (tx) => {
    let created: DbTrack | undefined
    const base = explicitKey ?? deriveTrackKey(name)
    for (let attempt = 0; attempt < 8 && !created; attempt++) {
      const key = attempt === 0 ? base : `${base.slice(0, 57)}-${randomBytes(2).toString('hex')}`
      const rows = await tx<DbTrack[]>`
        INSERT INTO handover_track (key, name, description, countersign_required, proposal_window_days, created_by)
        VALUES (${key}, ${name}, ${description}, ${input.countersignRequired ?? false}, ${days}, ${input.createdBy})
        ON CONFLICT (key) DO NOTHING
        RETURNING *`
      created = rows[0]
      if (!created && explicitKey !== null) throw new TrackError(409, 'key_exists')
    }
    if (!created) throw new TrackError(409, 'key_exists')
    await insertBindings(tx, created.id, bindings)
    await insertModules(tx, created.id, modules)
    return viewOf(tx, created.id)
  })
}

// ---------------------------------------------------------------- edit, archive

export interface TrackPatch {
  name?: string
  description?: string | null
  countersignRequired?: boolean
  proposalWindowDays?: number
}

export async function updateTrack(sql: Sql, id: string, patch: TrackPatch, scope?: TrackScope): Promise<TrackView> {
  return inTx(sql, async (tx) => {
    const cur = await lockTrack(tx, id, scope)
    const name = patch.name === undefined ? cur.name : requiredText('name', patch.name, TRACK_LIMITS.name)
    const description = patch.description === undefined ? cur.description : optionalText('description', patch.description, TRACK_LIMITS.description)
    if (patch.name !== undefined || patch.description !== undefined) checkAsWhole(name, description, 'description')
    const countersign = patch.countersignRequired ?? cur.countersign_required
    const days = patch.proposalWindowDays ?? cur.proposal_window_days
    if (typeof countersign !== 'boolean') throw invalid('countersignRequired')
    if (!Number.isInteger(days) || days < 1 || days > 365) throw invalid('proposalWindowDays')
    await tx`UPDATE handover_track SET name = ${name}, description = ${description}, countersign_required = ${countersign}, proposal_window_days = ${days} WHERE id = ${id}`
    return viewOf(tx, id)
  })
}

/** Archives a track (idempotent: the first archive time stays). */
export async function archiveTrack(sql: Sql, id: string, scope?: TrackScope): Promise<TrackView> {
  return inTx(sql, async (tx) => {
    await lockTrack(tx, id, scope, { allowArchived: true })
    await tx`UPDATE handover_track SET archived_at = COALESCE(archived_at, now()) WHERE id = ${id}`
    return viewOf(tx, id)
  })
}

// ---------------------------------------------------------------- bindings and modules

function normaliseBindings(bindings: readonly BindingInput[]): BindingInput[] {
  if (!Array.isArray(bindings) || bindings.length > TRACK_LIMITS.bindings) throw invalid('bindings')
  for (const b of bindings) {
    if (b.kind === 'role') {
      if (!UUID.test(b.roleId) || !UUID.test(b.resolvedOrgUnitId)) throw invalid('bindings')
    } else if (b.kind === 'org_unit') {
      if (!UUID.test(b.orgUnitId)) throw invalid('bindings')
    } else {
      throw invalid('bindings')
    }
  }
  return [...bindings]
}

async function insertBindings(tx: Sql, trackId: string, bindings: readonly BindingInput[]): Promise<void> {
  for (const b of bindings) {
    try {
      if (b.kind === 'role') {
        await tx`INSERT INTO handover_track_binding (track_id, bind_kind, role_id, resolved_org_unit_id) VALUES (${trackId}, 'role', ${b.roleId}, ${b.resolvedOrgUnitId})`
      } else {
        await tx`INSERT INTO handover_track_binding (track_id, bind_kind, org_unit_id, resolved_org_unit_id) VALUES (${trackId}, 'org_unit', ${b.orgUnitId}, ${b.orgUnitId})`
      }
    } catch (err) {
      if (isUniqueViolation(err, 'uq_handover_track_binding')) throw new TrackError(409, 'binding_exists')
      throw err
    }
  }
}

/** Replaces the bindings of a track by `bindings` in one step: a refused set leaves the old one. */
export async function setBindings(sql: Sql, trackId: string, bindings: BindingInput[], scope?: TrackScope): Promise<TrackView> {
  const wanted = normaliseBindings(bindings)
  return inTx(sql, async (tx) => {
    await lockTrack(tx, trackId, scope)
    await tx`DELETE FROM handover_track_binding WHERE track_id = ${trackId}`
    await insertBindings(tx, trackId, wanted)
    return viewOf(tx, trackId)
  })
}

function normaliseModules(moduleIds: readonly string[]): string[] {
  if (!Array.isArray(moduleIds) || moduleIds.length > TRACK_LIMITS.modules) throw invalid('modules')
  for (const m of moduleIds) if (typeof m !== 'string' || !MODULE_ID.test(m)) throw invalid('modules')
  return [...new Set(moduleIds)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

async function insertModules(tx: Sql, trackId: string, moduleIds: readonly string[]): Promise<void> {
  for (const moduleId of moduleIds) await tx`INSERT INTO handover_track_module (track_id, module_id) VALUES (${trackId}, ${moduleId})`
}

/** Replaces the contribution selection of a track (module ids, duplicates dropped). */
export async function setModules(sql: Sql, trackId: string, moduleIds: string[], scope?: TrackScope): Promise<TrackView> {
  const wanted = normaliseModules(moduleIds)
  return inTx(sql, async (tx) => {
    await lockTrack(tx, trackId, scope)
    await tx`DELETE FROM handover_track_module WHERE track_id = ${trackId}`
    await insertModules(tx, trackId, wanted)
    return viewOf(tx, trackId)
  })
}

// ---------------------------------------------------------------- playbook

/** The sections of a track in playbook order, or null when the caller cannot see the track. */
export async function listSections(sql: Sql, trackId: string, scope: TrackScope): Promise<SectionRow[] | null> {
  if (!UUID.test(trackId)) return null
  const rows = await sql<DbSection[]>`
    SELECT s.* FROM handover_section s JOIN handover_track t ON t.id = s.track_id
     WHERE s.track_id = ${trackId} AND ${visible(sql, scope)}
     ORDER BY s.sort_order, s.created_at, s.id`
  if (rows.length > 0) return rows.map(toSectionRow)
  // an empty list: a track the caller sees with no sections, or no such track for them
  return (await getTrack(sql, trackId, scope)) ? [] : null
}

export interface UpsertSectionInput {
  trackId: string
  /** Absent: a new section. Present: the section of that id of this track. */
  sectionId?: string | null
  /** Creation only (fixed afterwards). */
  sourceKind?: SectionSourceKind
  sectionType?: string
  moduleId?: string | null
  title?: string
  body?: string | null
  required?: boolean
  sortOrder?: number
  actorId: string
}

export async function upsertSection(sql: Sql, input: UpsertSectionInput, scope?: TrackScope): Promise<SectionRow> {
  return inTx(sql, async (tx) => {
    await lockTrack(tx, input.trackId, scope)
    if (input.sectionId === undefined || input.sectionId === null) return createSection(tx, input)
    if (!UUID.test(input.sectionId)) throw notFound()
    const rows = await tx<DbSection[]>`SELECT * FROM handover_section WHERE id = ${input.sectionId} AND track_id = ${input.trackId} FOR UPDATE`
    const cur = rows[0]
    if (!cur) throw notFound()
    const title = input.title === undefined ? cur.title : requiredText('title', input.title, TRACK_LIMITS.title)
    const body = input.body === undefined ? cur.body : optionalText('body', input.body, TRACK_LIMITS.body)
    const required = input.required ?? cur.required
    const sortOrder = checkSortOrder(input.sortOrder) ?? cur.sort_order
    if (typeof required !== 'boolean') throw invalid('required')
    // only what this edit changes is read as a whole: a stored section that predates the rule stays editable
    if (input.title !== undefined || input.body !== undefined) checkAsWhole(title, body, 'body')
    const updated = await tx<DbSection[]>`
      UPDATE handover_section
         SET title = ${title}, body = ${body}, required = ${required}, sort_order = ${sortOrder}, updated_by = ${input.actorId}, updated_at = now()
       WHERE id = ${cur.id}
      RETURNING *`
    return toSectionRow(updated[0]!)
  })
}

async function createSection(tx: Sql, input: UpsertSectionInput): Promise<SectionRow> {
  const { sourceKind, sectionType } = input
  if (sourceKind !== 'module' && sourceKind !== 'guided' && sourceKind !== 'free') throw invalid('sourceKind')
  if (typeof sectionType !== 'string' || sectionType === '') throw invalid('sectionType')
  if (!SECTION_TYPE.test(sectionType)) throw new TrackError(422, 'invalid_section', { why: 'section type is not an identifier' })
  const moduleId = input.moduleId ?? null
  try {
    assertSectionShape({ sourceKind, sectionType, moduleId })
  } catch (err) {
    throw new TrackError(422, 'invalid_section', { why: (err as Error).message })
  }
  if (moduleId !== null && !MODULE_ID.test(moduleId)) throw new TrackError(422, 'invalid_section', { why: 'bad module id' })
  const title = requiredText('title', input.title, TRACK_LIMITS.title)
  const body = optionalText('body', input.body, TRACK_LIMITS.body)
  const required = input.required ?? false
  if (typeof required !== 'boolean') throw invalid('required')
  const wantedOrder = checkSortOrder(input.sortOrder)
  checkAsWhole(title, body, 'body')

  // the track row is locked by the caller, so the count cannot move under two concurrent posts
  const counts = await tx<{ n: number; top: number }[]>`
    SELECT count(*)::int AS n, COALESCE(max(sort_order), 0)::int AS top FROM handover_section WHERE track_id = ${input.trackId}`
  const { n, top } = counts[0]!
  if (n >= TRACK_LIMITS.sectionsPerTrack) throw new TrackError(422, 'section_limit', { max: TRACK_LIMITS.sectionsPerTrack })
  const rows = await tx<DbSection[]>`
    INSERT INTO handover_section (track_id, section_type, source_kind, module_id, title, body, required, sort_order, updated_by)
    VALUES (${input.trackId}, ${sectionType}, ${sourceKind}, ${moduleId}, ${title}, ${body}, ${required}, ${wantedOrder ?? top + 1}, ${input.actorId})
    RETURNING *`
  return toSectionRow(rows[0]!)
}
