// src/routes/members/committees/new/+page.server.ts
import type { PageServerLoad, Actions } from './$types'
import { Role } from '$lib/auth/types'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { redirect, fail } from '@sveltejs/kit'
import { listOrgUnits, getOrgUnit } from '$lib/server/governance/org-units-db'
import { createCommittee, deleteCommittee } from '$lib/server/roster/unit-writer'
import { rosterWriteFailure } from '$lib/server/roster/write-fence'
import { rosterFailureText } from '$lib/server/governance/roster-failure-text'
import { recordAudit, recordNewAudit, rosterSource } from '$lib/server/governance/committee-route'
import { provisionOrgUnit, deprovisionOrgUnit, wantedSubsystems } from '$lib/server/governance/provisioning/orchestrator'
import { enqueueModulesForCurrentTenant } from '$lib/server/module-gate'
import { enqueueResources } from '$lib/server/governance/provisioning/ledger'
import { loadOrgSchema, validateCreatePlacement } from '$lib/server/governance/org-schema'
import { unitKindLabel } from '$lib/governance/unit-kind-label'
import { m } from '$lib/i18n/paraglide/messages.js'

export const load: PageServerLoad = async (event) => {
  const { locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || !(await checkRight(event, user, { right: 'idt.structure.manage', scope: 'customer', legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/members/committees/new/+page.server.ts#load:load:1', module: 'kernel', mode: 'with-roster' }))) throw redirect(303, '/members')
  // The kinds are the customer's own catalogue (org_unit_kind), in its sort order. Every unit goes to the
  // form with its kind: which of them may be the parent of the chosen kind is the catalogue's
  // allowedParentKinds, the rule validateCreatePlacement applies again when the form is submitted.
  const [units, schema] = await Promise.all([listOrgUnits(), loadOrgSchema()])
  const kinds = Object.values(schema.kinds)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((k) => ({ key: k.key, label: unitKindLabel({ kind: k.key }, k.label), canBeRoot: k.canBeRoot, allowedParentKinds: [...k.allowedParentKinds] }))
  // A unit may carry a display label of its own instead of its kind's label (Fachschaft, AG, ...). The
  // labels already in use are offered as suggestions; the field itself takes any text.
  const kindLabels = [...new Set(units.map((u) => u.kind_label?.trim()).filter((l): l is string => !!l))].sort((a, b) =>
    a.localeCompare(b, 'de')
  )
  return { kinds, kindLabels, parents: units.map((u) => ({ id: u.id, name: u.name, kind: u.kind })) }
}

const MAX_KIND_LABEL = 40

export const actions: Actions = {
  default: async (event) => {
    const { request, locals } = event
    const session = await locals.auth()
    const user = session?.user as SessionUser | undefined
    if (!user || !(await checkRight(event, user, { right: 'idt.structure.manage', scope: 'customer', legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/members/committees/new/+page.server.ts#action:default:1', module: 'kernel', mode: 'with-roster' }))) throw redirect(303, '/members')

    const data = await request.formData()
    const name = (data.get('name') as string | null)?.trim()
    const description = (data.get('description') as string | null)?.trim() || null
    const kind = data.get('kind') as string | null
    const kindLabelRaw = ((data.get('kindLabel') as string | null) ?? '').trim()
    const parentIdRaw = (data.get('parentId') as string | null)?.trim() || null
    const wantsMatrixRoom = data.get('wantsMatrixRoom') === 'on'
    const wantsNextcloudFolder = data.get('wantsNextcloudFolder') === 'on'
    // closed unless the form says 'all_members': a request that names nothing, or something else, opens nothing
    const visibility = data.get('visibility') === 'all_members' ? 'all_members' : 'committee_only'
    // the id an earlier answer `outcomeUnknown` named (the page sends it back to complete that committee, kernel mode); anything but a uuid is no id
    const committeeIdRaw = (data.get('committeeId') as string | null)?.trim() || null
    const committeeId = committeeIdRaw !== null && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(committeeIdRaw) ? committeeIdRaw : null

    if (!name) return fail(400, { error: m['members.new.required']() })
    // P2.2 (#202): the kind is validated against the TENANT catalog, not a
    // hardcoded council/committee/group triple.
    const schema = await loadOrgSchema()
    const kindDef = kind ? schema.kinds[kind] : undefined
    if (!kind || kindDef === undefined) {
      return fail(400, { error: m['members.invalidKind']() })
    }
    if (kindLabelRaw.length > MAX_KIND_LABEL) {
      return fail(400, { error: m['members.labelMayBeAt']({ v: MAX_KIND_LABEL }) })
    }
    // The display label only stands in for the kind's label: when it says the same, stored or as the form shows it
    // in this language, nothing is stored.
    const same = ['', kindDef.label, unitKindLabel({ kind }, kindDef.label)].includes(kindLabelRaw)
    const kindLabel = same ? null : kindLabelRaw
    // A council must be top-level (design spec §4.2).
    const parentId = kind === 'council' ? null : parentIdRaw
    let parentKind: string | null = null
    if (parentId) {
      const parent = await getOrgUnit(parentId)
      if (!parent) return fail(400, { error: m['api.parentUnitNotFound']() })
      parentKind = parent.kind
    }
    // Shared org-schema placement rule — the SAME validator as the blueprint
    // (seed-time) and the two API create paths, so the rules cannot drift.
    const placementError = validateCreatePlacement(schema, kind, parentKind)
    if (placementError) return fail(400, { error: placementError })

    // The modules the shared services may be used for: level 2 narrowed by level 1 (module-gate.ts).
    const modules = await enqueueModulesForCurrentTenant(locals)
    let unit
    try {
      unit = await createCommittee(
        {
          ...(committeeId ? { id: committeeId } : {}),
          name, description, parentId, kind, kindLabel,
          visibility, wantsMatrixRoom, wantsNextcloudFolder
        },
        { inAnchorTx: (tx, u) => enqueueResources(tx, u.id, wantedSubsystems(u, modules)), completes: committeeId !== null },
      )
    } catch (err) {
      // a refusal of the kernel, the fence or the port: a catalogue sentence, never a code. A write that may have been done carries the committee id for the repeat.
      const failure = rosterWriteFailure(err)
      if (failure) {
        const known = typeof failure.body.committeeId === 'string' ? { committeeId: failure.body.committeeId } : {}
        return fail(failure.status, { error: rosterFailureText(failure), ...(failure.body.outcomeUnknown === true ? { outcomeUnknown: true } : {}), ...known })
      }
      throw err
    }
    const report = await provisionOrgUnit(unit.id)
    await recordAudit(await rosterSource(), {
      userId: user.id, field: 'org_unit.create',
      oldValue: null, newValue: `${unit.id}:${kind}:${report.overall}`
    })

    if (report.overall === 'failed') {
      // Keycloak — the backbone — failed. Do not redirect into a broken unit.
      const kcErr = report.subsystems.find((s) => s.subsystem === 'keycloak')?.error
      // Tear down any external resources that DID get created (e.g. Matrix room / Nextcloud folder)
      // before wiping the DB row. Best-effort: if deprovision itself fails, still clean up the row.
      try { await deprovisionOrgUnit(unit.id) } catch { /* best-effort teardown */ }
      // nothing usable was provisioned; remove the empty row (in kernel mode the kernel unit is archived first)
      try { await deleteCommittee(unit.id) } catch (delErr) {
        console.error('[members/committees/new] the committee could not be removed after the provisioning failure:', delErr instanceof Error ? delErr.name : '')
      }
      return fail(502, { error: m['api.provisioningFailed']({ what: kcErr ?? 'Keycloak' }) })
    }
    // who may read the committee is a decision of its own, recorded as when it is changed later (api/governance/committees/[id])
    await recordNewAudit({ userId: user.id, field: 'org_unit.visibility', oldValue: null, newValue: `${unit.id}:${unit.visibility}:ok` })
    throw redirect(303, `/members/committees/${unit.id}`)
  }
}
