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
import { json } from '@sveltejs/kit'
import { z } from 'zod'
import { RIGHT_KEY_PATTERN, rightDef } from '@gremion/rights'
import { LOA, evaluateStepUp } from '$lib/auth/step-up'
import { getKeycloakAdminClientForCurrentTenant } from '$lib/server/keycloak-admin'
import { portCreateRole } from '$lib/server/roster/kernel-port'
import { rosterRead } from '$lib/server/roster/ids'
import { RosterPortError } from '$lib/server/roster/write-fence'
import { env } from '$env/dynamic/private'
import { can } from '$lib/rights/can'
import { listActiveRoleNamesForUser } from '$lib/server/governance/governance-db'
import { assertOfficeTitleAllowed } from '$lib/server/governance/office-title'
import { reconcileUserRoleGroups, unionRoleGroupGrants } from '$lib/server/governance/role-group-reconcile'
import { failure, stepUpRequired, success, textOf, type Warning } from './errors'
import { appRefusal, commit, deny, refuse, type Entered } from './flow'
import { ACT_RIGHTS } from './act-rights'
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

async function readOffices(o: { orgUnitId: string } | { seatId: string }): Promise<OfficeOut[]> {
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

/** The directory a rename brings in line (overridable in tests). */
export const officeGroups = { kc: () => getKeycloakAdminClientForCurrentTenant() }

/** The flat groups a module maps a title to; a title is stored trimmed and cut to 200 characters, so it is asked for as given and as stored. */
const groupsOfTitle = (title: string): string[] => unionRoleGroupGrants([title, title.trim().slice(0, 200)])

/**
 * The one rule for a title that carries module groups (governance/office-title.ts): null when this caller may write it, else the answer, audited as
 * the refusal of the act.
 */
async function titleRefusal(e: Entered, field: string, title: string, scopeId: string, parts: readonly string[]): Promise<Response | null> {
  const customerWide = await can(e.user, 'idt.role.manage', 'customer')
  try {
    await assertOfficeTitleAllowed(title, customerWide)
    return null
  } catch (err) {
    if (err instanceof RosterPortError) return appRefusal(e, field, err.code, err.status, scopeId, parts)
    console.error('[members-admin] roster.source could not be read (code roster_unreadable)')
    return failure('roster_unreadable', 503, { retryable: true })
  }
}

/**
 * After a rename: the flat groups of the people who hold the office follow the titles. The groups of the OLD title that nothing else gives a person
 * are taken back first, on their own: a group of the new title that cannot be added does not keep them. The reconcile then works over the titles that
 * exist now. It reads the titles as they are stored, so it is safe to run when it is not known whether the rename was written. Returns false when
 * this could not be done for everybody.
 */
async function reconcileRenamed(seatId: string, oldTitle: string): Promise<boolean> {
  let complete = true
  const attempt = async (step: () => Promise<void>) => {
    try {
      await step()
    } catch {
      complete = false
    }
  }
  await attempt(async () => {
    const holders = await rosterRead({}, async (tx) =>
      (await tx`
        SELECT DISTINCT p.idp_subject FROM idt.tenure t JOIN idt.person p ON p.person_id = t.person_id
         WHERE t.seat_id = ${seatId}::uuid AND p.idp_subject IS NOT NULL AND idt.is_live(t.starts_on, t.ended_on, t.ended_at)`) as unknown as { idp_subject: string }[],
    )
    const kc = officeGroups.kc()
    for (const { idp_subject: subject } of holders) {
      await attempt(async () => {
        const kept = new Set(unionRoleGroupGrants(await listActiveRoleNamesForUser(subject)))
        const stale = new Set(groupsOfTitle(oldTitle).filter((g) => !kept.has(g)))
        if (stale.size === 0) return
        for (const g of await kc.listUserGroups(subject)) if (stale.has(g.name)) await kc.removeUserFromGroup(subject, g.id)
      })
      await attempt(() => reconcileUserRoleGroups(subject, kc))
    }
  })
  if (!complete) console.error('[members-admin] the groups of the holders of a renamed office could not all be brought in line (code groups_not_reconciled)')
  return complete
}

/** A failure answer with a warning beside it. */
async function withWarning(response: Response, code: Warning['code']): Promise<Response> {
  const body = (await response.json()) as Record<string, unknown>
  return json({ ...body, warnings: [{ code, error: textOf(code) }] }, { status: response.status })
}

/** The reads that follow a write (overridable in tests). */
export const officeReads = { offices: readOffices, seat: locateSeat }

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
  const denied = await authoriseAll(event, e.user, asked ? [ACT_RIGHTS.officeCreate, ACT_RIGHTS.officeBundle] : [ACT_RIGHTS.officeCreate], u.scope, site)
  const parsed = createSchema.safeParse(raw)
  if (denied !== null || u.row === null) return refuse(e, 'office.create', denied ?? { code: 'forbidden', scopeId: await scopeIdOf(null) }, [], parsed.success)
  if (!parsed.success) return failure('bad_request', 400)
  const i = parsed.data
  const unit = u.row
  const reserved = await titleRefusal(e, 'office.create', i.name, unit.appUnitId, [])
  if (reserved !== null) return reserved
  if (bundleNeedsFreshLogin(i.capabilityKeys, e)) return stepUpRequired()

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
  // The office stands from here on: nothing below turns the answer into a failure.
  if (i.capabilityKeys && i.capabilityKeys.length > 0) warnings.push(...(await setFirstBundle(e, unit.appUnitId, made.value.id, i.capabilityKeys)))
  const out = await readBack(async () => (await officeReads.offices({ seatId: (await officeReads.seat(made.value.id)).row?.seatId ?? made.value.id }))[0])
  if (out === undefined) warnings.push({ code: 'answer_incomplete' })
  return success(out ?? { id: made.value.id, unitId: unit.appUnitId, title: i.name }, warnings, 201)
}

/** A read after a write that was done: undefined (and a line in the log) when it cannot be made. */
async function readBack<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read()
  } catch {
    console.error('[members-admin] a written office could not be read back (code answer_incomplete)')
    return undefined
  }
}

/** The bundle of a new office, the second step of its creation. The page learns WHY it is not set (a fresh login that went stale between the two steps reads STEP_UP_REQUIRED). */
async function setFirstBundle(e: Entered, unitId: string, officeId: string, keys: string[]): Promise<Warning[]> {
  const notSet = (detail: string): Warning[] => [{ code: 'bundle_not_set', detail }]
  const located = await readBack(() => officeReads.seat(officeId))
  if (located === undefined) return notSet('office_unreadable')
  const seat = located.row
  if (seat === null) return notSet('office_unknown')
  try {
    const set = await commit({ actor: e.actor, field: 'office.update', scopeId: unitId, refusedParts: [seat.seatId], write: (kw) => kw.updateSeat(seat.seatId, { capabilityKeys: keys }), parts: (w) => [w.id] })
    return set.ok ? set.warnings : notSet(set.code)
  } catch {
    console.error('[members-admin] the bundle of a new office could not be set (code bundle_not_set)')
    return notSet('failed')
  }
}

export async function updateOfficeFlow(site: string, e: Entered, event: Ev, officeId: string, raw: Record<string, unknown>): Promise<Response> {
  const located = await locateSeat(officeId)
  const needs = [
    ...(raw.title !== undefined || raw.graceDays !== undefined ? [ACT_RIGHTS.officeEdit] : []),
    ...(raw.capabilityKeys !== undefined ? [ACT_RIGHTS.officeBundle] : []),
  ]
  const denied = await authoriseAll(event, e.user, needs.length > 0 ? needs : [ACT_RIGHTS.officeEdit], located.scope, site)
  const parsed = updateSchema.safeParse(raw)
  if (denied !== null) return refuse(e, 'office.update', denied, located.row ? [located.row.seatId] : [], parsed.success)
  if (!parsed.success) return failure('bad_request', 400)
  const seat = located.row!
  const u = parsed.data
  const renamed = u.title !== undefined && u.title !== seat.title
  const reserved = renamed ? await titleRefusal(e, 'office.update', u.title!, seat.appUnitId, [seat.seatId]) : null
  if (reserved !== null) return reserved
  // the groups follow a title: asked only when the old or the new one carries any
  const regroup = u.title !== undefined && (groupsOfTitle(seat.title).length > 0 || groupsOfTitle(u.title).length > 0)
  let regrouped = true
  const out = await commit({
    actor: e.actor,
    field: 'office.update',
    scopeId: seat.appUnitId,
    refusedParts: [seat.seatId],
    write: (kw) => kw.updateSeat(seat.seatId, { ...(u.title !== undefined ? { title: u.title } : {}), ...(u.graceDays !== undefined ? { graceDays: u.graceDays } : {}), ...(u.capabilityKeys !== undefined ? { capabilityKeys: u.capabilityKeys } : {}) }),
    // the rename may stand: the groups follow what is stored now
    onUnknown: regroup
      ? async () => {
          regrouped = await reconcileRenamed(seat.seatId, seat.title)
        }
      : undefined,
    parts: (w) => [w.id],
  })
  if (!out.ok) return regrouped ? out.response : withWarning(out.response, 'groups_not_reconciled')
  const warnings: Warning[] = [...out.warnings]
  if (regroup && !(await reconcileRenamed(seat.seatId, seat.title))) warnings.push({ code: 'groups_not_reconciled' })
  const after = await readBack(async () => (await officeReads.offices({ seatId: seat.seatId }))[0] ?? null)
  if (after !== undefined) return success(after, warnings)
  // what is known without the read: the office as it was found, with what the request changed
  const known = { id: seat.appSeatId ?? seat.seatId, seatId: seat.seatId, unitId: seat.appUnitId, title: u.title ?? seat.title, graceDays: u.graceDays ?? seat.graceDays, state: seat.state, roleKey: seat.conferredRoleKey }
  return success(known, [...warnings, { code: 'answer_incomplete' }])
}
