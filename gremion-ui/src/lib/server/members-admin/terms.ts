// Ending offices in bulk (user management, U17; turnover: 13 to 25 departures in one session): POST tenures/end-bulk
// `{ tenureIds, now: true | endedOn, endReason?, basis: { kind, note, ref? } }`. Office tenures only: a role holder holds a grant, which is not ended here (a bulk end of role
// holders is not built, a named residual).
//
// ONE WRITTEN REASON (operator decision): `basis.note`, not blank, at most 500 characters after trimming. It is asked for before anything is looked up, it
// travels with the one kernel call and the kernel records it for every office the call ends. The app's audit entry holds no free text: it carries the
// changeId of that record. A request without the reason, like any request that is not well formed, leaves no audit entry.
//
// ALL OR NOTHING. At most the kernel's own maximum of ids (200). Every id is resolved to its committee on the server and the right
// (`idt.membership.manage`) is asked for each distinct committee; ONE id that is unknown, malformed or belongs to a committee the caller may not manage
// refuses the WHOLE request and nothing ends: the caller cannot tell an unknown id from a foreign one. A person who ends their own office is allowed only as
// far as the kernel allows it (the app adds no rule of its own). A privileged office needs the fresh login (the kernel's 401, passed on as STEP_UP_REQUIRED).
import { json } from '@sveltejs/kit'
import { z } from 'zod'
import { evaluate, rightDef, type RightKey } from '@gremion/rights'
import { m } from '$lib/i18n/paraglide/messages.js'
import { can } from '$lib/rights/can'
import { loadFacts } from '$lib/rights/load'
import { getRollout } from '$lib/server/rollout'
import { rosterRead } from '$lib/server/roster/ids'
import { failure, success } from './errors'
import { customerScopeId } from './audit'
import { commit, refuse, type Entered } from './flow'
import { mayAppointCouncil, mayTakeBack, votingControl, type RoleLevel } from './act-rights'
import { COMMITTEE_ADMIN_ROLE, granterRoleOf, readGrants, type GrantOut } from './grants'
import { personByHandle } from './people'
import { basisSchema } from './voting'
import { authorise, isUuid, type Denied } from './scope'

type Ev = Parameters<typeof authorise>[0]

async function rosterIsKernel(): Promise<boolean> {
  try {
    return (await getRollout('roster.source')) === 'kernel'
  } catch {
    return false
  }
}

/** The kernel's own maximum (EndTenuresBulkRequest.tenureIds.maxItems). */
const MAX_BULK_IDS = 200

/** The longest written reason (the kernel's own limit of `basis.note`). */
const MAX_REASON_LENGTH = 500

const bulkBasisSchema = basisSchema.extend({ note: z.string().trim().min(1).max(MAX_REASON_LENGTH) })

const schema = z
  .object({
    tenureIds: z.array(z.string().uuid()).min(1).max(MAX_BULK_IDS),
    now: z.literal(true).optional(),
    endedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    endReason: z.enum(['term_end', 'resigned', 'removed', 'succeeded', 'data_correction']).optional(),
    basis: bulkBasisSchema,
  })
  .strict()
  .refine((v) => (v.now === true) !== (v.endedOn !== undefined))

/** Is a written reason there at all? Its shape (length, the other fields of `basis`) is the schema's business. */
const hasReason = (basis: unknown): boolean => {
  const note = typeof basis === 'object' && basis !== null ? (basis as { note?: unknown }).note : undefined
  return typeof note === 'string' && note.trim() !== ''
}

export async function endBulkFlow(site: string, e: Entered, event: Ev, raw: Record<string, unknown>): Promise<Response> {
  // the shape the lookup needs, before any lookup: a list of ids, within the kernel's maximum. A caller who may end offices nowhere learns nothing of that
  // shape (403, and no entry: the request was not well formed); the right proper is asked below, committee by committee
  const ids = raw.tenureIds
  const shapeOk = Array.isArray(ids) && ids.length > 0 && ids.every((x) => typeof x === 'string')
  if (!shapeOk || ids.length > MAX_BULK_IDS) {
    if (!(await can(e.user, 'idt.membership.manage', 'any-unit'))) return failure('forbidden', 403)
    return shapeOk ? failure('too_many_ids', 422) : failure('bad_request', 400)
  }
  // no reason, no lookup: the request is refused before anything is read or written that could end an office
  if (!hasReason(raw.basis)) {
    if (!(await can(e.user, 'idt.membership.manage', 'any-unit'))) return failure('forbidden', 403)
    return json({ success: false, code: 'reason_required', error: m['members.admin.detail.reason_required']() }, { status: 422 })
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
  const parsed = schema.safeParse(raw)
  if (denied !== null) return refuse(e, 'office.end', denied, [`n${unique.length}`], parsed.success)
  if (!parsed.success) return failure('bad_request', 400)
  const b = parsed.data
  const scopeId = await customerScopeId()

  const out = await commit<{ tenures: { tenureId: string; rowVersion: number; changeId: string }[] }>({
    actor: e.actor,
    field: 'office.end',
    scopeId,
    refusedParts: [`n${unique.length}`],
    write: (kw) => kw.endTenuresBulk({ tenureIds: unique, ...(b.now === true ? { now: true as const } : { endedOn: b.endedOn! }), ...(b.endReason ? { endReason: b.endReason } : {}), basis: b.basis }),
    // one entry per tenure, in the scope of ITS committee
    parts: (v) => [`n${v.tenures.length}`],
    entries: (v) => v.tenures.map((t) => ({ scopeId: unitOf.get(t.tenureId) ?? scopeId, parts: [t.tenureId, t.changeId] })),
  })
  if (!out.ok) return out.response
  return success({ tenures: out.value.tenures }, out.warnings)
}

// ---- what a group's page reads (amendment A14) -------------------------------------------------------------------------------

export interface GroupMemberSetting {
  /** the stored role of an ordinary member; null = the default (the member bundle) */
  current: string | null
  /** the group's own roles that may be named */
  roles: { key: string; labelDe: string; labelEn: string; rights: { labelDe: string; labelEn: string }[] }[]
}

/**
 * The setting of one group and the group's own roles it may name: those the database accepts (active, owned by this group, a `cr_` key, not privileged
 * and carrying no privileged right). Null for a unit that is no group. The caller asks the right (`idt.role.manage` in the unit) and calls only while
 * the roster is in the kernel. A read that fails leaves the page without the choice and is logged.
 */
export async function groupMemberSetting(unitId: string): Promise<GroupMemberSetting | null> {
  try {
    return await rosterRead({}, async (tx) => {
      const unit = ((await tx`
        SELECT org_unit_id::text AS org_unit_id, kind_key, member_role_key
          FROM idt.org_unit WHERE app_unit_id = ${unitId}::uuid OR org_unit_id = ${unitId}::uuid LIMIT 1`) as unknown as { org_unit_id: string; kind_key: string; member_role_key: string | null }[])[0]
      if (unit === undefined || unit.kind_key !== 'group') return null
      const roles = (await tx`
        SELECT r.role_key, r.label_de, r.label_en, r.capability_keys
          FROM idt.role r
         WHERE r.owner_org_unit_id = ${unit.org_unit_id}::uuid AND r.state = 'active' AND r.scope_level = 'body' AND r.origin = 'customer_defined'
           AND r.role_key ~ '^cr_[0-9a-f]{12}$' AND NOT r.privileged
           AND NOT EXISTS (SELECT 1 FROM idt.capability c WHERE c.capability_key = ANY (r.capability_keys) AND c.privileged)
         ORDER BY r.label_de, r.role_key`) as unknown as { role_key: string; label_de: string; label_en: string; capability_keys: string[] }[]
      return {
        current: unit.member_role_key,
        roles: roles.map((r) => ({
          key: r.role_key,
          labelDe: r.label_de,
          labelEn: r.label_en,
          rights: r.capability_keys.flatMap((k) => {
            const right = rightDef(k as RightKey)
            return right ? [{ labelDe: right.labelDe, labelEn: right.labelEn }] : []
          }),
        })),
      }
    })
  } catch (err) {
    console.error(`[members-admin] the setting of a group could not be read (${err instanceof Error ? err.name : 'error'})`)
    return null
  }
}

// ---- what the member slide-over reads -----------------------------------------------------------------------------------------
//
// One person's memberships, terms of office and individual rights, for a reader who administers members somewhere. Each line is read only where the
// reader may see it (membership management or the reading of grants in that committee, the reading of grants customer-wide for customer-wide rights),
// and each action is offered only where the reader holds its right. The kernel stays the judge of every act. While the roster is kept in the app
// nothing is read and no right is asked.

interface MembershipLine {
  id: string
  unitId: string
  unitName: string
  voting: boolean
  canManage: boolean
  /** the reader's own vote: shown, not offered */
  ownVote?: true
}

interface TenureLine {
  id: string
  unitId: string
  unitName: string
  office: string
  startsOn: string
  plannedEndOn: string | null
  endedOn: string | null
  graceDays: number
  /** held today, grace days included */
  live: boolean
  /** ended or withdrawn: the end has taken effect */
  closed: boolean
  canEnd: boolean
}

export interface GrantLine {
  id: string
  /** the role or right it gives */
  key: string
  labelDe: string
  labelEn: string
  unitId: string | null
  unitName: string | null
  /** the name of the person who gave it; null when the system or the platform operator did */
  grantedBy: string | null
  grantedBySystem: boolean
  validFrom: string
  validUntil: string | null
  canRevoke: boolean
}

export interface PersonDetail {
  handle: string
  memberships: MembershipLine[]
  tenures: TenureLine[]
  /** individual rights and roles: not the ones that follow from a membership or an office, not the admin roles */
  grants: GrantLine[]
  admins: GrantLine[]
  appoint: { council: boolean; units: { id: string; name: string }[] }
  truncated: boolean
}

/** All absent while the roster is kept in the app; `memberAdmin` and the detail only for a reader who administers members somewhere. */
export interface MemberAdminData {
  roster?: 'kernel'
  memberAdmin?: true
  memberDetail?: PersonDetail | null
  detailFailed?: true
}

interface UnitRow {
  app_unit_id: string
  org_unit_id: string
  body_id: string
  name: string
  kind_key: string
  state: string
}

const MAX_TENURES = 50

async function personDetail(actor: { id: string }, handle: string): Promise<PersonDetail | null> {
  const person = await personByHandle(handle)
  if (person === null) return null
  const facts = await loadFacts(actor)
  const units = await rosterRead({}, async (tx) =>
    (await tx`
      SELECT coalesce(app_unit_id, org_unit_id)::text AS app_unit_id, org_unit_id::text AS org_unit_id, body_id::text AS body_id, name, kind_key, state
        FROM idt.org_unit ORDER BY name, org_unit_id`) as unknown as UnitRow[],
  )
  const unitName = new Map(units.map((u) => [u.app_unit_id, u.name]))
  const may = (right: RightKey, unitId: string | null): boolean => evaluate(facts, right, unitId === null ? 'customer' : { unit: unitId })
  const sees = (unitId: string): boolean => may('idt.membership.manage', unitId) || may('idt.grant.read', unitId)

  const { memberships, tenures } = await rosterRead({}, async (tx) => ({
    memberships: (await tx`
      SELECT m.membership_id::text AS id, m.voting, coalesce(ou.app_unit_id, ou.org_unit_id)::text AS app_unit_id
        FROM idt.membership m JOIN idt.org_unit ou ON ou.org_unit_id = m.org_unit_id
       WHERE m.person_id = ${person.personId}::uuid AND idt.is_live(m.valid_from, m.valid_until, m.ended_at)
       ORDER BY ou.name, m.membership_id`) as unknown as { id: string; voting: boolean; app_unit_id: string }[],
    tenures: (await tx`
      SELECT t.tenure_id::text AS id, s.title, s.grace_days, t.starts_on::text AS starts_on, t.planned_end_on::text AS planned_end_on, t.ended_on::text AS ended_on,
             idt.is_live(t.starts_on, coalesce(t.ended_on, t.planned_end_on + s.grace_days), t.ended_at) AS live,
             (t.ended_at IS NOT NULL AND t.ended_at <= now()) AS closed, (t.starts_on > current_date) AS upcoming,
             coalesce(ou.app_unit_id, ou.org_unit_id)::text AS app_unit_id
        FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id JOIN idt.org_unit ou ON ou.org_unit_id = s.org_unit_id
       WHERE t.person_id = ${person.personId}::uuid
       ORDER BY t.starts_on DESC, t.tenure_id LIMIT ${MAX_TENURES + 1}`) as unknown as { id: string; title: string; grace_days: number; starts_on: string; planned_end_on: string | null; ended_on: string | null; live: boolean; closed: boolean; upcoming: boolean; app_unit_id: string }[],
  }))

  const readable = units.filter((u) => may('idt.grant.read', u.app_unit_id)).map((u) => u.app_unit_id)
  const customer = may('idt.grant.read', null)
  const list = await readGrants({ ...(customer ? { customer: true } : {}), units: readable, personId: person.personId })
  const shown = list.grants.filter((g) => !g.derived)
  interface GrantMeta {
    kind: string
    name: string | null
    label_de: string | null
    label_en: string | null
    /** the level of the role given; null for a single right */
    level: RoleLevel | null
  }
  const meta = shown.length === 0 ? new Map<string, GrantMeta>() : await rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT g.grant_id::text AS id, g.granter_kind AS kind, p.display_name AS name, r.label_de, r.label_en, r.scope_level AS level
        FROM idt.authz_grant g
        LEFT JOIN idt.person p ON g.granter_kind = 'person' AND p.person_id = g.granted_by
        LEFT JOIN idt.role r ON r.role_key = g.role_key
       WHERE g.grant_id = ANY(${shown.map((g) => g.id)}::uuid[])`) as unknown as (GrantMeta & { id: string })[]
    return new Map(rows.map((r) => [r.id, r]))
  })
  const lineOf = (g: GrantOut): GrantLine => {
    const x = meta.get(g.id)
    const right = g.kind === 'capability' ? rightDef(g.key as RightKey) : undefined
    const byPerson = x?.kind === 'person'
    return {
      id: g.id,
      key: g.key,
      labelDe: right?.labelDe ?? x?.label_de ?? g.key,
      labelEn: right?.labelEn ?? x?.label_en ?? g.key,
      unitId: g.unitId,
      unitName: g.unitId === null ? null : (unitName.get(g.unitId) ?? null),
      // a person whose name is gone (erased) is a marker, never an id
      grantedBy: byPerson ? (x?.name ?? m['api.deletedMember']()) : null,
      grantedBySystem: !byPerson,
      validFrom: g.validFrom,
      validUntil: g.validUntil,
      canRevoke: mayTakeBack(facts, { unitId: g.unitId, level: x?.level }),
    }
  }

  // nobody gives themselves anything or changes their own vote; a granter role is what the kernel asks of whoever appoints or takes back (act-rights.ts)
  const own = person.subject === actor.id
  const holdsAdmin = new Set(list.grants.filter((g) => g.admin && g.key === COMMITTEE_ADMIN_ROLE && g.unitId !== null).map((g) => g.unitId))
  const councilAlready = list.grants.some((g) => g.admin && g.key === 'council_admin' && g.unitId === null)
  const appointable = own
    ? []
    : units.filter(
        (u) =>
          u.state === 'active' &&
          !holdsAdmin.has(u.app_unit_id) &&
          may('idt.grant.manage', u.app_unit_id) &&
          granterRoleOf(facts, { appUnitId: u.app_unit_id, orgUnitId: u.org_unit_id, bodyId: u.body_id, kindKey: u.kind_key, state: u.state }) !== null,
      )

  return {
    handle,
    memberships: memberships.filter((x) => sees(x.app_unit_id)).map((x) => ({ id: x.id, unitId: x.app_unit_id, unitName: unitName.get(x.app_unit_id) ?? '', voting: x.voting, ...votingControl(facts, x.app_unit_id, own) })),
    tenures: tenures
      .slice(0, MAX_TENURES)
      .filter((t) => sees(t.app_unit_id))
      .map((t) => ({
        id: t.id,
        unitId: t.app_unit_id,
        unitName: unitName.get(t.app_unit_id) ?? '',
        office: t.title,
        startsOn: t.starts_on,
        plannedEndOn: t.planned_end_on,
        endedOn: t.ended_on,
        graceDays: Number(t.grace_days),
        live: t.live,
        closed: t.closed,
        // a term that is held or still to come; one that lapsed with its grace days is over already
        canEnd: !t.closed && (t.live || t.upcoming) && may('idt.membership.manage', t.app_unit_id),
      })),
    grants: shown.filter((g) => !g.admin).map(lineOf),
    admins: shown.filter((g) => g.admin).map(lineOf),
    appoint: { council: !own && !councilAlready && mayAppointCouncil(facts), units: appointable.map((u) => ({ id: u.app_unit_id, name: u.name })) },
    truncated: list.truncated || tenures.length > MAX_TENURES,
  }
}

/**
 * The member administration part of the members pages' data. `memberParam` is read only when it is needed (the page's address then decides whether the
 * data loads again). A read that fails leaves the page standing and says so.
 */
export async function memberAdminData(actor: { id: string }, memberParam: () => string | null): Promise<MemberAdminData> {
  if (!(await rosterIsKernel())) return {}
  const who = { id: actor.id }
  if (!((await can(who, 'idt.membership.manage', 'any-unit')) || (await can(who, 'idt.grant.read', 'any-unit')))) return { roster: 'kernel' }
  const handle = memberParam()
  if (handle === null || handle === '') return { roster: 'kernel', memberAdmin: true, memberDetail: null }
  try {
    return { roster: 'kernel', memberAdmin: true, memberDetail: await personDetail(who, handle) }
  } catch (err) {
    console.error(`[members-admin] the detail of a member could not be read (${err instanceof Error ? err.name : 'error'})`)
    return { roster: 'kernel', memberAdmin: true, memberDetail: null, detailFailed: true }
  }
}
