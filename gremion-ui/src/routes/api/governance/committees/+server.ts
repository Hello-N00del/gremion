import { json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { Role } from '$lib/auth/types'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { listOrgUnits, getOrgUnit } from '$lib/server/governance/org-units-db'
import { createCommittee, deleteCommittee } from '$lib/server/roster/unit-writer'
import { forbidden, recordNewAudit, withWarnings, writeFailure } from '$lib/server/governance/committee-route'
import { provisionOrgUnit, deprovisionOrgUnit, wantedSubsystems } from '$lib/server/governance/provisioning/orchestrator'
import { enqueueResources } from '$lib/server/governance/provisioning/ledger'
import { enqueueModulesForCurrentTenant } from '$lib/server/module-gate'
import { loadOrgSchema, validateCreatePlacement } from '$lib/server/governance/org-schema'
import { parseJsonBody } from '$lib/server/parse-json-body'
import { m } from '$lib/i18n/paraglide/messages.js'

const createSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(1000).nullable().default(null),
  parentId: z.string().uuid().nullable().default(null),
  visibility: z.enum(['all_members', 'committee_only']).default('all_members'),
  // the id an earlier answer `outcome_unknown` named: completes THAT committee (kernel mode); app mode ignores it
  committeeId: z.string().uuid().optional()
})

export const GET: RequestHandler = async (event) => {
  const { locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  // #196: committee id+name are non-sensitive reference data that the
  // guest-accessible calendar fetches for its filter chips. Gate on Guest,
  // matching the sibling /api/calendar/* read endpoints — not Member.
  // (idt.public.read is the floor right every person holds: an unplaced guest keeps the read in both modes.)
  if (!user || !(await checkRight(event, user, { right: 'idt.public.read', scope: 'customer', legacy: Role.Guest, site: 'gremion-ui/src/routes/api/governance/committees/+server.ts#GET:GET:1', module: 'kernel', mode: 'with-roster' }))) {
    return forbidden()
  }
  const units = await listOrgUnits()
  return json({ success: true, data: units })
}

export const POST: RequestHandler = async (event) => {
  const { request, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || !(await checkRight(event, user, { right: 'idt.structure.manage', scope: 'customer', legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/api/governance/committees/+server.ts#POST:POST:1', module: 'kernel', mode: 'with-roster' }))) {
    return forbidden()
  }

  const body = await parseJsonBody(request)
  const parsed = createSchema.safeParse(body)
  if (!parsed.success) {
    return json(
      { success: false, error: parsed.error.issues.map((i) => i.message).join(', ') },
      { status: 400 }
    )
  }

  // P2.2 (#202): enforce the tenant org-schema placement rules — the SAME
  // validator as the seed-time blueprint check and the other create paths.
  // Closes the recon gap: a committee with parentId:null was created
  // unvalidated, but committees cannot be roots (catalog: canBeRoot=false).
  const schema = await loadOrgSchema()
  let parentKind: string | null = null
  if (parsed.data.parentId) {
    const parent = await getOrgUnit(parsed.data.parentId)
    if (!parent) {
      return json({ success: false, error: m['api.parentUnitNotFound']() }, { status: 400 })
    }
    parentKind = parent.kind
  }
  const placementError = validateCreatePlacement(schema, 'committee', parentKind)
  if (placementError) {
    return json({ success: false, error: placementError }, { status: 400 })
  }

  // The modules the shared services may be used for: level 2 narrowed by level 1 (module-gate.ts).
  const modules = await enqueueModulesForCurrentTenant(locals)
  // createCommittee makes the anchor, its event and (in the same transaction) the provisioning ledger rows, then the kernel unit. A repeat with the
  // `committeeId` of an answer `outcome_unknown` completes that committee instead of making a second one.
  let unit
  try {
    unit = await createCommittee(
      {
        ...(parsed.data.committeeId ? { id: parsed.data.committeeId } : {}),
        name: parsed.data.name,
        description: parsed.data.description,
        parentId: parsed.data.parentId,
        visibility: parsed.data.visibility,
        kind: 'committee',
        wantsMatrixRoom: true,
        wantsNextcloudFolder: true,
      },
      { inAnchorTx: (tx, u) => enqueueResources(tx, u.id, wantedSubsystems(u, modules)), completes: parsed.data.committeeId !== undefined },
    )
  } catch (err) {
    const failure = writeFailure(err)
    if (failure) return failure
    throw err
  }
  const report = await provisionOrgUnit(unit.id)
  const audit = () => recordNewAudit({ userId: user.id, field: 'org_unit.create', oldValue: null, newValue: `${unit.id}:committee:${report.overall}` })

  if (report.overall === 'failed') {
    const kcErr = report.subsystems.find((s) => s.subsystem === 'keycloak')?.error
    // Tear down any external resources that DID get created (e.g. Matrix room / Nextcloud folder)
    // before wiping the DB row. Best-effort: if deprovision itself fails, still clean up the row.
    try { await deprovisionOrgUnit(unit.id) } catch { /* best-effort teardown */ }
    // Guard the row deletion too (#208): if the DB cleanup throws, an unhandled
    // error would bubble up as an opaque 500 and hide the real provisioning
    // failure. Swallow it (an orphaned DB row is the lesser evil) and always
    // return the structured 502. (deleteCommittee also archives the kernel unit in kernel mode.)
    try { await deleteCommittee(unit.id) } catch (delErr) {
      console.error('[api/governance/committees] org_unit row cleanup failed after provisioning failure:', delErr)
    }
    // after the clean-up: the entry never stands between a failed provisioning and it
    await audit()
    return json(
      { success: false, error: m['api.provisioningFailed']({ what: kcErr ?? 'Keycloak' }) },
      { status: 502 }
    )
  }

  await audit()
  return json(withWarnings({ success: true, data: { unit, report } }), { status: 201 })
}
