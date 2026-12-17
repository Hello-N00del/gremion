// Ending offices in bulk (user management, U17; turnover: 13 to 25 departures in one session): POST tenures/end-bulk
// `{ tenureIds, now: true | endedOn, endReason?, basis? }`. Office tenures only: a role holder holds a grant, which is not ended here (a bulk end of role
// holders is not built, a named residual).
//
// ALL OR NOTHING. At most the kernel's own maximum of ids (200). Every id is resolved to its committee on the server and the right
// (`idt.membership.manage`) is asked for each distinct committee; ONE id that is unknown, malformed or belongs to a committee the caller may not manage
// refuses the WHOLE request and nothing ends: the caller cannot tell an unknown id from a foreign one. A person who ends their own office is allowed only as
// far as the kernel allows it (the app adds no rule of its own). A privileged office needs the fresh login (the kernel's 401, passed on as STEP_UP_REQUIRED).
import { z } from 'zod'
import { can } from '$lib/rights/can'
import { rosterRead } from '$lib/server/roster/ids'
import { failure, success } from './errors'
import { audit, customerScopeId } from './audit'
import { commit, type Entered } from './flow'
import { basisSchema } from './voting'
import { authorise, isUuid, type Denied } from './scope'

type Ev = Parameters<typeof authorise>[0]

/** The kernel's own maximum (EndTenuresBulkRequest.tenureIds.maxItems). */
export const MAX_BULK_IDS = 200

const schema = z
  .object({
    tenureIds: z.array(z.string().uuid()).min(1).max(MAX_BULK_IDS),
    now: z.literal(true).optional(),
    endedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    endReason: z.enum(['term_end', 'resigned', 'removed', 'succeeded', 'data_correction']).optional(),
    basis: basisSchema.optional(),
  })
  .strict()
  .refine((v) => (v.now === true) !== (v.endedOn !== undefined))

export async function endBulkFlow(site: string, e: Entered, event: Ev, raw: Record<string, unknown>): Promise<Response> {
  // the shape the lookup needs, before any lookup: a list of ids, within the kernel's maximum. A caller who may end offices nowhere learns nothing of that
  // shape (403, and no entry: the request was not well formed); the right proper is asked below, committee by committee
  const ids = raw.tenureIds
  const shapeOk = Array.isArray(ids) && ids.length > 0 && ids.every((x) => typeof x === 'string')
  if (!shapeOk || ids.length > MAX_BULK_IDS) {
    if (!(await can(e.user, 'idt.membership.manage', 'any-unit'))) return failure('forbidden', 403)
    return shapeOk ? failure('too_many_ids', 422) : failure('bad_request', 400)
  }
  const unique = [...new Set(ids)]
  const wellFormed = unique.filter(isUuid)

  const rows = wellFormed.length === 0 ? [] : await rosterRead({}, async (tx) =>
    (await tx`
      SELECT t.tenure_id::text AS tenure_id, coalesce(ou.app_unit_id, ou.org_unit_id)::text AS app_unit_id
        FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id JOIN idt.org_unit ou ON ou.org_unit_id = s.org_unit_id
       WHERE t.tenure_id = ANY(${wellFormed}::uuid[])`)) as unknown as { tenure_id: string; app_unit_id: string }[]
  const unitOf = new Map(rows.map((r) => [r.tenure_id, r.app_unit_id]))

  // the right is asked for every distinct committee; an id the lookup did not find (or that is not an id) is denied like a foreign one
  let denied: Denied | null = null
  if (unitOf.size !== unique.length) denied = await authorise(event, e.user, 'idt.membership.manage', null, site)
  for (const unit of new Set(unitOf.values())) {
    if (denied !== null) break
    denied = await authorise(event, e.user, 'idt.membership.manage', { unit }, site)
  }
  if (denied !== null) {
    await audit({ actor: e.actor, field: 'office.end.refused', scopeId: denied.scopeId, parts: [`n${unique.length}`], result: denied.code })
    return failure(denied.code, 403)
  }

  const parsed = schema.safeParse(raw)
  if (!parsed.success) return failure('bad_request', 400)
  const b = parsed.data
  const scopeId = await customerScopeId()

  const out = await commit<{ tenures: { tenureId: string; rowVersion: number; changeId: string }[] }>({
    actor: e.actor,
    field: 'office.end',
    scopeId,
    refusedParts: [`n${unique.length}`],
    write: (kw) => kw.endTenuresBulk({ tenureIds: unique, ...(b.now === true ? { now: true as const } : { endedOn: b.endedOn! }), ...(b.endReason ? { endReason: b.endReason } : {}), ...(b.basis ? { basis: b.basis } : {}) }),
    // one entry per tenure, in the scope of ITS committee
    parts: (v) => [`n${v.tenures.length}`],
    entries: (v) => v.tenures.map((t) => ({ scopeId: unitOf.get(t.tenureId) ?? scopeId, parts: [t.tenureId, t.changeId] })),
  })
  if (!out.ok) return out.response
  return success({ tenures: out.value.tenures }, out.warnings)
}
