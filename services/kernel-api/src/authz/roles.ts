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
//  - A CUSTOMER-WIDE role is also created, changed and retired only by who may grant it at customer level, the rule of grants.ts
//    (TRD-113: a customer-level role they hold includes it), else granter_role_mismatch. A unit role does not ask for this.
//  - A bundle never holds a statute-bound right (statute_bound_refused: they are roster facts). A right only a customer-wide
//    administrator may put into a bundle (fin.*, the retained readers) is refused otherwise with admin_reach. A privileged right in
//    a bundle needs a fresh step-up. Admins only manage: the actor need not hold the rights they put into a bundle.
//  - SELF-GRANT through a bundle edit: adding rights to a role the actor holds (by any open grant, active or scheduled and not expired,
//    or by a tenure that confers it, however far ahead it starts) is refused with self_grant; removing rights is allowed.
//  - STEP-UP: a privileged right put into a bundle, a privileged right taken out of one, and retiring a privileged role ask for the
//    same fresh second factor as revoking a grant of that role.
//  - IN USE: a role that a seat confers (any seat, with or without a live tenure) or that a group names as what its ordinary members
//    may do cannot be retired, and cannot become privileged while a group names it (role_in_use): the roster trigger accepts only a
//    role that is not privileged and carries no privileged right.
import { randomBytes } from 'node:crypto'
import { capabilityDef, isPrivilegedCapability, privilegedRole, roleDef, roleIncludes } from './catalogue.ts'
import { GrantError } from './errors.ts'
import { customerWideGrantRoles, decideScopedInTx, type EnabledModules } from './pdp.ts'
import { dbRefusal, holdsCapabilityAnywhere, holdsRoleOpen, nowSecondsOf, personBySub, requireStepUp as requireStepUpClaims } from './shared.ts'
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

const now = (d: RoleDeps) => nowSecondsOf(d)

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

function requireStepUp(claims: Record<string, unknown>, deps: RoleDeps): void {
  requireStepUpClaims(claims, now(deps))
}

/** idt.role.manage in the owning committee; for a role with no owner customer-wide, and the reach to grant it at customer level. */
async function requireRoleAuthority(tx: Sql, deps: RoleDeps, customerId: string, personId: string, role: Pick<RoleRow, 'owner_org_unit_id' | 'scope_level'>): Promise<void> {
  const owner = role.owner_org_unit_id
  const d = await decideScopedInTx(tx, deps.enabledModules, { customerId, subject: { personId }, capability: 'idt.role.manage', scope: owner === null ? 'customer' : { unit: owner } })
  if (d.allow) {
    if (owner !== null || role.scope_level !== 'customer') return
    // the rule asks the scope of a customer-defined role only, not its key (a role being created has none yet)
    if ((await customerWideGrantRoles(tx, personId)).some((r) => roleIncludes(r, 'role', '', undefined, { scopeLevel: 'customer' }))) return
    throw new GrantError('granter_role_mismatch', 'no role the actor holds includes a customer-wide role')
  }
  if (await holdsCapabilityAnywhere(tx, personId, 'idt.role.manage')) {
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
 * The checks every bundle write shares (a role, the bundle of an office through updateSeat, the member role of a group). Customer-only
 * rights among the added ones need a customer-wide administrator (admin_reach), the actor never adds rights to a role they hold or are
 * about to hold (self_grant), and a privileged right put in or taken out needs a fresh step-up (401).
 */
export async function checkBundleChange(tx: Sql, deps: RoleDeps, actor: RoleActor, personId: string, roleKey: string | null, added: readonly string[], removed: readonly string[] = []): Promise<void> {
  if (added.length > 0) {
    if (customerOnlyAmong(added).length > 0 && !(await isCustomerWideAdmin(tx, personId))) {
      throw new GrantError('admin_reach', `a customer-wide administrator puts ${customerOnlyAmong(added).join(', ')} into a bundle`)
    }
    if (roleKey !== null && (await holdsRoleOpen(tx, personId, roleKey))) {
      throw new GrantError('self_grant', 'a person never adds rights to a role they hold themselves')
    }
  }
  requireStepUpForKeys(actor, deps, [...added, ...removed])
}

/** A privileged right among `keys` (put in, taken out, or re-scoped to another committee) needs a fresh step-up (401). */
export function requireStepUpForKeys(actor: RoleActor, deps: RoleDeps, keys: readonly string[]): void {
  if (keys.some((k) => isPrivilegedCapability(k))) requireStepUp(actor.claims, deps)
}

/**
 * The office rule (usermgmt A15): taking up, ending, or lengthening an office whose bundle holds a privileged right is handled like issuing or
 * revoking the same role directly, so a signed-in person needs a fresh second factor for it (insufficient_user_authentication, 401). Privileged
 * is catalogue.ts privilegedRole, the rule grants.ts and retireRole use. No role (a seat with no bundle) is not privileged.
 *
 * Only a PERSON has a login: the system writer and the operator surfaces (backfill, cutover, projection) pass. A person whose claims are absent
 * counts as not fresh (fail closed). Call it after the authority and state checks and before the first write of the operation; it reads the
 * role row inside the operation's own transaction.
 *
 * No lock of its own: the bundle of an office becomes privileged only through updateRoleInTx (or the swap of the bundle in updateSeat), and both
 * ask for the fresh login themselves (checkBundleChange); updateSeat also holds the seat row the roster operations lock. A bundle that turns
 * privileged between this check and the commit therefore did so under someone's fresh login.
 */
export async function requireStepUpForOffice(
  tx: Sql,
  who: { actor: { kind: string }; claims?: Record<string, unknown>; nowSeconds?: () => number },
  roleKey: string | null,
): Promise<void> {
  if (who.actor.kind !== 'person' || roleKey === null) return
  const claims = who.claims ?? {}
  const nowSeconds = nowSecondsOf(who)
  if (checkStepUp(claims, nowSeconds).ok) return
  if (await roleIsPrivileged(tx, roleKey)) requireStepUpClaims(claims, nowSeconds)
}

/** privilegedRole (catalogue.ts) for a role key, reading the row of a customer-defined one. */
export async function roleIsPrivileged(tx: Sql, roleKey: string): Promise<boolean> {
  const rows = roleDef(roleKey) ? [] : await tx<{ privileged: boolean; capability_keys: string[] }[]>`SELECT privileged, capability_keys FROM idt.role WHERE role_key = ${roleKey}`
  return privilegedRole(roleKey, rows[0])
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
  await requireRoleAuthority(tx, deps, customerId, personId, { owner_org_unit_id: owner, scope_level: owner === null ? 'customer' : 'body' })
  await checkBundleChange(tx, deps, actor, personId, null, keys)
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
  return inCustomerTx(sql, customerId, (tx) => updateRoleInTx(tx, deps, customerId, actor, roleKey, input))
}

/** updateRole inside the caller's transaction (the bundle of an office is edited through updateSeat with the same rules). */
export async function updateRoleInTx(tx: Sql, deps: RoleDeps, customerId: string, actor: RoleActor, roleKey: string, input: UpdateRoleInput): Promise<RoleView> {
  const personId = await personBySub(tx, actor.claims)
  const cur = await loadEditable(tx, roleKey)
  // the owner and the scope are fixed at creation: the input has no field for them, and the row is written without them
  await requireRoleAuthority(tx, deps, customerId, personId, cur)
  if (cur.state === 'retired') throw new GrantError('not_open', 'the role is retired')
  if (input.labelDe !== undefined || input.labelEn !== undefined) checkLabels(input.labelDe ?? cur.label_de, input.labelEn ?? cur.label_en)
  const keys = input.capabilityKeys === undefined ? [...cur.capability_keys].sort() : checkBundleKeys(input.capabilityKeys)
  const added = keys.filter((k) => !cur.capability_keys.includes(k))
  const removed = cur.capability_keys.filter((k) => !keys.includes(k))
  await checkBundleChange(tx, deps, actor, personId, cur.role_key, added, removed)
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
}

export async function retireRole(sql: Sql, deps: RoleDeps, customerId: string, actor: RoleActor, roleKey: string): Promise<RoleView> {
  return inCustomerTx(sql, customerId, async (tx) => {
    const personId = await personBySub(tx, actor.claims)
    const cur = await loadEditable(tx, roleKey)
    await requireRoleAuthority(tx, deps, customerId, personId, cur)
    if (cur.state === 'retired') throw new GrantError('not_open', 'the role is already retired')
    // the same second factor as revoking a grant of this role (grants.ts revokeGrant)
    if (privilegedRole(cur.role_key, cur)) requireStepUp(actor.claims, deps)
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

/** The rights a role carries: a built-in role from the catalogue, a customer-defined one from the database; null when there is no such role. */
export async function roleRights(tx: Sql, roleKey: string): Promise<string[] | null> {
  const vendor = roleDef(roleKey)
  if (vendor) return [...vendor.capabilities]
  const rows = await tx<{ capability_keys: string[] }[]>`SELECT capability_keys FROM idt.role WHERE role_key = ${roleKey}`
  return rows[0] ? [...rows[0].capability_keys] : null
}

/** The starting set of an office bundle from a built-in role used as a template (unknown_key when there is no such role). */
export function templateRights(templateKey: string): string[] {
  const vendor = roleDef(templateKey)
  if (!vendor) throw new GrantError('unknown_key', `${templateKey} is not a built-in role`)
  return [...vendor.capabilities]
}

/** The roles an ordinary member of a group may be given beside a role of the group's own (the built-in bundles; migration authz/0008 holds the same list). */
const BUILT_IN_MEMBER_ROLES: ReadonlySet<string> = new Set(['member', 'helper', 'initiative_member'])
const UNIT_ROLE_KEY = /^cr_[0-9a-f]{12}$/

/**
 * What an ordinary member of a group may do (amendment A14). null = the member bundle; a built-in member bundle; or an active body-scope
 * role the group itself owns that is not privileged and carries no privileged right. Anything else is unit_member_role_invalid: the
 * setting never confers an admin or office role (the derive trigger is the second line, when a member is added). Returns the rights the
 * role carries, for the self-grant fence.
 */
export async function checkUnitMemberRole(tx: Sql, unitId: string, unitKind: string, roleKey: string | null): Promise<string[]> {
  if (roleKey === null) return (await roleRights(tx, 'member')) ?? []
  if (unitKind !== 'group') throw new GrantError('unit_member_role_invalid', 'only a group has a role for its ordinary members')
  if (BUILT_IN_MEMBER_ROLES.has(roleKey)) return (await roleRights(tx, roleKey)) ?? []
  const rows = await tx<{ capability_keys: string[]; privileged: boolean; scope_level: string; origin: string; state: string; owner: string | null }[]>`
    SELECT capability_keys, privileged, scope_level, origin, state, owner_org_unit_id::text AS owner FROM idt.role WHERE role_key = ${roleKey}`
  const r = rows[0]
  const ok = r !== undefined && UNIT_ROLE_KEY.test(roleKey) && r.origin === 'customer_defined' && r.state === 'active' && r.scope_level === 'body' && r.owner === unitId
    && !privilegedRole(roleKey, r)
  if (!ok) throw new GrantError('unit_member_role_invalid', `${roleKey} is not a role this group may give its members`)
  return [...r.capability_keys]
}

/** Does the person hold a tenure of this seat that has not ended (however far ahead it starts)? Part of the self-grant fence of the office bundle. */
export async function holdsSeatOpen(tx: Sql, personId: string, seatId: string): Promise<boolean> {
  const rows = await tx<{ held: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM idt.tenure t WHERE t.person_id = ${personId}::uuid AND t.seat_id = ${seatId}::uuid
                    AND (t.ended_on IS NULL OR t.ended_on >= current_date) AND (t.ended_at IS NULL OR t.ended_at > now())) AS held`
  return rows[0]?.held === true
}

/** Does the person hold an ordinary membership of this committee that has not ended (however far ahead it starts)? */
export async function holdsMembershipOpen(tx: Sql, personId: string, unitId: string): Promise<boolean> {
  const rows = await tx<{ held: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM idt.membership m WHERE m.person_id = ${personId}::uuid AND m.org_unit_id = ${unitId}::uuid
                    AND (m.valid_until IS NULL OR m.valid_until >= current_date) AND (m.ended_at IS NULL OR m.ended_at > now())) AS held`
  return rows[0]?.held === true
}
