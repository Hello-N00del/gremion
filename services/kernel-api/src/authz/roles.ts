// services/kernel-api/src/authz/roles.ts — the role domain (usermgmt U4): customer-defined roles, the bundles of rights a council
// builds from the catalogue, and the office bundles a seat confers. Three operations, each ONE transaction under the customer's
// RLS context (a refusal writes nothing):
//   createRole  mints cr_<12 hex> (an office bundle ofc_<12 hex> through createRoleInTx, with the seat in U8);
//   updateRole  labels and rights; the owner and the scope never change; the vendor roles are immutable;
//   retireRole  state retired, effective at once (the PDP reads the role row), history kept.
//
// The rules (the plan's guardrails; the database carries the same statute-bound and owner rules as its second line):
//  - AUTHORITY is the right idt.role.manage, decided by the PDP's scope form: in the unit a unit role is owned by (a committee
//    admin reaches their committee only), customer-wide for a role with no unit (a customer-wide administrator only). A person
//    who manages roles elsewhere but not here is refused with unit_scope, a person who manages none with forbidden.
//  - A bundle never holds a statute-bound right (statute_bound_refused: they are roster facts). A right only a customer-wide
//    administrator may put into a bundle (fin.*, the retained readers) is refused otherwise with admin_reach. A privileged right in
//    a bundle needs a fresh step-up. Admins only manage: the actor need not hold the rights they put into a bundle.
//  - SELF-GRANT through a bundle edit: adding rights to a role the actor holds live right now (by a grant, or by a tenure through
//    the office bundle's derived grant) is refused with self_grant; removing rights is allowed.
//  - IN USE: a role that a seat confers (any seat, with or without a live tenure) or that a group names as what its ordinary members
//    may do cannot be retired, and cannot become privileged while a group names it (role_in_use): the roster trigger accepts only a
//    role that is not privileged and carries no privileged right.
import { randomBytes } from 'node:crypto'
import { capabilityDef, isPrivilegedCapability, roleDef } from './catalogue.ts'
import { GrantError } from './errors.ts'
import { customerWideGrantRoles, decideScopedInTx, type EnabledModules } from './pdp.ts'
import { checkStepUp } from './stepup.ts'
import { inCustomerTx, UUID, type Sql } from './tx.ts'

export interface RoleDeps {
  enabledModules: EnabledModules
  nowSeconds?: () => number
}

export type RoleActor = { kind: 'person'; claims: Record<string, unknown> }

export interface RoleView {
  roleKey: string
  labelDe: string
  labelEn: string
  scopeLevel: 'body' | 'customer'
  privileged: boolean
  capabilityKeys: string[]
  origin: 'vendor_default' | 'customer_defined'
  state: 'active' | 'retired'
  ownerOrgUnitId: string | null
  rowVersion: number
}

export interface CreateRoleInput {
  /** The committee that owns the role; absent = a customer-wide role (a customer-wide administrator only). */
  unitId?: string
  labelDe: string
  labelEn: string
  capabilityKeys: readonly string[]
}

export interface UpdateRoleInput {
  labelDe?: string
  labelEn?: string
  capabilityKeys?: readonly string[]
}

const now = (d: RoleDeps) => (d.nowSeconds ?? (() => Math.floor(Date.now() / 1000)))()

interface RoleRow {
  role_key: string
  label_de: string
  label_en: string
  scope_level: 'body' | 'customer'
  privileged: boolean
  capability_keys: string[]
  origin: 'vendor_default' | 'customer_defined'
  state: 'active' | 'retired'
  owner_org_unit_id: string | null
  row_version: string | number
}
const COLS = 'role_key, label_de, label_en, scope_level, privileged, capability_keys, origin, state, owner_org_unit_id::text, row_version'

const view = (r: RoleRow): RoleView => ({
  roleKey: r.role_key,
  labelDe: r.label_de,
  labelEn: r.label_en,
  scopeLevel: r.scope_level,
  privileged: r.privileged,
  capabilityKeys: [...r.capability_keys],
  origin: r.origin,
  state: r.state,
  ownerOrgUnitId: r.owner_org_unit_id,
  rowVersion: Number(r.row_version),
})

async function personBySub(tx: Sql, claims: Record<string, unknown>): Promise<string> {
  const sub = claims.sub
  if (typeof sub !== 'string' || !sub) throw new GrantError('forbidden', 'the token carries no subject')
  const rows = await tx<{ person_id: string }[]>`SELECT person_id::text FROM idt.person WHERE idp_subject = ${sub} AND account_state = 'active'`
  if (!rows[0]) throw new GrantError('forbidden', 'the token subject is not an active person of this customer')
  return rows[0].person_id
}

function requireStepUp(claims: Record<string, unknown>, deps: RoleDeps): void {
  const v = checkStepUp(claims, now(deps))
  if (!v.ok) throw new GrantError('insufficient_user_authentication', `a fresh step-up is required (${v.reason})`)
}

/** Does the person hold the right through any live grant, anywhere (a committee admin of another committee, a body admin of another body)? */
async function holdsRoleManageAnywhere(tx: Sql, personId: string): Promise<boolean> {
  const rows = await tx<{ n: number }[]>`
    SELECT count(*)::int AS n
      FROM idt.authz_grant g
      LEFT JOIN idt.role r ON r.role_key = g.role_key AND r.state = 'active'
     WHERE g.subject_person_id = ${personId}::uuid AND g.state IN ('active', 'scheduled') AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())
       AND ((g.grant_kind = 'capability' AND g.capability_key = 'idt.role.manage')
         OR (g.grant_kind = 'role' AND r.role_key IS NOT NULL AND 'idt.role.manage' = ANY (r.capability_keys)))`
  return (rows[0]?.n ?? 0) > 0
}

/** idt.role.manage in the owning committee, or customer-wide for a role with no owner. */
async function requireRoleAuthority(tx: Sql, deps: RoleDeps, customerId: string, personId: string, owner: string | null): Promise<void> {
  const d = await decideScopedInTx(tx, deps.enabledModules, { customerId, subject: { personId }, capability: 'idt.role.manage', scope: owner === null ? 'customer' : { unit: owner } })
  if (d.allow) return
  if (await holdsRoleManageAnywhere(tx, personId)) {
    throw new GrantError('unit_scope', owner === null ? 'a customer-wide role is managed by a customer-wide administrator only' : 'the actor manages roles of other committees, not of this one')
  }
  throw new GrantError('forbidden', 'managing roles is not allowed for this person')
}

function checkLabels(labelDe: unknown, labelEn: unknown): void {
  for (const l of [labelDe, labelEn]) {
    if (typeof l !== 'string' || l.trim() === '' || l.length > 100) throw new GrantError('bad_request', 'a label is 1 to 100 characters')
  }
}

/** The keys of a bundle: catalogue rights, each once, none statute-bound. Returns the keys as a sorted copy. */
function checkBundleKeys(keys: unknown): string[] {
  if (!Array.isArray(keys) || keys.length > 200) throw new GrantError('bad_request', 'capabilityKeys is a list of at most 200 keys')
  const out = new Set<string>()
  for (const k of keys) {
    if (typeof k !== 'string') throw new GrantError('bad_request', 'a capability key is a string')
    const def = capabilityDef(k)
    if (!def) throw new GrantError('unknown_key', `${k} is not in the catalogue`)
    if (def.statuteBound) throw new GrantError('statute_bound_refused', `${k} is a fact of the roster, never part of a role`)
    out.add(k)
  }
  return [...out].sort()
}

/** Rights only a customer-wide administrator may add to a bundle (fin.*, the retained readers): the keys among `added` that need it. */
function customerOnlyAmong(added: readonly string[]): string[] {
  return added.filter((k) => capabilityDef(k)?.customerOnlyBundle)
}

async function isCustomerWideAdmin(tx: Sql, personId: string): Promise<boolean> {
  return (await customerWideGrantRoles(tx, personId)).length > 0
}

/**
 * The checks every bundle write shares: the added rights only. Customer-only rights need a customer-wide administrator (admin_reach), a
 * privileged right needs a fresh step-up (401), and the actor never adds rights to a role they hold themselves (self_grant).
 */
async function checkAddedRights(tx: Sql, deps: RoleDeps, actor: RoleActor, personId: string, roleKey: string | null, added: readonly string[]): Promise<void> {
  if (added.length === 0) return
  if (customerOnlyAmong(added).length > 0 && !(await isCustomerWideAdmin(tx, personId))) {
    throw new GrantError('admin_reach', `a customer-wide administrator puts ${customerOnlyAmong(added).join(', ')} into a bundle`)
  }
  if (roleKey !== null && (await holdsRoleLive(tx, personId, roleKey))) {
    throw new GrantError('self_grant', 'a person never adds rights to a role they hold themselves')
  }
  if (added.some((k) => isPrivilegedCapability(k))) requireStepUp(actor.claims, deps)
}

/** Does the person hold the role right now: a role grant, direct or derived (an office through its tenure)? */
async function holdsRoleLive(tx: Sql, personId: string, roleKey: string): Promise<boolean> {
  const rows = await tx<{ n: number }[]>`
    SELECT count(*)::int AS n FROM idt.authz_grant g
     WHERE g.subject_person_id = ${personId}::uuid AND g.grant_kind = 'role' AND g.role_key = ${roleKey}
       AND g.state IN ('active', 'scheduled') AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())`
  return (rows[0]?.n ?? 0) > 0
}

/**
 * Creates a customer-defined role inside the caller's transaction (the office bundle of a seat is created with the seat through this
 * function, key prefix ofc). The role is body-scoped and owned by the committee, or customer-scoped with no owner.
 */
export async function createRoleInTx(tx: Sql, deps: RoleDeps, customerId: string, actor: RoleActor, input: CreateRoleInput, keyPrefix: 'cr' | 'ofc' = 'cr'): Promise<RoleView> {
  checkLabels(input.labelDe, input.labelEn)
  const keys = checkBundleKeys(input.capabilityKeys)
  if (input.unitId !== undefined && (typeof input.unitId !== 'string' || !UUID.test(input.unitId))) throw new GrantError('bad_request', 'unitId is not a uuid')
  if (keyPrefix === 'ofc' && input.unitId === undefined) throw new GrantError('bad_request', 'an office bundle belongs to a committee')
  const personId = await personBySub(tx, actor.claims)
  const owner = input.unitId ?? null
  if (owner !== null) {
    const unit = await tx<{ org_unit_id: string }[]>`SELECT org_unit_id::text FROM idt.org_unit WHERE org_unit_id = ${owner}::uuid`
    if (!unit[0]) throw new GrantError('unknown_body', 'no such committee in this customer')
  }
  await requireRoleAuthority(tx, deps, customerId, personId, owner)
  await checkAddedRights(tx, deps, actor, personId, null, keys)
  const privileged = keys.some((k) => isPrivilegedCapability(k))
  const roleKey = `${keyPrefix}_${randomBytes(6).toString('hex')}`
  try {
    const rows = await tx<RoleRow[]>`
      INSERT INTO idt.role (role_key, customer_id, label_de, label_en, scope_level, privileged, capability_keys, owner_org_unit_id, origin, state, created_by_kind, created_by, updated_by_kind, updated_by)
      VALUES (${roleKey}, ${customerId}::uuid, ${input.labelDe.trim()}, ${input.labelEn.trim()}, ${owner === null ? 'customer' : 'body'}, ${privileged}, ${tx.array(keys)}::text[], ${owner}::uuid,
              'customer_defined', 'active', 'person', ${personId}::uuid, 'person', ${personId}::uuid)
      RETURNING ${tx.unsafe(COLS)}`
    return view(rows[0]!)
  } catch (e) {
    throw dbRefusal(e)
  }
}

export async function createRole(sql: Sql, deps: RoleDeps, customerId: string, actor: RoleActor, input: CreateRoleInput): Promise<RoleView> {
  return inCustomerTx(sql, customerId, (tx) => createRoleInTx(tx, deps, customerId, actor, input))
}

async function loadEditable(tx: Sql, roleKey: string): Promise<RoleRow> {
  if (typeof roleKey !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(roleKey)) throw new GrantError('bad_request', 'role key is malformed')
  const rows = await tx<RoleRow[]>`SELECT ${tx.unsafe(COLS)} FROM idt.role WHERE role_key = ${roleKey} FOR UPDATE`
  const r = rows[0]
  if (!r) throw new GrantError('unknown_key', `no role ${roleKey} in this customer`)
  // the vendor roles belong to the catalogue (the sync writes them); a customer never edits or retires one
  if (r.origin !== 'customer_defined' || roleDef(roleKey)) throw new GrantError('role_vendor_immutable', `${roleKey} is a built-in role`)
  return r
}

export async function updateRole(sql: Sql, deps: RoleDeps, customerId: string, actor: RoleActor, roleKey: string, input: UpdateRoleInput): Promise<RoleView> {
  return inCustomerTx(sql, customerId, async (tx) => {
    const personId = await personBySub(tx, actor.claims)
    const cur = await loadEditable(tx, roleKey)
    // the owner and the scope are fixed at creation: the input has no field for them, and the row is written without them
    await requireRoleAuthority(tx, deps, customerId, personId, cur.owner_org_unit_id)
    if (cur.state === 'retired') throw new GrantError('not_open', 'the role is retired')
    if (input.labelDe !== undefined || input.labelEn !== undefined) checkLabels(input.labelDe ?? cur.label_de, input.labelEn ?? cur.label_en)
    const keys = input.capabilityKeys === undefined ? [...cur.capability_keys].sort() : checkBundleKeys(input.capabilityKeys)
    const added = keys.filter((k) => !cur.capability_keys.includes(k))
    await checkAddedRights(tx, deps, actor, personId, cur.role_key, added)
    const privileged = keys.some((k) => isPrivilegedCapability(k))
    if (privileged && !cur.privileged) {
      // a group that names this role as what its ordinary members may do accepts a role that is not privileged only
      const used = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM idt.org_unit WHERE member_role_key = ${cur.role_key}`
      if ((used[0]?.n ?? 0) > 0) throw new GrantError('role_in_use', 'a group names this role as what its members may do; a privileged role cannot be that')
    }
    try {
      const rows = await tx<RoleRow[]>`
        UPDATE idt.role SET label_de = ${(input.labelDe ?? cur.label_de).trim()}, label_en = ${(input.labelEn ?? cur.label_en).trim()},
               privileged = ${privileged}, capability_keys = ${tx.array(keys)}::text[], updated_by_kind = 'person', updated_by = ${personId}::uuid
         WHERE role_key = ${cur.role_key}
         RETURNING ${tx.unsafe(COLS)}`
      return view(rows[0]!)
    } catch (e) {
      throw dbRefusal(e)
    }
  })
}

export async function retireRole(sql: Sql, deps: RoleDeps, customerId: string, actor: RoleActor, roleKey: string): Promise<RoleView> {
  return inCustomerTx(sql, customerId, async (tx) => {
    const personId = await personBySub(tx, actor.claims)
    const cur = await loadEditable(tx, roleKey)
    await requireRoleAuthority(tx, deps, customerId, personId, cur.owner_org_unit_id)
    if (cur.state === 'retired') throw new GrantError('not_open', 'the role is already retired')
    // an active seat that confers it (with a holder or not), a retired seat that still has a live holder, and any group that names it keep it in
    // use: end the tenures and retire the seat, or change the bundle of the seat or the group, first
    const seats = await tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM idt.seat s
       WHERE s.conferred_role_key = ${cur.role_key}
         AND (s.state = 'active' OR EXISTS (SELECT 1 FROM idt.tenure t WHERE t.seat_id = s.seat_id AND idt.is_live(t.starts_on, t.ended_on, t.ended_at)))`
    if ((seats[0]?.n ?? 0) > 0) throw new GrantError('role_in_use', 'a seat still confers this role: retire the seat or change its bundle first')
    const groups = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM idt.org_unit WHERE member_role_key = ${cur.role_key}`
    if ((groups[0]?.n ?? 0) > 0) throw new GrantError('role_in_use', 'a group still names this role as what its members may do: change the group first')
    const rows = await tx<RoleRow[]>`
      UPDATE idt.role SET state = 'retired', updated_by_kind = 'person', updated_by = ${personId}::uuid WHERE role_key = ${cur.role_key} RETURNING ${tx.unsafe(COLS)}`
    return view(rows[0]!)
  })
}

/** A refusal of the database's own guards (check_violation, the stable token first in the message) becomes the typed error; anything else passes through. */
function dbRefusal(e: unknown): unknown {
  const x = e as { code?: unknown; message?: unknown }
  if (x?.code !== '23514' || typeof x.message !== 'string') return e
  for (const token of ['statute_bound_refused', 'role_owner_scope', 'seat_bundle_invalid'] as const) {
    if (new RegExp(`\\b${token}\\b`).test(x.message)) return new GrantError(token, x.message)
  }
  return new GrantError('constraint', x.message)
}
