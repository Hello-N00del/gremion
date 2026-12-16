// services/kernel-api/src/authz/grants.ts — the grant service (brief s.5.4).
// Every operation is ONE transaction: authorise the granter, verify, write,
// enqueue the event. A refusal throws GrantError before any write, so a
// refused request leaves 0 rows.
//
// Granter union {person | operator}:
//  - person: a customer administrator inside their OWN tenant (R29-I7). The
//    RLS context is the request's resolved customer, so a subject or body of
//    another customer is simply not found (0 rows). granter_kind='person',
//    granted_by = the verified token subject's person, source='customer_admin'.
//    TRD-091: the role the request names (granterRole) must be a role the
//    granter VERIFIABLY holds (a live role grant read here, never trusted from
//    the body) and the PDP must allow idt.grant.manage in the body.
//    TRD-090: a privileged grant needs a fresh step-up in the claims.
//  - operator: granter_kind='operator', source='control_panel'. No HTTP caller
//    at P1 (lane note C4): exercised through the service layer only.
// A self-grant is always refused (FLOW-IDN-003 self-escalation).
import { capabilityDef, CUSTOMER_ADMIN_ROLE_KEYS, isPrivilegedCapability, isPrivilegedRole, ROSTER_ROLE_KEYS, roleDef, roleIncludes } from './catalogue.ts'
import { GrantError } from './errors.ts'
import { emitGrantEvent, type GrantRow } from './events.ts'
import { customerWideGrantRoles, decideInTx, type EnabledModules } from './pdp.ts'
import { checkStepUp } from './stepup.ts'
import { assertUuid, inCustomerTx, UUID, type Sql } from './tx.ts'
import { uuidv7 } from './uuid.ts'

export type Granter = { kind: 'person'; claims: Record<string, unknown> } | { kind: 'operator'; operatorId: string }

export interface GrantDeps {
  enabledModules: EnabledModules
  /** seconds since epoch; tests inject it, production uses the wall clock */
  nowSeconds?: () => number
}

export interface IssueRequest {
  bodyId: string
  subjectPersonId: string
  grantKind: 'role' | 'capability'
  key: string
  /** the role the granter says they act under (TRD-091); person granters only */
  granterRole?: string
  resource?: { kind: string; id: string }
  validFrom?: string
  validUntil?: string | null
  /** 'meeting_role' etc. are system sources; HTTP callers get customer_admin / control_panel only */
  source?: 'customer_admin' | 'control_panel' | 'meeting_role'
}

const now = (d: GrantDeps) => (d.nowSeconds ?? (() => Math.floor(Date.now() / 1000)))()

interface Actor {
  kind: 'person' | 'operator'
  id: string
}

async function personBySub(tx: Sql, claims: Record<string, unknown>): Promise<string> {
  const sub = claims.sub
  if (typeof sub !== 'string' || !sub) throw new GrantError('forbidden', 'the token carries no subject')
  const rows = await tx<{ person_id: string }[]>`SELECT person_id::text FROM idt.person WHERE idp_subject = ${sub} AND account_state = 'active'`
  const p = rows[0]
  if (!p) throw new GrantError('forbidden', 'the token subject is not an active person of this customer')
  return p.person_id
}

function requireStepUp(g: Granter, deps: GrantDeps): void {
  if (g.kind !== 'person') return
  const v = checkStepUp(g.claims, now(deps))
  if (!v.ok) throw new GrantError('insufficient_user_authentication', `a fresh step-up is required (${v.reason})`)
}

/** A resource a grant is restricted to (a committee, a meeting): the unit-aware part of the authority question. */
interface Resource {
  kind: string
  id: string
}

/**
 * The granter must be allowed to administer grants in this body, and for a grant that names a resource (a committee) in that
 * committee: the PDP's body form decides idt.grant.manage, where a standing grant of the body matches every committee and a grant
 * restricted to one committee matches that committee only. Operators always are. A person who holds the right only for OTHER
 * committees of this body (a committee admin) is refused with unit_scope, so the caller learns the reach is the problem; a person
 * with no authority in the body at all is refused with forbidden, as before.
 */
async function authoriseManager(tx: Sql, deps: GrantDeps, customerId: string, granter: Granter, bodyId: string, resource?: Resource | null): Promise<Actor> {
  if (granter.kind === 'operator') {
    assertUuid(granter.operatorId, 'operatorId')
    return { kind: 'operator', id: granter.operatorId }
  }
  const personId = await personBySub(tx, granter.claims)
  await requireManager(tx, deps, customerId, personId, bodyId, resource)
  return { kind: 'person', id: personId }
}

async function requireManager(tx: Sql, deps: GrantDeps, customerId: string, personId: string, bodyId: string, resource?: Resource | null): Promise<void> {
  const d = await decideInTx(tx, deps.enabledModules, { customerId, subject: { personId }, bodyId, capability: 'idt.grant.manage', ...(resource ? { resource } : {}) })
  if (d.allow) return
  // a customer-level role held in the verwaltung administers grants in every body of this customer (decision 2026-10-22)
  const wide = d.reason === 'no_grant' ? await customerWideGrantRoles(tx, personId) : []
  if (wide.length > 0) return
  if (d.reason === 'no_grant' && (await holdsCommitteeManage(tx, personId, bodyId))) throw new GrantError('unit_scope', 'the granter administers other committees of this body, not this one')
  throw new GrantError('forbidden', `granting is not allowed in this body (${d.reason})`)
}

/** Does the person hold idt.grant.manage in this body through a live grant that is restricted to one committee (a committee admin)? */
async function holdsCommitteeManage(tx: Sql, personId: string, bodyId: string): Promise<boolean> {
  const rows = await tx<{ n: number }[]>`
    SELECT count(*)::int AS n
      FROM idt.authz_grant g
      LEFT JOIN idt.role r ON r.role_key = g.role_key AND r.state = 'active'
     WHERE g.subject_person_id = ${personId}::uuid AND g.body_id = ${bodyId}::uuid AND g.resource_id IS NOT NULL
       AND g.state IN ('active', 'scheduled') AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())
       AND ((g.grant_kind = 'capability' AND g.capability_key = 'idt.grant.manage')
         OR (g.grant_kind = 'role' AND r.role_key IS NOT NULL AND 'idt.grant.manage' = ANY (r.capability_keys)))`
  return (rows[0]?.n ?? 0) > 0
}

/** A customer-defined role (a custom role, an office bundle) as the database holds it. */
interface RoleRow {
  scope_level: 'body' | 'customer'
  privileged: boolean
  owner_org_unit_id: string | null
  state: string
  origin: string
}
async function loadRoleRow(tx: Sql, key: string): Promise<RoleRow | null> {
  const rows = await tx<RoleRow[]>`SELECT scope_level, privileged, owner_org_unit_id::text, state, origin FROM idt.role WHERE role_key = ${key}`
  return rows[0] ?? null
}

/** TRD-091: the claimed role must be one the SERVER verifies the granter holds, live, in this body, or a customer-level role held in the verwaltung. A role grant that names a resource (held for one unit) is not a role the granter holds. */
async function verifyGranterRole(tx: Sql, personId: string, bodyId: string, granterRole: string | undefined, resource?: Resource | null): Promise<void> {
  if (!granterRole) throw new GrantError('bad_request', 'granterRole is required')
  if ((await customerWideGrantRoles(tx, personId)).includes(granterRole)) return
  // held for the whole body, or held for exactly the committee (resource) the grant is made for: a committee admin names the role they hold there
  const held = await tx<{ n: number }[]>`
    SELECT count(*)::int AS n FROM idt.authz_grant g
     WHERE g.subject_person_id = ${personId}::uuid AND g.body_id = ${bodyId}::uuid AND g.grant_kind = 'role' AND g.role_key = ${granterRole}
       AND (g.resource_id IS NULL OR (g.resource_kind = ${resource?.kind ?? null}::text AND g.resource_id = ${resource?.id ?? null}::uuid))
       AND g.state IN ('active', 'scheduled') AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())`
  if ((held[0]?.n ?? 0) === 0) throw new GrantError('granter_role_mismatch', 'the named granter role is not a role the granter holds in this body')
}

/** A refusal of the database's own guards (check_violation, the stable token first in the message) becomes the typed error; anything else passes through. */
function dbRefusal(e: unknown): unknown {
  const x = e as { code?: unknown; message?: unknown }
  if (x?.code !== '23514' || typeof x.message !== 'string') return e
  for (const token of ['statute_bound_refused', 'role_owner_scope', 'seat_bundle_invalid', 'last_council_admin'] as const) {
    if (new RegExp(`\\b${token}\\b`).test(x.message)) return new GrantError(token, x.message)
  }
  return new GrantError('constraint', x.message)
}

export async function issueGrant(sql: Sql, deps: GrantDeps, customerId: string, granter: Granter, req: IssueRequest): Promise<GrantRow> {
  assertUuid(req.bodyId, 'bodyId')
  assertUuid(req.subjectPersonId, 'subjectPersonId')
  if (req.grantKind !== 'role' && req.grantKind !== 'capability') throw new GrantError('bad_request', 'grantKind must be role or capability')
  if (typeof req.key !== 'string' || req.key.startsWith('platform.')) throw new GrantError('platform_level', 'platform-level roles and capabilities are never granted by a customer')
  const source = req.source ?? (granter.kind === 'operator' ? 'control_panel' : 'customer_admin')
  if (granter.kind === 'person' && source !== 'customer_admin') throw new GrantError('forbidden', 'a person grants with source customer_admin only')
  if (granter.kind === 'operator' && source !== 'control_panel' && source !== 'meeting_role') throw new GrantError('forbidden', 'an operator grants with source control_panel only')
  if (req.validUntil !== undefined && req.validUntil !== null && (typeof req.validUntil !== 'string' || Number.isNaN(Date.parse(req.validUntil)))) throw new GrantError('bad_request', 'validUntil is not a timestamp')
  if (req.resource !== undefined) {
    if (typeof req.resource.kind !== 'string' || req.resource.kind === '') throw new GrantError('bad_request', 'resource.kind is required')
    if (typeof req.resource.id !== 'string' || !UUID.test(req.resource.id)) throw new GrantError('bad_request', 'resource.id is not a uuid')
  }
  const validFromMs = req.validFrom ? Date.parse(req.validFrom) : now(deps) * 1000
  if (Number.isNaN(validFromMs)) throw new GrantError('bad_request', 'validFrom is not a timestamp')
  return inCustomerTx(sql, customerId, async (tx) => {
    // WHO: the actor, resolved from the token; an operator is exempt from the guardrails of a person
    let actor: Actor
    if (granter.kind === 'operator') {
      assertUuid(granter.operatorId, 'operatorId')
      actor = { kind: 'operator', id: granter.operatorId }
    } else {
      actor = { kind: 'person', id: await personBySub(tx, granter.claims) }
      // (1) nobody grants themselves anything: every grant kind, every source, before any other question
      if (actor.id === req.subjectPersonId) throw new GrantError('self_grant', 'a person never grants themselves')
    }
    // (2) WHAT: a catalogue key, or an active customer-defined role (a custom role, an office bundle) the database holds
    const vendorRole = req.grantKind === 'role' ? roleDef(req.key) : undefined
    const customerRole = req.grantKind === 'role' && !vendorRole ? await loadRoleRow(tx, req.key) : null
    if (req.grantKind === 'role' ? !vendorRole && !(customerRole && customerRole.origin === 'customer_defined' && customerRole.state === 'active') : !capabilityDef(req.key)) {
      throw new GrantError('unknown_key', `${req.grantKind} ${req.key} is not in the catalogue`)
    }
    const privileged = req.grantKind === 'role' ? (vendorRole ? isPrivilegedRole(req.key) : customerRole!.privileged) : isPrivilegedCapability(req.key)
    // (3) the roster facts and the roster's own roles are never granted by hand (the database guard is the second line)
    if (req.grantKind === 'capability' && capabilityDef(req.key)!.statuteBound) throw new GrantError('statute_bound_refused', `${req.key} is a fact of the roster, never granted`)
    if (req.grantKind === 'role' && source === 'customer_admin' && ROSTER_ROLE_KEYS.has(req.key)) throw new GrantError('statute_bound_refused', `role ${req.key} comes from the roster only`)
    // (5) customer-wide administrator roles need a customer-wide administrator
    if (actor.kind === 'person' && req.grantKind === 'role' && CUSTOMER_ADMIN_ROLE_KEYS.has(req.key) && (await customerWideGrantRoles(tx, actor.id)).length === 0) {
      throw new GrantError('admin_reach', `role ${req.key} is granted by a customer-wide administrator only`)
    }
    // a grant for a committee names a committee of THIS body (the unit proof of decideInOrgUnit): without it a standing grant of the body
    // would match a committee of another body, and the grant would mean nothing but confuse every reader
    if (req.resource?.kind === 'org_unit') {
      const inBody = await tx`SELECT 1 FROM idt.org_unit WHERE org_unit_id = ${req.resource.id}::uuid AND body_id = ${req.bodyId}::uuid`
      if (inBody.length === 0) throw new GrantError('unit_scope', 'the committee does not belong to this body')
    }
    // (4) authority, unit-aware: idt.grant.manage in the committee the grant is for (a committee admin reaches their committee only), or customer-wide
    await authoriseManager(tx, deps, customerId, granter, req.bodyId, req.resource ?? null)
    if (actor.kind === 'person') {
      await verifyGranterRole(tx, actor.id, req.bodyId, req.granterRole, req.resource ?? null)
      // TRD-113/TRD-091: holding the role is not enough; it must include what is granted
      if (!roleIncludes(req.granterRole!, req.grantKind, req.key, undefined, customerRole ? { scopeLevel: customerRole.scope_level } : undefined)) {
        throw new GrantError('granter_role_mismatch', `the granter role does not include ${req.grantKind} ${req.key}`)
      }
    }
    if (privileged) requireStepUp(granter, deps)
    const person = await tx`SELECT 1 FROM idt.person WHERE person_id = ${req.subjectPersonId}::uuid AND account_state = 'active'`
    if (person.length === 0) throw new GrantError('unknown_subject', 'no such person in this customer')
    const body = await tx<{ kind_key: string }[]>`SELECT kind_key FROM idt.body WHERE body_id = ${req.bodyId}::uuid`
    if (body.length === 0) throw new GrantError('unknown_body', 'no such body in this customer')
    if (req.grantKind === 'capability') {
      const def = capabilityDef(req.key)!
      // the role_scope rule below, for capabilities (a person granter only: an operator names no role): the capability
      // must be carried by a role the granter may grant at THIS body's scope (the verwaltung confers customer-level authority)
      const inVerwaltung = body[0]!.kind_key === 'verwaltung'
      if (actor.kind === 'person' && !roleIncludes(req.granterRole!, 'capability', req.key, inVerwaltung ? 'customer' : 'body')) {
        throw new GrantError('granter_role_mismatch', `the granter role may not grant capability ${req.key} in ${inVerwaltung ? 'the verwaltung' : 'this body'} (role scope)`)
      }
      if (def.moduleKey !== null && !(await deps.enabledModules(customerId)).has(def.moduleKey)) {
        throw new GrantError('module_not_enabled', `module ${def.moduleKey} is not enabled for this customer`)
      }
    } else {
      const scope = vendorRole ? vendorRole.scopeLevel : customerRole!.scope_level
      const inVerwaltung = body[0]!.kind_key === 'verwaltung'
      if (scope === 'customer' && !inVerwaltung) throw new GrantError('role_scope', 'customer-level roles are granted in the verwaltung body only')
      if (scope === 'body' && inVerwaltung) throw new GrantError('role_scope', 'body-level roles are granted outside the verwaltung only')
      // a role owned by one committee is held for that committee only (the database guard is the second line)
      if (customerRole?.owner_org_unit_id && (req.resource?.kind !== 'org_unit' || req.resource.id !== customerRole.owner_org_unit_id)) {
        throw new GrantError('role_owner_scope', `role ${req.key} is held for its own committee only`)
      }
    }
    const live = await tx`SELECT 1 FROM idt.${tx.unsafe(req.grantKind === 'role' ? 'role' : 'capability')} WHERE ${tx.unsafe(req.grantKind === 'role' ? 'role_key' : 'capability_key')} = ${req.key} AND ${tx.unsafe(req.grantKind === 'role' ? "state = 'active'" : "state = 'available'")}`
    if (live.length === 0) throw new GrantError('unknown_key', `${req.key} is not available in this customer (run authz sync)`)
    const state = validFromMs > now(deps) * 1000 ? 'scheduled' : 'active'
    const id = uuidv7()
    const kind = actor.kind
    let row: GrantRow
    try {
      const rows = await tx<GrantRow[]>`
        INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, role_key, capability_key, resource_kind, resource_id,
          valid_from, valid_until, granter_kind, granted_by, source, state, created_by_kind, created_by, updated_by_kind, updated_by)
        VALUES (${id}::uuid, ${customerId}::uuid, ${req.bodyId}::uuid, ${req.subjectPersonId}::uuid, ${req.grantKind},
          ${req.grantKind === 'role' ? req.key : null}, ${req.grantKind === 'capability' ? req.key : null},
          ${req.resource?.kind ?? null}, ${req.resource?.id ?? null}::uuid, ${new Date(validFromMs).toISOString()}::timestamptz, ${req.validUntil ?? null}::timestamptz,
          ${kind}, ${actor.id}::uuid, ${source}, ${state}, ${kind}, ${actor.id}::uuid, ${kind}, ${actor.id}::uuid)
        RETURNING grant_id::text, body_id::text, subject_person_id::text, grant_kind, role_key, capability_key, resource_kind, resource_id::text, valid_from, valid_until,
                  granter_kind, granted_by::text, source, state, revoked_at, revoke_reason, row_version`
      row = rows[0]!
    } catch (e) {
      throw dbRefusal(e)
    }
    await emitGrantEvent(tx, 'granted', row)
    return row
  })
}

const GRANT_COLS = `grant_id::text, body_id::text, subject_person_id::text, grant_kind, role_key, capability_key, resource_kind, resource_id::text, valid_from, valid_until,
                  granter_kind, granted_by::text, source, state, revoked_at, revoke_reason, row_version`

/** The sources whose grants the database writes from a roster row (migration 0008); they are closed by ending that row, never by hand. */
const DERIVED_SOURCES: ReadonlySet<string> = new Set(['membership_default', 'seat_tenure'])

/** A refusal of the database's own revoke guards (check_violation, the token first in the message) becomes the typed error; anything else passes through. */
function revokeRefusal(e: unknown): unknown {
  const x = e as { code?: unknown; message?: unknown }
  if (x?.code !== '23514' || typeof x.message !== 'string') return e
  if (/\bderived_grant_manual_revoke\b/.test(x.message)) return new GrantError('derived_grant', 'a derived grant follows its membership or tenure; end that instead')
  if (/\blast_council_admin\b/.test(x.message)) return new GrantError('last_council_admin', 'the last council admin of the customer cannot be revoked')
  return e
}

async function closeRows(tx: Sql, ids: string[], revoker: Actor | null, reason: string): Promise<GrantRow[]> {
  if (ids.length === 0) return []
  const kind = revoker?.kind ?? 'system'
  const by = revoker?.id ?? null
  try {
    return await tx.unsafe<GrantRow[]>(
      `UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoked_by_kind = $2, revoked_by = $3::uuid, revoke_reason = $4,
              updated_by_kind = $2, updated_by = $3::uuid
        WHERE grant_id = ANY ($1::uuid[]) AND state IN ('scheduled', 'active') RETURNING ${GRANT_COLS}`,
      [ids, kind, by, reason] as never[],
    )
  } catch (e) {
    throw revokeRefusal(e)
  }
}

/**
 * TRD-113 on the revoke side: a person revokes a grant only when a role they verifiably hold (live, in the
 * grant's body, or a customer-level role held in the verwaltung) includes what the grant carries, the same
 * rule issueGrant applies with the named granterRole. A capability grant is checked at the grant body's scope
 * (the verwaltung confers customer-level authority), as issueGrant does. Operators are exempt (control-panel authority).
 */
async function assertRevokeIncluded(tx: Sql, actor: Actor, bodyId: string, g: { role_key: string | null; capability_key: string | null; resource_kind: string | null; resource_id: string | null }): Promise<void> {
  if (actor.kind !== 'person') return
  // a customer-defined role (a custom role, an office bundle) is read from the database: the vendor catalogue does not know it
  const customerRole = g.role_key && !roleDef(g.role_key) ? await loadRoleRow(tx, g.role_key) : null
  const held = await tx<{ role_key: string }[]>`
    SELECT DISTINCT g.role_key FROM idt.authz_grant g
     WHERE g.subject_person_id = ${actor.id}::uuid AND g.body_id = ${bodyId}::uuid AND g.grant_kind = 'role'
       AND (g.resource_id IS NULL OR (g.resource_kind = ${g.resource_kind}::text AND g.resource_id = ${g.resource_id}::uuid))
       AND g.state IN ('active', 'scheduled') AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())`
  const roles = [...new Set([...held.map((h) => h.role_key), ...(await customerWideGrantRoles(tx, actor.id))])]
  const kind = g.role_key ? 'role' : 'capability'
  const key = (g.role_key ?? g.capability_key)!
  let scope: 'body' | 'customer' | undefined
  if (kind === 'capability') {
    const body = await tx<{ kind_key: string }[]>`SELECT kind_key FROM idt.body WHERE body_id = ${bodyId}::uuid`
    if (body.length === 0) throw new GrantError('unknown_body', 'no such body in this customer')
    scope = body[0]!.kind_key === 'verwaltung' ? 'customer' : 'body'
  }
  // A role that grants everything closes any capability grant, whatever key it names: an operator or system source can leave a
  // capability no vendor role carries (a right the catalogue added after the row was written, fin.budget.edit, or a statute key that
  // catalogue 1.2.0 took out of every bundle), and it must not survive a council_admin's revoke (or block revoke-all). A statute key
  // can no longer be issued by anyone, so no role "includes" it: a grant that still names one is closed by whoever has the authority
  // over its body (checked by the caller); closing it only removes a right that is inert in the decision point.
  const includes = (r: string) => {
    const reach = roleDef(r)?.grants
    if (kind === 'capability' && (reach === 'all' || (capabilityDef(key)?.statuteBound === true && reach === 'body'))) return true
    return roleIncludes(r, kind, key, scope, customerRole ? { scopeLevel: customerRole.scope_level } : undefined)
  }
  if (!roles.some(includes)) throw new GrantError('granter_role_mismatch', `no role the revoker holds includes ${kind} ${key}${scope ? ` at ${scope} scope` : ''}`)
}

export async function revokeGrant(sql: Sql, deps: GrantDeps, customerId: string, revoker: Granter, grantId: string): Promise<GrantRow> {
  assertUuid(grantId, 'grantId')
  return inCustomerTx(sql, customerId, async (tx) => {
    const cur = await tx<{ body_id: string; role_key: string | null; capability_key: string | null; state: string; source: string; resource_kind: string | null; resource_id: string | null }[]>`
      SELECT body_id::text, role_key, capability_key, state, source, resource_kind, resource_id::text FROM idt.authz_grant WHERE grant_id = ${grantId}::uuid`
    const g = cur[0]
    if (!g) throw new GrantError('not_open', 'no such grant in this customer')
    const who = await authoriseManager(tx, deps, customerId, revoker, g.body_id, g.resource_id ? { kind: g.resource_kind!, id: g.resource_id } : null)
    await assertRevokeIncluded(tx, who, g.body_id, g)
    // a customer-defined role is privileged as its row says; the vendor catalogue knows the built-in roles only
    const customerRole = g.role_key && !roleDef(g.role_key) ? await loadRoleRow(tx, g.role_key) : null
    const privileged = g.role_key ? (customerRole ? customerRole.privileged : isPrivilegedRole(g.role_key)) : g.capability_key ? isPrivilegedCapability(g.capability_key) : false
    if (privileged) requireStepUp(revoker, deps)
    // after the authority checks, so a caller without authority learns nothing of the grant's origin
    if (DERIVED_SOURCES.has(g.source) && (g.state === 'scheduled' || g.state === 'active')) {
      throw new GrantError('derived_grant', 'a derived grant follows its membership or tenure; end that instead')
    }
    const rows = await closeRows(tx, [grantId], who, 'manual')
    const row = rows[0]
    if (!row) throw new GrantError('not_open', 'the grant is already closed')
    await emitGrantEvent(tx, 'revoked', row)
    return row
  })
}

/**
 * Does this person hold grant authority anywhere (a customer-level role in the verwaltung, or idt.grant.manage in a body where they hold a
 * live role)? revokeAllForPerson asks this BEFORE it looks at the target, so a caller with no authority gets the same refusal whether or not
 * the target has any open grant (no existence oracle).
 */
async function holdsAnyManageAuthority(tx: Sql, personId: string): Promise<boolean> {
  if ((await customerWideGrantRoles(tx, personId)).length > 0) return true
  // any live grant that carries idt.grant.manage, for a body or for one committee of it (a committee admin): the per-grant authority is checked below
  const rows = await tx<{ n: number }[]>`
    SELECT count(*)::int AS n
      FROM idt.authz_grant g
      LEFT JOIN idt.role r ON r.role_key = g.role_key AND r.state = 'active'
     WHERE g.subject_person_id = ${personId}::uuid AND g.state IN ('active', 'scheduled') AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())
       AND ((g.grant_kind = 'capability' AND g.capability_key = 'idt.grant.manage')
         OR (g.grant_kind = 'role' AND r.role_key IS NOT NULL AND 'idt.grant.manage' = ANY (r.capability_keys)
             AND (r.scope_level = 'body' OR EXISTS (SELECT 1 FROM idt.body b WHERE b.body_id = g.body_id AND b.kind_key = 'verwaltung'))))`
  return (rows[0]?.n ?? 0) > 0
}

/** An open derived grant with the roster row it follows: the membership or the tenure, and the role it confers. */
export interface DerivedGrantRow extends GrantRow {
  origin_membership_id: string | null
  origin_tenure_id: string | null
}

export interface RevokeAllResult {
  /** the open grants that were closed, one revoked event each */
  closed: GrantRow[]
  /**
   * Open derived grants (membership_default, seat_tenure) that were left open: they follow their membership or tenure, each with its
   * origin (membership or tenure id) and role. Only those in bodies the revoker has grant authority over are listed.
   */
  remainingDerived: DerivedGrantRow[]
}

/**
 * PRD-IDN-002: close every open grant of a person that is NOT derived from the roster, in one step-up window; one revoked event per
 * closed grant. A derived grant (membership_default, seat_tenure) is left open and is never part of `closed`: it ends with its
 * membership or tenure. The call does not fail because of it; the caller learns that some remain through `remainingDerived`.
 * Authority, role inclusion and the last-council-admin rule apply to every grant that is closed.
 */
export async function revokeAllForPerson(sql: Sql, deps: GrantDeps, customerId: string, revoker: Granter, personId: string): Promise<RevokeAllResult> {
  assertUuid(personId, 'personId')
  requireStepUp(revoker, deps)
  return inCustomerTx(sql, customerId, async (tx) => {
    // authority first, before the target is read: no grant authority anywhere -> the same 403 for every target
    let who: Actor
    if (revoker.kind === 'operator') {
      assertUuid(revoker.operatorId, 'operatorId')
      who = { kind: 'operator', id: revoker.operatorId }
    } else {
      who = { kind: 'person', id: await personBySub(tx, revoker.claims) }
      if (!(await holdsAnyManageAuthority(tx, who.id))) throw new GrantError('forbidden', 'granting is not allowed for this person')
    }
    const open = await tx.unsafe<DerivedGrantRow[]>(
      `SELECT ${GRANT_COLS}, origin_membership_id::text, origin_tenure_id::text FROM idt.authz_grant WHERE subject_person_id = $1::uuid AND state IN ('scheduled', 'active') ORDER BY grant_id`,
      [personId] as never[],
    )
    const derived = open.filter((o) => DERIVED_SOURCES.has(o.source))
    const closable = open.filter((o) => !DERIVED_SOURCES.has(o.source))
    // the authority is unit-aware: a grant restricted to a committee is judged for that committee
    const pairs = new Map(closable.map((o) => [`${o.body_id}|${o.resource_kind ?? ''}|${o.resource_id ?? ''}`, o]))
    for (const o of pairs.values()) await authoriseManager(tx, deps, customerId, revoker, o.body_id, o.resource_id ? { kind: o.resource_kind!, id: o.resource_id } : null)
    // TRD-113: one grant the revoker's roles do not include refuses the whole call (nothing is closed)
    for (const o of closable) await assertRevokeIncluded(tx, who, o.body_id, o)
    // a derived grant is reported only where the revoker has authority: the count is no oracle for other bodies
    const reportable = new Set<string>()
    const keyOf = (o: DerivedGrantRow) => `${o.body_id}|${o.resource_kind ?? ''}|${o.resource_id ?? ''}`
    for (const o of new Map(derived.map((d) => [keyOf(d), d])).values()) {
      try {
        await authoriseManager(tx, deps, customerId, revoker, o.body_id, o.resource_id ? { kind: o.resource_kind!, id: o.resource_id } : null)
        reportable.add(keyOf(o))
      } catch (e) {
        if (!(e instanceof GrantError && (e.code === 'forbidden' || e.code === 'unit_scope'))) throw e
      }
    }
    const closed = await closeRows(tx, closable.map((o) => o.grant_id), who, 'manual')
    for (const r of closed) await emitGrantEvent(tx, 'revoked', r)
    return { closed, remainingDerived: derived.filter((o) => reportable.has(keyOf(o))) }
  })
}

/** May this person read the grants of `bodyId`? PDP idt.grant.read in the body, or a customer-level role held in the verwaltung (decision 2026-10-22, same authority as granting). */
export async function mayReadGrants(sql: Sql, deps: GrantDeps, customerId: string, claims: Record<string, unknown>, bodyId: string): Promise<{ allow: boolean; reason: string }> {
  return inCustomerTx(sql, customerId, async (tx) => {
    const personId = await personBySub(tx, claims)
    const d = await decideInTx(tx, deps.enabledModules, { customerId, subject: { personId }, bodyId, capability: 'idt.grant.read' })
    if (d.allow) return { allow: true, reason: d.reason }
    if (d.reason === 'no_grant' && (await customerWideGrantRoles(tx, personId)).length > 0) return { allow: true, reason: 'customer_wide' }
    return { allow: false, reason: d.reason }
  })
}

export async function listGrants(sql: Sql, customerId: string, filter: { bodyId?: string; personId?: string } = {}): Promise<GrantRow[]> {
  return inCustomerTx(sql, customerId, (tx) =>
    tx.unsafe<GrantRow[]>(
      `SELECT ${GRANT_COLS} FROM idt.authz_grant WHERE ($1::uuid IS NULL OR body_id = $1::uuid) AND ($2::uuid IS NULL OR subject_person_id = $2::uuid) ORDER BY grant_id`,
      [filter.bodyId ?? null, filter.personId ?? null] as never[],
    ),
  )
}

