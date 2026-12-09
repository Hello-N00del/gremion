// modules/handover/src/store/contributions.ts
//
// The store op for what a module's provider answered for an event: one row per (event, module, section type),
// replaced by every refresh. The app half asks the provider (it owns the 5 s limit, the actor's rights and the
// cap of 200 items); this file keeps the shape, the lock and the freeze.
//
// It runs in ONE transaction under the event row lock, like every other change of an event (./events.ts): a
// refresh that is accepted is in the snapshot, one that comes after the freeze is refused with 409 `frozen`.
//   ok           the provider answered: `payload` is its answer (an object).
//   inactive     the module is off for this customer (no provider): no payload.
//   unavailable  the provider failed or was too slow: no payload. The completeness gate keeps a required
//                module section open until a gap is documented, so an outage is never read as "nothing to hand over".
// An answer replaces the earlier one of the same section type, whatever its status was; a section type this
// call does not name is left alone.
import { HttpError } from '../http/routes/support.js'
import { assertOpenForChange, checkActor, lockEvent, type Contribution, type Tx } from './events.js'
import type { Sql } from './index.js'

export const CONTRIBUTION_STATUSES = ['ok', 'inactive', 'unavailable'] as const
export type ContributionStatus = (typeof CONTRIBUTION_STATUSES)[number]

/** The most section types one call stores (a module answers with a handful). */
export const MAX_SECTIONS = 20
/** The most characters of one stored payload, as JSON: an answer of 200 items is far below it. */
export const MAX_PAYLOAD_CHARS = 400_000

const MODULE_RE = /^[a-z][a-z0-9_-]{0,63}$/
const SECTION_RE = /^[a-z][a-z0-9_]{0,63}$/

export interface ContributionSectionInput {
  sectionType: string
  payload?: unknown
}

export interface ContributionInput {
  status: ContributionStatus
  sections: ContributionSectionInput[]
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

function validate(moduleId: string, input: ContributionInput): void {
  if (!MODULE_RE.test(moduleId)) throw new HttpError(422, 'invalid_module')
  if (input.sections.length === 0) throw new HttpError(422, 'sections_required')
  if (input.sections.length > MAX_SECTIONS) throw new HttpError(422, 'too_many_sections', { max: MAX_SECTIONS })
  const seen = new Set<string>()
  for (const s of input.sections) {
    if (!SECTION_RE.test(s.sectionType)) throw new HttpError(422, 'invalid_section_type')
    if (seen.has(s.sectionType)) throw new HttpError(422, 'duplicate_section_type')
    seen.add(s.sectionType)
    if (input.status === 'ok') {
      if (s.payload === undefined || s.payload === null) throw new HttpError(422, 'payload_required')
      if (!isObject(s.payload)) throw new HttpError(422, 'invalid_payload')
      if (JSON.stringify(s.payload).length > MAX_PAYLOAD_CHARS) throw new HttpError(422, 'payload_too_large', { max: MAX_PAYLOAD_CHARS })
    } else if (s.payload !== undefined && s.payload !== null) {
      throw new HttpError(422, 'payload_not_allowed')
    }
  }
}

interface ContributionDbRow {
  module_id: string
  section_type: string
  status: ContributionStatus
  payload: unknown
  fetched_at: Date
}

const toContribution = (r: ContributionDbRow): Contribution => ({
  moduleId: r.module_id,
  sectionType: r.section_type,
  status: r.status,
  payload: r.payload,
  fetchedAt: r.fetched_at.toISOString(),
})

/**
 * Stores the answer of one module for an event (see the file header). Returns the stored rows of that module
 * for this call's section types, ordered by section type. 404 `event_not_found`, 409 `frozen`, 422 with a code
 * for a malformed answer.
 */
export async function putContributions(sql: Sql, eventId: string, moduleId: string, input: ContributionInput, actorId: string): Promise<Contribution[]> {
  checkActor(actorId)
  validate(moduleId, input)
  return sql.begin(async (tx: Tx) => {
    const row = await lockEvent(tx, eventId)
    assertOpenForChange(row)
    const stored: ContributionDbRow[] = []
    for (const s of [...input.sections].sort((a, b) => (a.sectionType < b.sectionType ? -1 : 1))) {
      const payload = input.status === 'ok' ? tx.json(s.payload as never) : null
      const [r] = await tx<ContributionDbRow[]>`
        INSERT INTO handover_event_contribution (event_id, module_id, section_type, status, payload, fetched_at)
        VALUES (${eventId}, ${moduleId}, ${s.sectionType}, ${input.status}, ${payload}, now())
        ON CONFLICT (event_id, module_id, section_type)
        DO UPDATE SET status = EXCLUDED.status, payload = EXCLUDED.payload, fetched_at = EXCLUDED.fetched_at
        RETURNING module_id, section_type, status, payload, fetched_at`
      stored.push(r!)
    }
    await tx`UPDATE handover_event SET updated_at = now() WHERE id = ${eventId}`
    return stored.map(toContribution)
  })
}
