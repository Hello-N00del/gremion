// Offices (user management, U17): a seat of a committee with its OWN bundle of rights. List, create, edit title, grace period and bundle.
//
// CREATING an office uses the very port function of the legacy route (kernel-port.ts portCreateRole, the one governance-db.createRole uses in kernel mode),
// so both routes make the same office: kind `office`, one holder, its own `ofc_` bundle role made by the kernel. The bundle of a new office is EMPTY, and so
// is the bundle of every backfilled office: an office confers nothing until its bundle is edited. The list answers that as a flag (`bundleEmpty`), not a text.
// A bundle given with the new office is a second step (the kernel's createSeat takes none); if that step fails the office stands, the answer is a success
// with a warning `bundle_not_set` naming the code, and the page edits the bundle again. Before the first step the fresh login is asked for when the bundle holds
// a privileged right, so a fresh login that is missing leaves nothing behind.
//
// Rights, as the kernel asks them: creating, renaming and the grace period are `idt.structure.manage`, a bundle `idt.role.manage` (authz/write-authorizer.ts).
// Retiring an office is not offered: the kernel has no route for it on the wire (a named residual); an office ends with its committee.
import { z } from 'zod'
import { RIGHT_KEY_PATTERN, rightDef } from '@gremion/rights'
import { LOA, evaluateStepUp } from '$lib/auth/step-up'
import { portCreateRole } from '$lib/server/roster/kernel-port'
import { rosterRead } from '$lib/server/roster/ids'
import { RosterPortError } from '$lib/server/roster/write-fence'
import { env } from '$env/dynamic/private'
import { failure, stepUpRequired, success, type Warning } from './errors'
import { commit, deny, refuse, type Entered } from './flow'
import { authoriseAll, authoriseAny, locateSeat, locateUnit, scopeIdOf } from './scope'

type Ev = Parameters<typeof authoriseAll>[0]

export interface OfficeOut {
  /** the id of the office as the roster port knows it (the legacy id where there is one) */
  id: string
  seatId: string
  unitId: string
  title: string
  graceDays: number
  state: string
  roleKey: string | null
  rights: string[]
  /** the office confers nothing yet (every backfilled and every new office starts so) */
  bundleEmpty: boolean
  holders: number
}

interface SeatSql {
  seat_id: string
  app_seat_id: string | null
  title: string
  state: string
  grace_days: number
  conferred_role_key: string | null
  capability_keys: string[] | null
  holders: number | string
  app_unit_id: string
}

export async function readOffices(o: { orgUnitId: string } | { seatId: string }): Promise<OfficeOut[]> {
  const orgUnitId = 'orgUnitId' in o ? o.orgUnitId : null
  const seatId = 'seatId' in o ? o.seatId : null
  const rows = await rosterRead({}, async (tx) =>
    (await tx`
      SELECT s.seat_id::text, s.app_seat_id::text, s.title, s.state, s.grace_days, s.conferred_role_key, r.capability_keys, coalesce(ou.app_unit_id, ou.org_unit_id)::text AS app_unit_id,
             (SELECT count(*) FROM idt.tenure t WHERE t.seat_id = s.seat_id AND idt.is_live(t.starts_on, t.ended_on, t.ended_at)) AS holders
        FROM idt.seat s JOIN idt.org_unit ou ON ou.org_unit_id = s.org_unit_id LEFT JOIN idt.role r ON r.role_key = s.conferred_role_key
       WHERE s.seat_kind = 'office' AND (${orgUnitId}::uuid IS NULL OR s.org_unit_id = ${orgUnitId}::uuid) AND (${seatId}::uuid IS NULL OR s.seat_id = ${seatId}::uuid)
       ORDER BY s.created_at, s.seat_id`) as unknown as SeatSql[],
  )
  return rows.map((r) => {
    const rights = [...(r.capability_keys ?? [])].sort()
    return { id: r.app_seat_id ?? r.seat_id, seatId: r.seat_id, unitId: r.app_unit_id, title: r.title, graceDays: Number(r.grace_days), state: r.state, roleKey: r.conferred_role_key, rights, bundleEmpty: rights.length === 0, holders: Number(r.holders) }
  })
}

/** GET offices?unitId= : the offices of a committee. Needs the right to edit them or to assign them (structure, role or membership management). */
export async function listOffices(site: string, e: Entered, event: Ev, unitId: string | null): Promise<Response> {
  const u = await locateUnit(unitId)
  const denied = await authoriseAny(event, e.user, ['idt.structure.manage', 'idt.role.manage', 'idt.membership.manage'], u.scope, site)
  if (denied !== null || u.row === null) return deny(denied ?? { code: 'forbidden' })
  return success(await readOffices({ orgUnitId: u.row.orgUnitId }))
}

const rights = z.array(z.string().regex(RIGHT_KEY_PATTERN)).max(200)
const createSchema = z
  .object({
    unitId: z.string().uuid(),
    name: z.string().trim().min(1).max(200),
    electionMethod: z.enum(['helios', 'poll', 'manual']).default('manual'),
    isElected: z.boolean().default(false),
    gracePeriodDays: z.number().int().min(0).max(90).default(14),
    capabilityKeys: rights.optional(),
  })
  .strict()
const updateSchema = z
  .object({ title: z.string().trim().min(1).max(200).optional(), graceDays: z.number().int().min(0).max(90).optional(), capabilityKeys: rights.optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0)

function stepUpFreshnessSeconds(): number {
  const n = Number(env.STEPUP_FRESHNESS_SECONDS ?? '300')
  return Number.isFinite(n) && n > 0 ? n : 300
}

/** A privileged right in a bundle asks for the fresh login: when it is plainly missing, say so before anything is created. The kernel stays the judge of the call itself. */
const bundleNeedsFreshLogin = (keys: readonly string[] | undefined, e: Entered): boolean =>
  (keys ?? []).some((k) => rightDef(k)?.privileged === true) && !evaluateStepUp({ loa: e.user.loa, authTime: e.user.authTime }, LOA.STEP_UP, { nowMs: Date.now(), freshnessSeconds: stepUpFreshnessSeconds() }).ok

export async function createOfficeFlow(site: string, e: Entered, event: Ev, raw: Record<string, unknown>): Promise<Response> {
  const u = await locateUnit(raw.unitId)
  const asked = Array.isArray(raw.capabilityKeys) && raw.capabilityKeys.length > 0
  const denied = await authoriseAll(event, e.user, asked ? ['idt.structure.manage', 'idt.role.manage'] : ['idt.structure.manage'], u.scope, site)
  const parsed = createSchema.safeParse(raw)
  if (denied !== null || u.row === null) return refuse(e, 'office.create', denied ?? { code: 'forbidden', scopeId: await scopeIdOf(null) }, [], parsed.success)
  if (!parsed.success) return failure('bad_request', 400)
  const i = parsed.data
  if (bundleNeedsFreshLogin(i.capabilityKeys, e)) return stepUpRequired()
  const unit = u.row

  const made = await commit<{ id: string }>({
    actor: e.actor,
    field: 'office.create',
    scopeId: unit.appUnitId,
    refusedParts: [],
    write: async () => {
      throw new RosterPortError('roster_not_cut_over')
    },
    via: async () => {
      const role = await portCreateRole(
        { orgUnitId: unit.appUnitId, name: i.name, electionMethod: i.electionMethod, isElected: i.isElected, gracePeriodDays: i.gracePeriodDays },
        async () => {
          throw new RosterPortError('roster_not_cut_over')
        },
      )
      return { id: role.id }
    },
    parts: (v) => [v.id],
  })
  if (!made.ok) return made.response
  const warnings: Warning[] = [...made.warnings]

  if (i.capabilityKeys && i.capabilityKeys.length > 0) {
    const seat = (await locateSeat(made.value.id)).row
    const keys = i.capabilityKeys
    const set = seat === null ? null : await commit({ actor: e.actor, field: 'office.update', scopeId: unit.appUnitId, refusedParts: [seat.seatId], write: (kw) => kw.updateSeat(seat.seatId, { capabilityKeys: keys }), parts: (w) => [w.id] })
    // the office stands; the page learns WHY its bundle is not set (a fresh login that went stale between the two steps reads STEP_UP_REQUIRED)
    if (set === null) warnings.push({ code: 'bundle_not_set', detail: 'office_unknown' })
    else if (!set.ok) warnings.push({ code: 'bundle_not_set', detail: set.code })
    else warnings.push(...set.warnings)
  }
  const out = (await readOffices({ seatId: (await locateSeat(made.value.id)).row?.seatId ?? made.value.id }))[0]
  return success(out ?? { id: made.value.id }, warnings, 201)
}

export async function updateOfficeFlow(site: string, e: Entered, event: Ev, officeId: string, raw: Record<string, unknown>): Promise<Response> {
  const located = await locateSeat(officeId)
  const needs = [
    ...(raw.title !== undefined || raw.graceDays !== undefined ? (['idt.structure.manage'] as const) : []),
    ...(raw.capabilityKeys !== undefined ? (['idt.role.manage'] as const) : []),
  ]
  const denied = await authoriseAll(event, e.user, needs.length > 0 ? needs : ['idt.structure.manage'], located.scope, site)
  const parsed = updateSchema.safeParse(raw)
  if (denied !== null) return refuse(e, 'office.update', denied, located.row ? [located.row.seatId] : [], parsed.success)
  if (!parsed.success) return failure('bad_request', 400)
  const seat = located.row!
  const u = parsed.data
  const out = await commit({
    actor: e.actor,
    field: 'office.update',
    scopeId: seat.appUnitId,
    refusedParts: [seat.seatId],
    write: (kw) => kw.updateSeat(seat.seatId, { ...(u.title !== undefined ? { title: u.title } : {}), ...(u.graceDays !== undefined ? { graceDays: u.graceDays } : {}), ...(u.capabilityKeys !== undefined ? { capabilityKeys: u.capabilityKeys } : {}) }),
    parts: (w) => [w.id],
  })
  if (!out.ok) return out.response
  return success((await readOffices({ seatId: seat.seatId }))[0] ?? null, out.warnings)
}
