// src/routes/api/governance/committees/[id]/+server.ts
import { json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { Role } from '$lib/auth/types'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import {
  getOrgUnit, deleteOrgUnit, deleteBoardsAfterCommit,
  listOrgUnitMembers, getChildOrgUnits, isMemberOf, OrgUnitCycleError
} from '$lib/server/governance/org-units-db'
import {
  getOrgUnitDependents, describeOrgUnitDependents, describeCheckUnavailable, askModulesAboutOrgUnit,
  isForeignKeyViolation, OrgUnitCheckUnavailable, orgUnitStillReferenced,
  type ModuleRefCounts
} from '$lib/server/governance/org-unit-dependents'
import { getDb } from '$lib/server/db'
import { canSeeOrgUnit, seesAllGovernance } from '$lib/server/governance/visibility'
import { listRoles } from '$lib/server/governance/governance-db'
import { deprovisionOrgUnit, updateOrgUnitProvisioned } from '$lib/server/governance/provisioning/orchestrator'
import { malformedIdResponse } from '$lib/server/governance/route-ids'
import { forbidden, recordAudit, recordNewAudit, refuse, rosterSource, sourceUnreadable, withWarnings, writeFailure } from '$lib/server/governance/committee-route'
import { deleteCommitteeInKernel } from '$lib/server/governance/committee-delete'
import type { Subsystem } from '$lib/server/governance/provisioning/types'
import { loadOrgSchema, validateCreatePlacement } from '$lib/server/governance/org-schema'
import { renameOrMoveCommittee } from '$lib/server/roster/unit-writer'
import { RosterPortError } from '$lib/server/roster/write-fence'
import { errorToken } from '$lib/server/roster/error-token'
import { m } from '$lib/i18n/paraglide/messages.js'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

const updateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(1000).nullable().optional(),
  visibility: z.enum(['all_members', 'committee_only']).optional(),
  // move: another parent (kernel mode only); null = make it a root where the placement rules allow it
  parentId: z.string().uuid().nullable().optional()
})

export const GET: RequestHandler = async (event) => {
  const { params, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) return forbidden()
  const malformedId = malformedIdResponse(params.id)
  if (malformedId) return malformedId
  // legacy-or-can, not with-roster: a person who reads today still reads in both modes (an unplaced realm member would lose the read under can() alone)
  if (!(await checkRight(event, user, { right: 'idt.members.view', scope: { unit: params.id }, legacy: Role.Member, site: 'gremion-ui/src/routes/api/governance/committees/[id]/+server.ts#GET:GET:1', module: 'kernel', mode: 'legacy-or-can' }))) {
    return forbidden()
  }
  const unit = await getOrgUnit(params.id)
  if (!unit) return json({ success: false, error: 'Not found' }, { status: 404 })
  // R29-F104-KTWIN (kernel twin of F1-FIX-04 / S3#33, operator decision D-3):
  // the detail carries the unit's roster and role holders, so it follows the
  // same rule and the same 404 as the sibling members, roles and history
  // endpoints. The check runs before any roster read, and a hidden unit answers
  // like a missing one. The `children` list is unit LISTING (names only), which
  // stays as it is until the operator decides whether D-3 covers the org chart.
  const isUnitMember = seesAllGovernance(user) ? false : await isMemberOf(params.id, user.id)
  if (!canSeeOrgUnit(user, unit, isUnitMember)) {
    return json({ success: false, error: 'Not found' }, { status: 404 })
  }
  const [members, roles, children] = await Promise.all([
    listOrgUnitMembers(params.id), listRoles(params.id), getChildOrgUnits(params.id)
  ])
  return json({ success: true, data: { ...unit, members, roles, children } })
}

export const PATCH: RequestHandler = async (event) => {
  const { params, request, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) return forbidden()
  const malformedId = malformedIdResponse(params.id)
  if (malformedId) return malformedId
  if (!(await checkRight(event, user, { right: 'idt.structure.manage', scope: { unit: params.id }, legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/api/governance/committees/[id]/+server.ts#PATCH:PATCH:1', module: 'kernel', mode: 'with-roster' }))) {
    return forbidden()
  }
  const parsed = updateSchema.safeParse(await request.json())
  if (!parsed.success) {
    return json({ success: false, error: parsed.error.issues.map((i) => i.message).join(', ') }, { status: 400 })
  }
  const source = await rosterSource()
  if (source === null) return sourceUnreadable()
  const { parentId, ...rest } = parsed.data
  let patch = { ...rest } as { name?: string; description?: string | null; visibility?: 'all_members' | 'committee_only'; parentId?: string | null }
  let moved = false
  if (parentId !== undefined) {
    // a parent change is a new ability of the route and belongs to the kernel model: until the customer is cut over it stays refused
    if (source !== 'kernel') return refuse('roster_not_cut_over', 409)
    const unit = await getOrgUnit(params.id)
    if (!unit) return json({ success: false, error: 'Not found' }, { status: 404 })
    if (parentId !== unit.parent_id) {
      let parentKind: string | null = null
      if (parentId !== null) {
        if (parentId === params.id) return refuse('org_unit_cycle', 409)
        const parent = await getOrgUnit(parentId)
        if (!parent) return json({ success: false, error: m['api.parentUnitNotFound']() }, { status: 400 })
        parentKind = parent.kind
      }
      // the same placement rule as the create paths
      const placementError = validateCreatePlacement(await loadOrgSchema(), unit.kind, parentKind)
      if (placementError) return json({ success: false, error: placementError }, { status: 400 })
      patch = { ...patch, parentId }
      moved = true
    }
  }
  // The visibility decides who reads what of the committee (governance/visibility.ts), so its change is recorded with the value before it. Read before the
  // kernel is asked: a read that fails must not leave the kernel changed and the mirror not.
  const visibilityBefore = patch.visibility === undefined ? null : ((await getOrgUnit(params.id))?.visibility ?? null)
  // KERNEL FIRST for a new name or a new parent: the kernel model owns structure; the anchor row is its mirror. Description and visibility never call the
  // kernel. Every name change goes through the fence, which reads the source fresh: the cached `source` above never decides whether the kernel is asked.
  let decided: 'app' | 'kernel' = 'app'
  if (patch.name !== undefined || moved) {
    try {
      decided = await renameOrMoveCommittee(params.id, { ...(patch.name !== undefined ? { name: patch.name } : {}), ...(moved ? { parentId: patch.parentId as string | null } : {}) })
    } catch (err) {
      const failure = writeFailure(err)
      if (failure) return failure
      throw err
    }
  }
  // a new name is carried to the unit's external resources (its Nextcloud folder is renamed with it)
  let updated
  try {
    updated = await updateOrgUnitProvisioned(params.id, patch)
  } catch (err) {
    if (err instanceof OrgUnitCycleError) return refuse('org_unit_cycle', 409)
    // the kernel accepted and the mirror did not: say so. The same PATCH again finds the kernel done and completes the mirror.
    if (decided === 'kernel') {
      console.error(`[committee PATCH] the kernel model was changed but the anchor mirror could not be written (code mirror_write_failed, ${errorToken(err)})`)
      return writeFailure(new RosterPortError('mirror_write_failed', { kernelDone: 'true' }))!
    }
    throw err
  }
  if (!updated) return json({ success: false, error: 'Not found' }, { status: 404 })
  if (patch.visibility !== undefined) {
    // written for every request that sets it, so no change is ever left out
    await recordNewAudit({ userId: user.id, field: 'org_unit.visibility', oldValue: visibilityBefore, newValue: `${params.id}:${patch.visibility}:ok` })
  }
  await recordNewAudit({
    userId: user.id, field: 'org_unit.update', oldValue: null,
    newValue: `${params.id}:${[patch.name !== undefined ? 'name' : null, moved ? 'parent' : null, patch.description !== undefined ? 'description' : null, patch.visibility !== undefined ? 'visibility' : null].filter(Boolean).join(',')}:ok`
  })
  return json(withWarnings({ success: true, data: updated }))
}

/** Thrown inside the delete transaction: roll it back and answer with `response`. */
class RollbackWith extends Error {
  constructor(readonly response: Response) {
    super('rollback')
  }
}

export const DELETE: RequestHandler = async (event) => {
  const { params, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) return forbidden()
  const malformedId = malformedIdResponse(params.id)
  if (malformedId) return malformedId
  if (!(await checkRight(event, user, { right: 'idt.structure.manage', scope: { unit: params.id }, legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/api/governance/committees/[id]/+server.ts#DELETE:DELETE:1', module: 'kernel', mode: 'with-roster' }))) {
    return forbidden()
  }
  const signInAgain = requireRecentSignIn(locals)
  if (signInAgain) return signInAgain
  const unit = await getOrgUnit(params.id)
  if (!unit) return json({ success: false, error: 'Not found' }, { status: 404 })

  // Installed modules (board, calendar, finance) are asked first, outside the transaction:
  // their data can live in a database of their own. A module that is installed and cannot
  // answer stops the delete; "no answer" is never read as "nothing".
  let modules: ModuleRefCounts
  try {
    modules = await askModulesAboutOrgUnit(params.id)
  } catch (err) {
    if (!(err instanceof OrgUnitCheckUnavailable)) throw err
    return json({ success: false, error: describeCheckUnavailable(err.what) }, { status: 503 })
  }

  const source = await rosterSource()
  if (source === null) return sourceUnreadable()
  // the services whose resource was not deleted (held by another unit too, or a group of the platform): said in the answer
  const kept: Subsystem[] = []
  if (source === 'kernel') {
    // KERNEL MODE: the order of committee-delete.ts (every step that can still refuse comes before the first destruction outside the database)
    let refusal: Response | null
    try {
      refusal = await deleteCommitteeInKernel(params.id, modules, kept)
    } catch (err) {
      const failure = writeFailure(err)
      if (failure) return failure
      throw err
    }
    if (refusal) return refusal
  } else {
    // The database comes first. One transaction locks the unit row (a record that points at
    // it has to wait), counts what hangs on it, DELETEs the row (a foreign key nobody
    // anticipated fails right here) and only then tears the external resources down, with
    // the transaction still open. A refusal, a failed teardown or a crash rolls the delete
    // back and leaves the Keycloak group, the Nextcloud folder and the Matrix room as they
    // were; nothing is answered 409 after something external is already gone.
    try {
      await getDb().begin(async (tx) => {
        const locked = await tx`SELECT id FROM org_units WHERE id = ${params.id} FOR UPDATE`
        if (locked.length === 0) throw new RollbackWith(json({ success: false, error: 'Not found' }, { status: 404 }))

        const stillThere = describeOrgUnitDependents(await getOrgUnitDependents(tx, params.id, modules))
        if (stillThere) throw new RollbackWith(json({ success: false, error: stillThere }, { status: 409 }))

        try {
          await deleteOrgUnit(tx, params.id) // CASCADE clears the unit's own rows (org-unit-dependents.ts)
        } catch (err) {
          if (!isForeignKeyViolation(err)) throw err
          throw new RollbackWith(json({ success: false, error: orgUnitStillReferenced() }, { status: 409 }))
        }

        const report = await deprovisionOrgUnit(params.id)
        if (report.subsystems.some((s) => s.status === 'failed')) {
          // Keep the unit so the teardown can be retried: the rollback puts the row back.
          throw new RollbackWith(
            json({ success: false, error: m['api.tearingDownIndividualServices'](), data: { report } }, { status: 207 })
          )
        }
        kept.push(...report.subsystems.filter((s) => s.kept).map((s) => s.subsystem))
      })
    } catch (err) {
      if (err instanceof RollbackWith) return err.response
      // the flag moved to kernel between the read above and the lock: the roster fence refuses the anchor delete by code
      const failure = writeFailure(err)
      if (failure) return failure
      throw err
    }
  }
  // The unit is gone for good. Boards kept in the board module's own database go now.
  await deleteBoardsAfterCommit(params.id)
  await recordAudit(source, {
    userId: user.id, field: 'org_unit.delete', oldValue: unit.name, newValue: params.id
  })
  return json(withWarnings({ success: true, data: kept.length > 0 ? { kept } : null }))
}
