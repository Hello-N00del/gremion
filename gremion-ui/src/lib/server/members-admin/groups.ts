// What an ordinary member of a GROUP may do (amendment A14; user management, U17): PATCH groups/[unitId]/member-role `{ memberRoleKey }`.
//
// `setGroupMemberRole` of roster/unit-writer.ts does the work (the fence, the kernel call `updateOrgUnit`, the audit entry `org_unit.member_role`), so
// this layer writes no entry for a success. The right is `idt.role.manage` in that group; the unit must be a GROUP; the value is null (the member bundle),
// `member`, `helper`, `initiative_member`, or an ACTIVE role owned by THAT group. `initiative_lead` is not offered (its bundle holds fewer rights than a
// member's today). Who may change it for whom (never a way to raise one's own rights) is the kernel's (self_grant, admin_reach).
import { z } from 'zod'
import { rosterRead } from '$lib/server/roster/ids'
import { setGroupMemberRole } from '$lib/server/roster/unit-writer'
import { audit } from './audit'
import { failedWrite, failure, success } from './errors'
import { appRefusal, refuse, type Entered } from './flow'
import { NOT_OFFERED_ROLES } from './roles'
import { authorise, locateUnit } from './scope'

type Ev = Parameters<typeof authorise>[0]

const BUILT_IN = new Set(['member', 'helper', 'initiative_member'])
const schema = z.object({ memberRoleKey: z.string().max(40).nullable() }).strict()

export async function setMemberRoleFlow(site: string, e: Entered, event: Ev, unitId: string, raw: Record<string, unknown>): Promise<Response> {
  const u = await locateUnit(unitId)
  const denied = await authorise(event, e.user, 'idt.role.manage', u.scope, site)
  const parsed = schema.safeParse(raw)
  if (denied !== null || u.row === null) return refuse(e, 'org_unit.member_role', denied ?? { code: 'forbidden', scopeId: unitId }, [], parsed.success)
  const unit = u.row
  if (!parsed.success) return failure('bad_request', 400)
  const key = parsed.data.memberRoleKey
  const refused = (code: string) => appRefusal(e, 'org_unit.member_role', code, 422, unit.appUnitId, [key ?? 'none'])
  if (unit.kindKey !== 'group') return refused('not_a_group')
  if (key !== null && NOT_OFFERED_ROLES.has(key)) return refused('initiative_lead_not_offered')
  if (key !== null && !BUILT_IN.has(key)) {
    const owned = await rosterRead({}, async (tx) => ((await tx`SELECT 1 FROM idt.role WHERE role_key = ${key} AND owner_org_unit_id = ${unit.orgUnitId}::uuid AND state = 'active' AND scope_level = 'body' AND origin = 'customer_defined'`) as unknown as unknown[]).length > 0)
    if (!owned) return refused('member_role_invalid')
  }
  let written: unknown
  try {
    written = await setGroupMemberRole(unit.appUnitId, key)
  } catch (err) {
    const failed = failedWrite(err)
    if (failed === null) throw err
    if (!failed.stepUp) await audit({ actor: e.actor, field: failed.outcomeUnknown ? 'org_unit.member_role' : 'org_unit.member_role.refused', scopeId: unit.appUnitId, parts: [key ?? 'none'], result: failed.code })
    return failed.response
  }
  // the port writes the audit entry: only an explicit "not written" is a warning
  const audited = typeof written === 'object' && written !== null && 'audited' in written ? written.audited : written
  return success({ unitId: unit.appUnitId, memberRoleKey: key }, audited === false ? [{ code: 'audit_failed' }] : [])
}
