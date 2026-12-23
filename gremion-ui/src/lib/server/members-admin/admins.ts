// Administrators (user management, U17): the five customer-wide roles (council admin, IT admin, finance, audit, executive board) and the committee admin
// of one committee. An admin grant is a grant (grants.ts) with its own audit field (`admin.grant`, `admin.revoke`) and one more step after the write:
// the Keycloak realm roles of the person are brought in line (`projectRealmRoles`, outside any transaction; a failure is a warning and the audit
// result `projection_failed`, the grant stays).
//
// THE KERNEL DECIDES who may appoint whom: only a customer-wide administrator appoints a customer-wide one (admin_reach), a committee admin is
// appointed by a customer-wide admin or that committee's own admin, nobody appoints themselves (self_grant), the last council admin stays
// (last_council_admin), and appointing needs the fresh login. A person whose account is not active cannot be appointed (unknown_subject, the kernel's
// own rule at the insert: authz/grants.ts issueGrant).
import { z } from 'zod'
import { failure, success } from './errors'
import { deny, type Entered } from './flow'
import { COMMITTEE_ADMIN_ROLE, CUSTOMER_ADMIN_ROLES, issueFlow, listWarnings, readGrants, revokeFlow } from './grants'
import { authorise, locateUnit, reachFor } from './scope'
import { loadFacts } from '$lib/rights/load'

type Ev = Parameters<typeof authorise>[0]

/** GET admins: the customer-wide admins and the committee admins the caller may see (`idt.grant.read`): every committee for a customer-wide reach, else their own. */
export async function listAdmins(site: string, e: Entered, event: Ev, unitId: string | null): Promise<Response> {
  if (unitId !== null) {
    const u = await locateUnit(unitId)
    const denied = await authorise(event, e.user, 'idt.grant.read', u.scope, site)
    if (denied !== null || u.row === null) return deny(denied ?? { code: 'forbidden' })
    const list = await readGrants({ unit: u.row, adminOnly: true })
    return success(list.grants, listWarnings(list))
  }
  const reach = await reachFor(e.user, 'idt.grant.read')
  if (!reach.customerWide && reach.units.length === 0) return deny({ code: 'forbidden' })
  const units = reach.customerWide ? [...(await loadFacts(e.user)).unitBody.keys()] : reach.units
  const list = await readGrants({ ...(reach.customerWide ? { customer: true } : {}), units, adminOnly: true })
  return success(list.grants, listWarnings(list))
}

const grantSchema = z
  .object({
    handle: z.string().min(1).max(255),
    level: z.enum(['customer', 'unit']),
    /** a customer-wide level: one of the five roles */
    role: z.string().max(40).optional(),
    unitId: z.string().uuid().optional(),
    validFrom: z.string().optional(),
    validUntil: z.string().nullable().optional(),
  })
  .strict()

/** POST admins `{ handle, level: 'customer', role } | { handle, level: 'unit', unitId }`. The right is asked first; the shape of the admin request after it. */
export async function grantAdminFlow(site: string, e: Entered, event: Ev, raw: Record<string, unknown>): Promise<Response> {
  const shape = grantSchema.safeParse(raw)
  const a = shape.success ? shape.data : null
  const shapeOk = a !== null && (a.level === 'customer' ? a.unitId === undefined && a.role !== undefined && CUSTOMER_ADMIN_ROLES.includes(a.role) : a.unitId !== undefined && a.role === undefined)
  const key = a === null ? undefined : a.level === 'customer' ? a.role : COMMITTEE_ADMIN_ROLE
  return issueFlow(
    site,
    e,
    event,
    // what the right check needs (the committee) is taken from the request as it is; the rest is judged after it
    { handle: raw.handle, kind: 'role', key, ...(raw.unitId !== undefined ? { unitId: raw.unitId } : {}), ...(a?.validFrom ? { validFrom: a.validFrom } : {}), ...(a?.validUntil !== undefined ? { validUntil: a.validUntil } : {}) },
    { admin: true, shapeOk },
  )
}

const revokeSchema = z.object({ grantId: z.string().uuid() }).strict()

/** DELETE admins `{ grantId }`: takes an ADMIN grant back (any other grant id is refused like an unknown one). */
export async function revokeAdminFlow(site: string, e: Entered, event: Ev, raw: Record<string, unknown>): Promise<Response> {
  const parsed = revokeSchema.safeParse(raw)
  // a request that names no grant: who may take no grant back at all hears that first; the shape is for those who may
  if (!parsed.success) {
    const reach = await reachFor(e.user, 'idt.grant.manage')
    return !reach.customerWide && reach.units.length === 0 ? deny({ code: 'forbidden' }) : failure('bad_request', 400)
  }
  return revokeFlow(site, e, event, parsed.data.grantId, { adminOnly: true })
}
