// Per-person grants (user management, U17): the right or role a person holds in ONE committee, or customer-wide, besides what the roster gives them.
// List, give, take back, take back all. The admin grants (the five customer-wide roles and the committee admin) are the same acts under their own audit
// fields and with one more step after the write: the realm roles of the person are brought in line (admins.ts).
//
// WHAT THE APP DECIDES, AND WHAT IT DOES NOT. The app asks `idt.grant.manage` for the committee the request names (a grant id is resolved to its
// committee on the server), then the kernel decides everything the rules of the model name: self_grant, admin_reach, last_council_admin,
// statute_bound_refused, role_owner_scope, the module switch, the fresh login for a privileged role. Each answer is passed on 1:1 as `problem`.
// The app only builds the request the kernel needs: the body of the grant, the committee as a resource, and `granterRole`, the built-in role the caller
// verifiably holds (the kernel checks it live against the database, never trusting the claim).
//
// A person is named by the HANDLE of the members API, never by a Keycloak id.
import { z } from 'zod'
import { env } from '$env/dynamic/private'
import { LOA, evaluateStepUp } from '$lib/auth/step-up'
import { ADMINISTRATION_BODY_KIND, RIGHT_KEY_PATTERN, type Facts, type GrantFact } from '@gremion/rights'
import { loadFacts } from '$lib/rights/load'
import { rosterRead } from '$lib/server/roster/ids'
import { ADMIN_REALM_ROLES } from '$lib/server/roster/mapping'
import type { GrantView } from '$lib/server/roster/kernel-rights-writes'
import { reportRosterWarning } from '$lib/server/roster/write-fence'
import { portDeps } from '$lib/server/roster/kernel-port'
import { ProjectionError } from '$lib/server/roster/realm-projection'
import type { Warning } from './errors'
import { failure, stepUpRequired, success } from './errors'
import { appRefusal, commit, deny, refuse, type Entered } from './flow'
import { NOT_OFFERED_ROLES, ROSTER_ROLES } from './roles'
import { authorise, locateGrant, locateUnit, reachFor, ROLE_KEY, scopeIdOf, type Denied, type GrantRow, type UnitRef } from './scope'
import { handleWarnings, noGaps, peopleOf, personByHandle, type HandleGaps } from './people'
import { audit, customerScopeId, lastRevocationResult } from './audit'

type Ev = Parameters<typeof authorise>[0]

/** The roles whose holders get a realm role (customer-wide) and the committee admin: a grant of one of these is an ADMIN grant. */
export const CUSTOMER_ADMIN_ROLES: readonly string[] = ADMIN_REALM_ROLES.map((r) => r.roleKey)
export const COMMITTEE_ADMIN_ROLE = 'body_admin'
export const isAdminRole = (key: string): boolean => key === COMMITTEE_ADMIN_ROLE || CUSTOMER_ADMIN_ROLES.includes(key)

// ---- what the caller may name as granter ------------------------------------------------------------------------------------

const GRANTER_PREFERENCE = ['council_admin', 'it_admin', COMMITTEE_ADMIN_ROLE] as const

const live = (g: GrantFact, now: number): boolean => (g.state === 'active' || g.state === 'scheduled') && g.validFrom.getTime() <= now && (g.validUntil === null || g.validUntil.getTime() > now)

/**
 * The built-in role the caller names as the one they grant under (the kernel's `granterRole`): a role they hold LIVE, customer-wide, or restricted to
 * this committee (a committee admin), in the order council admin, IT admin, committee admin. Null: they hold none (they pass the right check through
 * an office or a custom role, which the kernel does not take as a granter role): the call is refused here with `no_granter_role`.
 */
export function granterRoleOf(facts: Facts, unit: Pick<UnitRef, 'appUnitId' | 'bodyId'> | null): string | null {
  const now = facts.now.getTime()
  const held = new Set<string>()
  for (const g of facts.grants) {
    if (g.kind !== 'role' || !live(g, now) || !(GRANTER_PREFERENCE as readonly string[]).includes(g.roleKey)) continue
    const customerWide = g.resourceId === null && g.bodyId === facts.verwaltungBodyId
    const forThisUnit = unit !== null && g.bodyId === unit.bodyId && (g.resourceId === null || g.resourceId === unit.appUnitId)
    if (customerWide || forThisUnit) held.add(g.roleKey)
  }
  return GRANTER_PREFERENCE.find((r) => held.has(r)) ?? null
}

// ---- the shape of a grant ---------------------------------------------------------------------------------------------------

export interface GrantOut {
  id: string
  kind: 'role' | 'capability'
  key: string
  /** the app id of the committee the grant is restricted to; null for a customer-wide grant */
  unitId: string | null
  person: { handle: string | null; displayName: string | null }
  validFrom: string
  validUntil: string | null
  state: string
  /** the grant follows a membership or an office and ends with it: end that instead */
  derived: boolean
  admin: boolean
  /** a repeated revoke of an admin grant: it was closed already, only the realm roles were brought in line again */
  alreadyClosed?: boolean
}

const DERIVED = new Set(['membership_default', 'seat_tenure'])

/** What an answer about one grant is made of. */
type GrantFields = Pick<GrantView, 'grantId' | 'subjectPersonId' | 'grantKind' | 'key' | 'source' | 'validFrom' | 'validUntil'> & { state: string }

/**
 * The answer about a grant that was WRITTEN: what the write returned, and the person behind it. The person is read after the write, so a read that fails
 * is a warning (`answer_incomplete`) beside an answer without the person, never a failure of the act.
 */
async function grantOutOf(v: GrantFields, unitId: string | null): Promise<{ grant: GrantOut; warnings: Warning[] }> {
  const warnings: Warning[] = []
  let p: { handle: string | null; displayName: string | null } | undefined
  try {
    const gaps = noGaps()
    p = (await peopleOf([v.subjectPersonId], gaps)).get(v.subjectPersonId)
    warnings.push(...handleWarnings(gaps))
  } catch {
    console.error('[members-admin] the person of a written grant could not be read (code answer_incomplete)')
    warnings.push({ code: 'answer_incomplete' })
  }
  const grant: GrantOut = { id: v.grantId, kind: v.grantKind, key: v.key, unitId, person: { handle: p?.handle ?? null, displayName: p?.displayName ?? null }, validFrom: v.validFrom, validUntil: v.validUntil, state: v.state, derived: DERIVED.has(v.source), admin: v.grantKind === 'role' && isAdminRole(v.key) }
  return { grant, warnings }
}

interface GrantSql {
  grant_id: string
  person_id: string
  grant_kind: 'role' | 'capability'
  key: string
  state: string
  source: string
  valid_from: Date
  valid_until: Date | null
  app_unit_id: string | null
}

/** The most grants one list answers with. A longer list is cut AFTER this many and says so (`truncated`): never silently. */
const GRANT_LIST_LIMIT = 500

export interface GrantList {
  grants: GrantOut[]
  /** more live grants matched than the list holds */
  truncated: boolean
  /** persons whose handle could not be looked up */
  gaps: HandleGaps
}

/**
 * Live grants of a committee (or the customer-wide ones in the administration body), with the people behind them. `adminOnly` is a condition of the QUERY
 * (an admin role), applied before the limit and before any person is looked up: the grants a member gets by membership or office are many and old, the
 * admin grants few and often new, so a filter after the limit would drop exactly the newest administrators.
 */
export async function readGrants(o: { unit?: UnitRef; /** the customer-wide grants of the administration body */ customer?: boolean; personId?: string; adminOnly?: boolean; /** app ids of committees */ units?: readonly string[] }): Promise<GrantList> {
  const adminKeys = [...CUSTOMER_ADMIN_ROLES, COMMITTEE_ADMIN_ROLE]
  const found = await rosterRead({}, async (tx) =>
    (await tx`
      SELECT g.grant_id::text AS grant_id, g.subject_person_id::text AS person_id, g.grant_kind, coalesce(g.role_key, g.capability_key) AS key, g.state, g.source, g.valid_from, g.valid_until,
             CASE WHEN g.resource_kind = 'org_unit' THEN coalesce(ou.app_unit_id, ou.org_unit_id)::text END AS app_unit_id
        FROM idt.authz_grant g
        LEFT JOIN idt.org_unit ou ON g.resource_kind = 'org_unit' AND ou.org_unit_id = g.resource_id
        LEFT JOIN idt.body b ON b.body_id = g.body_id
       WHERE g.state IN ('active', 'scheduled') AND (g.valid_until IS NULL OR g.valid_until > now())
         AND (${o.personId ?? null}::uuid IS NULL OR g.subject_person_id = ${o.personId ?? null}::uuid)
         AND (NOT ${o.adminOnly === true}::boolean OR (g.grant_kind = 'role' AND g.role_key = ANY(${adminKeys}::text[])))
         AND (
           (${o.unit?.orgUnitId ?? null}::uuid IS NOT NULL AND g.resource_kind = 'org_unit' AND g.resource_id = ${o.unit?.orgUnitId ?? null}::uuid)
           OR (${o.customer === true}::boolean AND g.resource_id IS NULL AND b.kind_key = ${ADMINISTRATION_BODY_KIND})
           OR (${(o.units ?? []).length > 0}::boolean AND g.resource_kind = 'org_unit' AND coalesce(ou.app_unit_id, ou.org_unit_id) = ANY(${[...(o.units ?? [])]}::uuid[]))
         )
       ORDER BY g.valid_from, g.grant_id LIMIT ${GRANT_LIST_LIMIT + 1}`) as unknown as GrantSql[],
  )
  const truncated = found.length > GRANT_LIST_LIMIT
  const rows = truncated ? found.slice(0, GRANT_LIST_LIMIT) : found
  const gaps = noGaps()
  const people = await peopleOf(rows.map((r) => r.person_id), gaps)
  const out = rows.map<GrantOut>((r) => ({
    id: r.grant_id,
    kind: r.grant_kind,
    key: r.key,
    unitId: r.app_unit_id,
    person: { handle: people.get(r.person_id)?.handle ?? null, displayName: people.get(r.person_id)?.displayName ?? null },
    validFrom: new Date(r.valid_from).toISOString(),
    validUntil: r.valid_until === null ? null : new Date(r.valid_until).toISOString(),
    state: r.state,
    derived: DERIVED.has(r.source),
    admin: r.grant_kind === 'role' && isAdminRole(r.key),
  }))
  return { grants: out, truncated, gaps }
}

/** The warnings of a list: it is cut at the limit, or a person in it has no handle for a reason the page should know. */
export const listWarnings = (l: GrantList): Warning[] => [...(l.truncated ? [{ code: 'list_truncated' } as const] : []), ...handleWarnings(l.gaps)]

// ---- GET ---------------------------------------------------------------------------------------------------------------------

/**
 * GET grants: `?unitId=` the live grants restricted to that committee, none = the customer-wide ones (customer-wide reach only); `?handle=` narrows to a person.
 * Needs `idt.grant.read` for the committee. Derived grants (a membership, an office) are listed and flagged: they are not taken back, their origin is ended.
 */
export async function listGrants(site: string, e: Entered, event: Ev, q: { unitId: string | null; handle: string | null }): Promise<Response> {
  let unit: UnitRef | null = null
  if (q.unitId !== null) {
    const u = await locateUnit(q.unitId)
    const denied = await authorise(event, e.user, 'idt.grant.read', u.scope, site)
    if (denied !== null || u.row === null) return deny(denied ?? { code: 'forbidden' })
    unit = u.row
  } else {
    const reach = await reachFor(e.user, 'idt.grant.read')
    if (!reach.customerWide) return deny({ code: reach.units.length > 0 ? 'unit_scope' : 'forbidden' })
  }
  let personId: string | undefined
  if (q.handle !== null) {
    const p = await personByHandle(q.handle)
    if (p === null) return success([])
    personId = p.personId
  }
  const list = await readGrants({ ...(unit ? { unit } : { customer: true }), ...(personId ? { personId } : {}) })
  return success(list.grants, listWarnings(list))
}

// ---- POST (give) -------------------------------------------------------------------------------------------------------------

const iso = z.string().datetime({ offset: true })
const issueSchema = z
  .object({
    handle: z.string().min(1).max(255),
    unitId: z.string().uuid().optional(),
    kind: z.enum(['role', 'capability']),
    key: z.string().max(120),
    validFrom: iso.optional(),
    validUntil: iso.nullable().optional(),
  })
  .strict()

export interface IssueOptions {
  /** the admin grant under its own audit field: the five customer roles (no unit) or the committee admin (a unit) */
  admin?: boolean
  /** a shape rule of the caller's own request, judged AFTER the right (false: 400) */
  shapeOk?: boolean
}

/**
 * Gives a person a role or a right. `raw` is the JSON of the request. The right is asked for the committee named by `unitId`, or customer-wide.
 * An ADMIN role in the body makes this an admin grant whichever route it came through (audit `admin.grant`, realm roles projected after).
 */
export async function issueFlow(site: string, e: Entered, event: Ev, raw: Record<string, unknown>, opts: IssueOptions = {}): Promise<Response> {
  let unit: Awaited<ReturnType<typeof locateUnit>> | null = null
  if (raw.unitId !== undefined) unit = await locateUnit(raw.unitId)
  const scope = unit === null ? ('customer' as const) : unit.scope
  const adminAsked = opts.admin === true || (raw.kind === 'role' && typeof raw.key === 'string' && isAdminRole(raw.key))
  const field = adminAsked ? 'admin.grant' : raw.kind === 'role' ? 'role.grant' : 'right.grant'
  const denied: Denied | null = await authorise(event, e.user, 'idt.grant.manage', scope, site)
  const parsed = issueSchema.safeParse(raw)
  const wellFormed = parsed.success && opts.shapeOk !== false
  if (denied !== null) return refuse(e, field, denied, [], wellFormed)
  if (!parsed.success || opts.shapeOk === false) return failure('bad_request', 400)
  const i = parsed.data
  if (i.kind === 'role' ? !ROLE_KEY.test(i.key) : !RIGHT_KEY_PATTERN.test(i.key)) return failure('bad_request', 400)
  // the refusals below are the app's own; each is on record like one of the kernel
  const refused = async (code: string, status = 422) => appRefusal(e, field, code, status, await scopeIdOf(scope), [i.key])
  if (i.kind === 'role' && NOT_OFFERED_ROLES.has(i.key)) return refused('initiative_lead_not_offered')
  const admin = i.kind === 'role' && isAdminRole(i.key)
  const unitRef = unit?.row ?? null
  // an admin grant has a fixed shape: a customer role customer-wide, the committee admin in one committee. The kernel judges the rest.
  if (admin && (i.key === COMMITTEE_ADMIN_ROLE) !== (unitRef !== null)) return refused('role_scope')
  if (i.kind === 'role' && !admin && unitRef === null && ROSTER_ROLES.has(i.key)) return refused('role_scope')
  // The realm role of a customer-wide admin is projected when the grant is given and when it is taken back, never by the clock: a grant that ends on its
  // own would leave the role in Keycloak, one that starts later would never get it. Until a time-driven projection exists, the window is refused.
  if (admin && unitRef === null && (i.validUntil != null || (i.validFrom !== undefined && Date.parse(i.validFrom) > Date.now()))) return refused('admin_window_unsupported')

  const target = await personByHandle(i.handle)
  if (target === null) return refused('unknown_subject')
  const facts = await loadFacts(e.user)
  const granterRole = granterRoleOf(facts, unitRef)
  const scopeId = await scopeIdOf(scope)
  if (granterRole === null) return refuse(e, field, { code: 'no_granter_role', scopeId })
  const bodyId = unitRef?.bodyId ?? facts.verwaltungBodyId
  if (bodyId === null) return failure('unit_not_in_kernel', 409)

  const out = await commit<GrantView>({
    actor: e.actor,
    field,
    scopeId,
    refusedParts: [target.personId, i.key],
    write: (_kw, rights) =>
      rights().issueAuthzGrant({
        bodyId,
        subjectPersonId: target.personId,
        grantKind: i.kind,
        key: i.key,
        granterRole,
        ...(unitRef ? { resource: { kind: 'org_unit', id: unitRef.orgUnitId } } : {}),
        ...(i.validFrom ? { validFrom: i.validFrom } : {}),
        ...(i.validUntil !== undefined ? { validUntil: i.validUntil } : {}),
      }),
    after: admin ? (v) => projectAfterAdminChange(v.subjectPersonId) : undefined,
    onUnknown: admin ? () => projectAfterAdminChange(target.personId) : undefined,
    parts: (v) => [v.grantId, v.subjectPersonId, v.key],
  })
  if (!out.ok) return out.response
  const answer = await grantOutOf(out.value, unitRef?.appUnitId ?? null)
  return success(answer.grant, [...out.warnings, ...answer.warnings], 201)
}

// ---- POST (take back) --------------------------------------------------------------------------------------------------------

/** Takes back one grant by id. The id is resolved to its committee; an id of another committee and an id nobody has are the same refusal. */
export async function revokeFlow(site: string, e: Entered, event: Ev, grantId: string, opts: { adminOnly?: boolean; confirm?: () => Response | null } = {}): Promise<Response> {
  const located = await locateGrant(grantId)
  const row = located.row
  const field = row === null ? 'right.revoke' : revokeField(row.kind, row.key)
  const denied = await authorise(event, e.user, 'idt.grant.manage', located.scope, site)
  if (denied !== null) return refuse(e, field, denied, row ? [row.grantId] : [])
  const grant = row!
  // the admins route takes back admin grants only
  if (opts.adminOnly === true && field !== 'admin.revoke') return refuse(e, field, { code: 'forbidden', scopeId: await scopeIdOf(located.scope) }, [grant.grantId])
  // after the right, before anything is taken back: the route's own condition (a recent sign-in)
  const again = opts.confirm?.()
  if (again) return again
  const admin = field === 'admin.revoke'
  const scopeId = await scopeIdOf(located.scope)
  if (admin && !OPEN_STATES.has(grant.state)) return repeatAdminRevoke(e, grant, scopeId)
  const out = await commit<GrantView>({
    actor: e.actor,
    field,
    scopeId,
    refusedParts: [grant.grantId],
    write: (_kw, rights) => rights().revokeAuthzGrant(grant.grantId),
    after: admin ? (v) => projectAfterAdminChange(v.subjectPersonId) : undefined,
    onUnknown: admin ? () => projectAfterAdminChange(grant.personId) : undefined,
    parts: (v) => [v.grantId, v.subjectPersonId, v.key],
  })
  if (!out.ok) return out.response
  const answer = await grantOutOf(out.value, grant.appUnitId)
  return success(answer.grant, [...out.warnings, ...answer.warnings])
}

const OPEN_STATES: ReadonlySet<string> = new Set(['scheduled', 'active'])

/** Every admin role is a privileged one: taking one away asks for the fresh login, whether the kernel is called for it or not. */
function freshLogin(e: Entered): boolean {
  const configured = Number(env.STEPUP_FRESHNESS_SECONDS ?? '300')
  const freshnessSeconds = Number.isFinite(configured) && configured > 0 ? configured : 300
  return evaluateStepUp({ loa: e.user.loa, authTime: e.user.authTime }, LOA.STEP_UP, { nowMs: Date.now(), freshnessSeconds }).ok
}

/** Does the person hold this customer admin role live, as the projection reads it (roster/realm-projection.ts)? */
async function holdsCustomerRole(personId: string, roleKey: string): Promise<boolean> {
  const rows = await rosterRead({}, async (tx) =>
    (await tx`
      SELECT EXISTS (SELECT 1 FROM idt.authz_grant g JOIN idt.body b ON b.body_id = g.body_id AND b.kind_key = ${ADMINISTRATION_BODY_KIND}
                      WHERE g.subject_person_id = ${personId}::uuid AND g.grant_kind = 'role' AND g.role_key = ${roleKey} AND g.resource_id IS NULL
                        AND g.state IN ('scheduled', 'active') AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())) AS held_again`) as unknown as { held_again: boolean }[],
  )
  return rows[0]?.held_again === true
}

interface ClosedAdminGrant {
  grant_id: string
  role_key: string
}

/** The customer admin grants of the person that are closed. A logout can only be owed for one of these. */
async function closedCustomerAdminGrants(personId: string): Promise<ClosedAdminGrant[]> {
  return rosterRead({}, async (tx) =>
    (await tx`
      SELECT g.grant_id::text AS grant_id, g.role_key FROM idt.authz_grant g
       WHERE g.subject_person_id = ${personId}::uuid AND g.grant_kind = 'role' AND g.role_key = ANY(${[...CUSTOMER_ADMIN_ROLES]}::text[])
         AND g.resource_id IS NULL AND NOT (g.state IN ('scheduled', 'active') AND (g.valid_until IS NULL OR g.valid_until > now()))`) as unknown as ClosedAdminGrant[],
  )
}

/**
 * A revoke of an admin grant that is closed already: an earlier call took it back and its projection failed, or its answer was lost. The kernel is not
 * asked (nothing is left to write), so the app asks for the fresh login itself. The realm roles are projected again in every case: the projection
 * follows the live grants and is safe to repeat. The sessions of a customer admin are ended too while the entries of this grant do not show a
 * revocation that ran through (the earlier call may have removed the realm role and failed only at that step), unless the person holds the same role
 * again: then the role is wanted and the sessions carry it rightly.
 */
async function repeatAdminRevoke(e: Entered, grant: GrantRow, scopeId: string): Promise<Response> {
  if (!freshLogin(e)) return stepUpRequired()
  const customerRole = CUSTOMER_ADMIN_ROLES.includes(grant.key)
  const heldAgain = customerRole && (await holdsCustomerRole(grant.personId, grant.key))
  const owed = !heldAgain && (await lastRevocationResult(grant.grantId)) !== 'ok'
  const projected = await projectAfterAdminChange(grant.personId, { endSessions: owed && customerRole })
  const warnings: Warning[] = [...(projected.warnings ?? [])]
  // a repeat that had nothing to make up is no act of its own
  if (owed || projected.result !== undefined) {
    const written = await audit({ actor: e.actor, field: 'admin.revoke', scopeId, parts: [grant.grantId, grant.personId, grant.key], result: projected.result ?? 'ok' })
    if (!written) warnings.push({ code: 'audit_failed' })
  }
  const answer = await grantOutOf(
    { grantId: grant.grantId, subjectPersonId: grant.personId, grantKind: grant.kind, key: grant.key, source: grant.source, state: grant.state, validFrom: grant.validFrom, validUntil: grant.validUntil },
    grant.appUnitId,
  )
  return success({ ...answer.grant, alreadyClosed: true }, [...warnings, ...answer.warnings])
}

const revokeField = (kind: 'role' | 'capability', key: string): string => (kind === 'role' ? (isAdminRole(key) ? 'admin.revoke' : 'role.revoke') : 'right.revoke')

/** kernel org_unit id -> app id of the committee */
async function committeeIds(): Promise<Map<string, string>> {
  const rows = await rosterRead({}, async (tx) => (await tx`SELECT org_unit_id::text AS org_unit_id, coalesce(app_unit_id, org_unit_id)::text AS app_unit_id FROM idt.org_unit`) as unknown as { org_unit_id: string; app_unit_id: string }[])
  return new Map(rows.map((r) => [r.org_unit_id, r.app_unit_id]))
}

const revokeAllSchema = z.object({ handle: z.string().min(1).max(255) }).strict()

/**
 * Takes back EVERY open grant of a person that is not derived from the roster (one step-up window). The kernel judges each grant; derived grants stay and are
 * named in the answer. The caller must hold `idt.grant.manage` somewhere; the kernel's own check is per grant and unit-aware.
 */
export async function revokeAllFlow(e: Entered, raw: Record<string, unknown>): Promise<Response> {
  const reach = await reachFor(e.user, 'idt.grant.manage')
  const scopeId = await customerScopeId()
  const parsed = revokeAllSchema.safeParse(raw)
  if (!reach.customerWide && reach.units.length === 0) return refuse(e, 'right.revoke', { code: 'forbidden', scopeId }, [], parsed.success)
  if (!parsed.success) return failure('bad_request', 400)
  const target = await personByHandle(parsed.data.handle)
  if (target === null) return appRefusal(e, 'right.revoke', 'unknown_subject', 422, scopeId, ['all'])
  // the committees of the model, read before the write: each closed grant is recorded in the scope of its committee
  const committees = await committeeIds()
  // the logouts earlier calls still owe, by grant, asked before this one writes. Only a customer-wide caller closes the grants that have a realm role
  const owed: ClosedAdminGrant[] = []
  if (reach.customerWide) for (const g of await closedCustomerAdminGrants(target.personId)) if ((await lastRevocationResult(g.grant_id)) !== 'ok') owed.push(g)
  const out = await commit<{ closed: GrantView[]; remaining: number }>({
    actor: e.actor,
    field: 'right.revoke',
    scopeId,
    refusedParts: [target.personId, 'all'],
    write: async (_kw, rights) => {
      const r = await rights().revokeAllAuthzGrants(target.personId)
      return { closed: r.grants, remaining: r.remainingDerived.length }
    },
    // an admin grant may have been among them: the realm roles follow whatever was closed
    // and a logout still owed is made up, whether or not this call closed anything
    after: () => projectAfterAdminChange(target.personId, { endSessions: owed.length > 0 }),
    onUnknown: () => projectAfterAdminChange(target.personId),
    parts: (v) => [target.personId, 'all', String(v.closed.length)],
    // one entry per closed grant, under the field a single revoke of it takes; when nothing was open, the one entry that says so
    entries: (v) => [
      ...(v.closed.length === 0
        ? [{ scopeId, parts: [target.personId, 'all', '0'] }]
        : v.closed.map((g) => ({
            field: revokeField(g.grantKind, g.key),
            scopeId: (g.resourceKind === 'org_unit' && g.resourceId !== null ? committees.get(g.resourceId) : undefined) ?? scopeId,
            parts: [g.grantId, target.personId, g.key],
          }))),
      // a logout made up for an earlier revoke: on record for that grant, so that it is not taken to be owed again
      ...owed.map((g) => ({ field: 'admin.revoke', scopeId, parts: [g.grant_id, target.personId, g.role_key] })),
    ],
  })
  if (!out.ok) return out.response
  return success({ closed: out.value.closed.length, remainingDerived: out.value.remaining }, out.warnings)
}

// ---- after an admin grant or revoke ----------------------------------------------------------------------------------------

/**
 * The realm roles of the person follow the grant (roster/realm-projection.ts), OUTSIDE any transaction. A `sessions_not_ended` is tried once more with
 * `endSessions: true`; what still fails is reported (a warning, the audit result `projection_failed`) and the grant STAYS: a grant that was written is
 * never answered "failed". The next call of the projection (any admin change of that person) retries the roles. It ends the sessions only when it removes
 * a role or is asked to (`endSessions`): a repeat of a revoke asks.
 */
export async function projectAfterAdminChange(personId: string, opts: { endSessions?: boolean } = {}): Promise<{ result?: string; warnings?: Warning[] }> {
  const run = (endSessions: boolean) => portDeps.project(personId, { ...portDeps.projection, ...(endSessions ? { endSessions: true } : {}) })
  let detail: string | null = null
  try {
    await run(opts.endSessions === true)
  } catch (err) {
    const code = err instanceof ProjectionError ? err.code : 'keycloak_failed'
    if (code === 'sessions_not_ended') {
      try {
        await run(true)
      } catch (again) {
        detail = again instanceof ProjectionError ? again.code : 'keycloak_failed'
      }
    } else detail = code
  }
  if (detail === null) return {}
  reportRosterWarning({ code: 'projection_failed', detail, personId })
  return { result: 'projection_failed', warnings: [{ code: 'projection_failed', detail }] }
}
