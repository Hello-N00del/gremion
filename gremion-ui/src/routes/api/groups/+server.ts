import { json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { Role } from '$lib/auth/types'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { m } from '$lib/i18n/paraglide/messages.js'
import { listOrgUnits } from '$lib/server/governance/org-units-db'
import { createCommittee, deleteCommittee } from '$lib/server/roster/unit-writer'
import { forbidden, recordNewAudit, withWarnings, writeFailure } from '$lib/server/governance/committee-route'
import { provisionOrgUnit, deprovisionOrgUnit, wantedSubsystems } from '$lib/server/governance/provisioning/orchestrator'
import { enqueueModulesForCurrentTenant } from '$lib/server/module-gate'
import { getResources, enqueueResources } from '$lib/server/governance/provisioning/ledger'
import { loadOrgSchema, validateCreatePlacement } from '$lib/server/governance/org-schema'

const createGroupSchema = z.object({
  name: z.string().min(1).max(100),
  // the id an earlier answer `outcome_unknown` named: completes THAT group (kernel mode); app mode ignores it
  committeeId: z.string().uuid().optional()
})

export const GET: RequestHandler = async (event) => {
  const { locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || !(await checkRight(event, user, { right: 'idt.groups.manage', scope: 'customer', legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/api/groups/+server.ts#GET:GET:1', module: 'kernel', mode: 'with-roster' }))) {
    return forbidden()
  }
  const units = await listOrgUnits()
  const data = await Promise.all(units.map(async (u) => ({
    id: u.id, name: u.name, kind: u.kind,
    resources: (await getResources(u.id)).map((r) => ({ subsystem: r.subsystem, status: r.status }))
  })))
  return json({ success: true, data })
}

export const POST: RequestHandler = async (event) => {
  const { request, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || !(await checkRight(event, user, { right: 'idt.groups.manage', scope: 'customer', legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/api/groups/+server.ts#POST:POST:1', module: 'kernel', mode: 'with-roster' }))) {
    return forbidden()
  }
  const parsed = createGroupSchema.safeParse(await request.json())
  if (!parsed.success) {
    return json({ success: false, error: parsed.error.issues.map((i) => i.message).join(', ') }, { status: 400 })
  }
  // P2.2 (#202): a standalone group is a top-level kind='group' org-unit —
  // allowed only if the tenant catalog says groups can be roots (StuRa: yes).
  // Shared validator with the other two create paths so the rules can't drift.
  const schema = await loadOrgSchema()
  const placementError = validateCreatePlacement(schema, 'group', null)
  if (placementError) {
    return json({ success: false, error: placementError }, { status: 400 })
  }
  // The modules the shared services may be used for: level 2 narrowed by level 1 (module-gate.ts).
  const modules = await enqueueModulesForCurrentTenant(locals)
  // A root group: in kernel mode createCommittee makes the anchor (under the `structure` writer), the `idt.body` and the root `idt.org_unit` with the same ids.
  let unit
  try {
    unit = await createCommittee(
      {
        ...(parsed.data.committeeId ? { id: parsed.data.committeeId } : {}),
        name: parsed.data.name, description: null, parentId: null, kind: 'group',
        visibility: 'committee_only', wantsMatrixRoom: true, wantsNextcloudFolder: true,
      },
      { inAnchorTx: (tx, u) => enqueueResources(tx, u.id, wantedSubsystems(u, modules)), completes: parsed.data.committeeId !== undefined },
    )
  } catch (err) {
    const failure = writeFailure(err)
    if (failure) return failure
    throw err
  }
  const report = await provisionOrgUnit(unit.id)
  const audit = () => recordNewAudit({ userId: user.id, field: 'org_unit.create', oldValue: null, newValue: `${unit.id}:group:${report.overall}` })

  if (report.overall === 'failed') {
    const kcErr = report.subsystems.find((s) => s.subsystem === 'keycloak')?.error
    // Mirror api/governance/committees: tear down any external resources that DID
    // get created, wipe the DB row, and surface the failure (#185) instead of
    // returning 201 with an orphaned, half-provisioned org_unit.
    try { await deprovisionOrgUnit(unit.id) } catch { /* best-effort teardown */ }
    // Guard the row deletion too (#208): if the DB cleanup throws, an unhandled
    // error would bubble up as an opaque 500 and hide the real provisioning
    // failure. Swallow it (an orphaned DB row is the lesser evil) and always
    // return the structured 502. (deleteCommittee also archives the kernel unit in kernel mode.)
    try { await deleteCommittee(unit.id) } catch (delErr) {
      console.error('[api/groups] org_unit row cleanup failed after provisioning failure:', delErr)
    }
    // after the clean-up: the entry never stands between a failed provisioning and it
    await audit()
    return json(
      { success: false, error: m['api.provisioningFailed']({ what: kcErr ?? 'Keycloak' }) },
      { status: 502 }
    )
  }

  await audit()
  return json(withWarnings({ success: true, data: { id: unit.id, report } }), { status: 201 })
}
