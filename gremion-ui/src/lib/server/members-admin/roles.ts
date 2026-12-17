// Roles (user management, U17): the bundles of rights a council builds from the catalogue. List, create, edit, retire.
//
// The kernel decides who may do what to a role (idt.role.manage in the owning committee, customer-wide for a role with no owner; a statute-bound right
// never in a bundle; admin reach for customer-only rights; no self-grant by editing a role one holds; the vendor roles are immutable; a role in use is not
// retired) and the app passes its answers on 1:1 as `problem`. The app asks the same right BEFORE the call, for the committee the role belongs to (looked
// up on the server from the key), so that a caller without it never reaches the kernel and the refusal is audited.
import { z } from 'zod'
import { RIGHT_KEY_PATTERN } from '@gremion/rights'
import { rosterRead } from '$lib/server/roster/ids'
import type { RoleView } from '$lib/server/roster/kernel-rights-writes'
import { customerScopeId } from './audit'
import { failure, success } from './errors'
import { commit, deny, objectBody, refuse, type Entered } from './flow'
import { authorise, locateRole, locateUnit, reachFor, scopeIdOf, type Denied } from './scope'

/** Roles that come from the roster, never handed out by hand (kernel ROSTER_ROLE_KEYS). */
export const ROSTER_ROLES: ReadonlySet<string> = new Set(['member', 'helper', 'initiative_member', 'initiative_lead'])
/** The bundle `initiative_lead` holds fewer rights than a member today: it is not offered anywhere in this layer until it is settled (residual for U19). */
export const NOT_OFFERED_ROLES: ReadonlySet<string> = new Set(['initiative_lead'])

const SITE = (route: string, method: string) => `gremion-ui/src/routes/api/rights/${route}/+server.ts#${method}:${method}:1`

export interface RoleOut {
  key: string
  labelDe: string
  labelEn: string
  scope: 'unit' | 'customer'
  /** the app id of the owning committee; null for a customer-wide or built-in role */
  unitId: string | null
  privileged: boolean
  rights: string[]
  origin: 'vendor_default' | 'customer_defined'
  state: 'active' | 'retired'
  /** a role a person can be given by hand in a unit: not a roster role, not retired */
  grantable: boolean
  rowVersion: number
}

export function roleOut(v: RoleView, unitId: string | null): RoleOut {
  return {
    key: v.roleKey,
    labelDe: v.labelDe,
    labelEn: v.labelEn,
    scope: unitId === null && v.scopeLevel === 'customer' ? 'customer' : 'unit',
    unitId,
    privileged: v.privileged,
    rights: [...v.capabilityKeys].sort(),
    origin: v.origin,
    state: v.state,
    grantable: v.state === 'active' && !ROSTER_ROLES.has(v.roleKey),
    rowVersion: v.rowVersion,
  }
}

const labels = { labelDe: z.string().trim().min(1).max(100), labelEn: z.string().trim().min(1).max(100) }
const rights = z.array(z.string().regex(RIGHT_KEY_PATTERN)).max(200)
const createSchema = z.object({ unitId: z.string().uuid().optional(), ...labels, capabilityKeys: rights }).strict()
const updateSchema = z.object({ labelDe: labels.labelDe.optional(), labelEn: labels.labelEn.optional(), capabilityKeys: rights.optional() }).strict().refine((v) => Object.keys(v).length > 0)

interface RoleRowSql {
  role_key: string
  label_de: string
  label_en: string
  scope_level: 'body' | 'customer'
  privileged: boolean
  capability_keys: string[]
  origin: 'vendor_default' | 'customer_defined'
  state: 'active' | 'retired'
  owner_app: string | null
  row_version: number | string
}

const toOut = (r: RoleRowSql): RoleOut =>
  roleOut({ roleKey: r.role_key, labelDe: r.label_de, labelEn: r.label_en, scopeLevel: r.scope_level, privileged: r.privileged, capabilityKeys: r.capability_keys, origin: r.origin, state: r.state, ownerOrgUnitId: null, rowVersion: Number(r.row_version) }, r.owner_app)

/**
 * GET roles. `?unitId=` lists what a committee can use: the built-in roles and the roles that committee owns. Without it, the customer's whole catalogue
 * (customer-wide reach only). Office bundles (`ofc_*`) are edited through the offices, `initiative_lead` is not offered.
 */
export async function listRoles(site: string, e: Entered, event: Parameters<typeof authorise>[0], unitId: string | null): Promise<Response> {
  let ownerKernelId: string | null = null
  if (unitId !== null) {
    const u = await locateUnit(unitId)
    // reading roles serves the role editor and the grant picker alike: either right in that committee opens it
    let denied = await authorise(event, e.user, 'idt.role.manage', u.scope, site)
    if (denied !== null && (await authorise(event, e.user, 'idt.grant.manage', u.scope, site)) === null) denied = null
    if (denied !== null || u.row === null) return deny(denied ?? { code: 'forbidden', scopeId: await scopeIdOf(null) })
    ownerKernelId = u.row.orgUnitId
  } else {
    const reach = await reachFor(e.user, 'idt.role.manage')
    if (!reach.customerWide) return deny({ code: reach.units.length > 0 ? 'unit_scope' : 'forbidden', scopeId: await customerScopeId() })
  }
  const rows = await rosterRead({}, async (tx) =>
    (await tx`
      SELECT r.role_key, r.label_de, r.label_en, r.scope_level, r.privileged, r.capability_keys, r.origin, r.state, coalesce(ou.app_unit_id, ou.org_unit_id)::text AS owner_app, r.row_version
        FROM idt.role r LEFT JOIN idt.org_unit ou ON ou.org_unit_id = r.owner_org_unit_id
       WHERE r.role_key NOT LIKE 'ofc\_%' AND r.role_key <> ALL(${[...NOT_OFFERED_ROLES]}::text[])
         AND (${ownerKernelId}::uuid IS NULL OR r.owner_org_unit_id IS NULL AND r.origin = 'vendor_default' AND r.scope_level = 'body' OR r.owner_org_unit_id = ${ownerKernelId}::uuid)
       ORDER BY r.origin DESC, r.role_key`) as unknown as RoleRowSql[],
  )
  return success(rows.map(toOut))
}

export async function createRoleFlow(site: string, e: Entered, event: Parameters<typeof authorise>[0], raw: Record<string, unknown>): Promise<Response> {
  // the committee named in the request is where the right is asked; no committee = a customer-wide role
  let unit: Awaited<ReturnType<typeof locateUnit>> | null = null
  if (raw.unitId !== undefined) unit = await locateUnit(raw.unitId)
  const scope = unit === null ? 'customer' : unit.scope
  const denied = await authorise(event, e.user, 'idt.role.manage', scope, site)
  const scopeId = await scopeIdOf(scope)
  const parsed = createSchema.safeParse(raw)
  if (denied !== null) return refuse(e, 'role.create', denied, [], parsed.success)
  if (!parsed.success) return failure('bad_request', 400)
  const input = parsed.data
  const unitRef = unit?.row ?? null

  const out = await commit<RoleView>({
    actor: e.actor,
    field: 'role.create',
    scopeId,
    refusedParts: [],
    write: (_kw, rights_) => rights_().createRole({ ...(unitRef ? { unitId: unitRef.orgUnitId } : {}), labelDe: input.labelDe, labelEn: input.labelEn, capabilityKeys: input.capabilityKeys }),
    parts: (v) => [v.roleKey],
  })
  if (!out.ok) return out.response
  return success(roleOut(out.value, unitRef?.appUnitId ?? null), out.warnings, 201)
}

export async function updateRoleFlow(site: string, e: Entered, event: Parameters<typeof authorise>[0], key: string, raw: Record<string, unknown>): Promise<Response> {
  const located = await locateRole(key)
  const denied: Denied | null = await authorise(event, e.user, 'idt.role.manage', located.scope, site)
  const parsed = updateSchema.safeParse(raw)
  if (denied !== null) return refuse(e, 'role.update', denied, located.row ? [located.row.roleKey] : [], parsed.success)
  if (!parsed.success) return failure('bad_request', 400)
  const role = located.row!
  const out = await commit<RoleView>({
    actor: e.actor,
    field: 'role.update',
    scopeId: await scopeIdOf(located.scope),
    refusedParts: [role.roleKey],
    write: (_kw, rights_) => rights_().updateRole(role.roleKey, parsed.data),
    parts: (v) => [v.roleKey],
  })
  if (!out.ok) return out.response
  return success(roleOut(out.value, role.ownerAppUnitId), out.warnings)
}

export async function retireRoleFlow(site: string, e: Entered, event: Parameters<typeof authorise>[0], key: string): Promise<Response> {
  const located = await locateRole(key)
  const denied = await authorise(event, e.user, 'idt.role.manage', located.scope, site)
  if (denied !== null) return refuse(e, 'role.retire', denied, located.row ? [located.row.roleKey] : [])
  const role = located.row!
  const out = await commit<RoleView>({
    actor: e.actor,
    field: 'role.retire',
    scopeId: await scopeIdOf(located.scope),
    refusedParts: [role.roleKey],
    write: (_kw, rights_) => rights_().retireRole(role.roleKey),
    parts: (v) => [v.roleKey],
  })
  if (!out.ok) return out.response
  return success(roleOut(out.value, role.ownerAppUnitId), out.warnings)
}

export { objectBody, SITE }
