// TRD-196 — the wired erasure service the admin API calls: real hooks, the
// current tenant's enabled modules and DB, and the tenant-DB report store.
import { readConfig } from '$lib/server/config'
import { getDb } from '$lib/server/db'
import { MODULE_MANIFESTS } from '$lib/modules/registry'
import { currentTenantId, getTenant } from '$lib/server/tenant/context'
import {
  KARENZ_LIST_UNAVAILABLE_MODULE_ID,
  karenzErasureModules,
  karenzListUnavailableHook,
  recordKarenzErasure,
} from '$lib/server/module-karenz/erasure'
import { getErasureHook } from '$lib/server/modules/runtime-registry'
import { KERNEL_MODULE_ID, kernelErasureHook } from './kernel-hook'
import { IDENTITY_MODULE_ID, createIdentityErasureHook } from './identity-hook'
import { kernelPersonOf, refuseErasure, tableExists } from './kernel-person'
import type { PgTransaction } from '$lib/server/db/tx'
import { runErasure, STALE_RUN_MS, subjectRef, type ErasureDeps, type ErasureReport } from './orchestrator'
import { createPgReportStore, getErasureReport, listErasureReports } from './report-store'
import { createSubjectResolver } from './subject'
import type { Sql } from '@gremion/db'
import { getKeycloakAdminClientForCurrentTenant } from '$lib/server/keycloak-admin'

/**
 * The ENABLED module ids of the current tenant, the kernel's own step first and
 * the external-identity step second (its remove-ops are queued by the kernel step).
 * Non-toggleable manifests (core, governance) are answered by the kernel step, so
 * they are not listed twice; every other config-enabled id counts, including one no
 * manifest knows (it will report "no erasure hook", never be dropped).
 */
export function enabledModuleIds(modules: Record<string, boolean> = readConfig().modules): string[] {
  const alwaysOn = new Set(MODULE_MANIFESTS.filter((m) => !m.toggleable).map((m) => m.id))
  const ids = new Set<string>([KERNEL_MODULE_ID, IDENTITY_MODULE_ID])
  for (const [id, on] of Object.entries(modules)) if (on && !alwaysOn.has(id)) ids.add(id)
  return [...ids]
}

/**
 * Kernel-applied migrations (migration-ownership.ts CROSS_CUTTING_MIGRATIONS)
 * -> the module whose data table they create. Those tables exist (and may hold
 * the subject) even while the module is OFF; service.test pins the key set.
 */
export const CROSS_CUTTING_MIGRATION_OWNER: Readonly<Record<string, string>> = {
  '0003_calendar_schema.sql': 'calendar',
  '0004_committee_elections.sql': 'elections',
  '0034_deck_board.sql': 'board',
}

type ManifestLike = { id: string; toggleable: boolean; migrations?: readonly string[] }

/**
 * MED-3: the modules an erasure must cover = the ENABLED ones (enabledModuleIds)
 * plus every toggleable module that is OFF now but still holds data, i.e. one of
 * its migrations (own `migrations`, or a kernel-applied cross-cutting file it
 * owns) is in schema_migrations. ON->OFF is RETAIN (module-migrations.ts): the
 * tables and the subject's rows stay, so a disabled module is not "nothing to do".
 */
export function erasureModuleIds(
  modules: Record<string, boolean>,
  applied: ReadonlySet<string>,
  manifests: readonly ManifestLike[] = MODULE_MANIFESTS,
): string[] {
  const ids = new Set(enabledModuleIds(modules))
  for (const m of manifests) {
    if (!m.toggleable || ids.has(m.id)) continue
    const own = (m.migrations ?? []).map((b) => `${b}.sql`)
    const cross = Object.entries(CROSS_CUTTING_MIGRATION_OWNER).filter(([, o]) => o === m.id).map(([f]) => f)
    if ([...own, ...cross].some((f) => applied.has(f))) ids.add(m.id)
  }
  return [...ids]
}

async function appliedMigrations(): Promise<Set<string>> {
  const rows = await getDb()<{ filename: string }[]>`SELECT filename FROM schema_migrations`
  return new Set(rows.map((r) => r.filename))
}

// The identity step runs the reconcile worker's existing drain synchronously
// (tenant-scoped by the request's ALS, unit-locked, idempotent); lazy so the
// worker's cron import is not loaded by every importer of this service.
const identityErasureHook = createIdentityErasureHook({
  drain: async () => {
    const { drainDueMemberOps } = await import('$lib/server/governance/provisioning/worker')
    await drainDueMemberOps()
  },
})

/**
 * True when the TENANT's own database holds data of the id: a membership, a role
 * (history), a caucus seat, a queued remove-op, an earlier erasure report of this
 * tenant, a person in the kernel model, an invite, or a chat poll that waits to act. Used for a subject the realm
 * no longer holds (subject.ts, case 2).
 */
export async function tenantHoldsSubjectData(sql: Sql, tenantId: string, subjectId: string): Promise<boolean> {
  return (await sql.begin(async (raw) => {
    const tx = raw as unknown as PgTransaction
    const [row] = await tx<{ found: boolean }[]>`
      SELECT (
        EXISTS (SELECT 1 FROM org_unit_members WHERE user_keycloak_id = ${subjectId})
        OR EXISTS (SELECT 1 FROM role_assignments WHERE user_keycloak_id = ${subjectId})
        OR EXISTS (SELECT 1 FROM role_assignment_history WHERE user_keycloak_id = ${subjectId})
        OR EXISTS (SELECT 1 FROM caucus_membership WHERE user_keycloak_id = ${subjectId})
        OR EXISTS (SELECT 1 FROM provisioning_member_ops WHERE user_keycloak_id = ${subjectId})
        OR EXISTS (SELECT 1 FROM erasure_report WHERE tenant_id = ${tenantId} AND subject_ref = ${subjectRef(tenantId, subjectId)})
      ) AS found`
    if (row!.found) return true
    if ((await kernelPersonOf(tx, tenantId, subjectId)) !== null) return true
    if (await tableExists(tx, 'public', 'member_invite')) {
      const [invite] = await tx<{ found: boolean }[]>`SELECT EXISTS (SELECT 1 FROM member_invite WHERE kc_user_id::text = ${subjectId}) AS found`
      if (invite!.found) return true
    }
    if (!(await tableExists(tx, 'public', 'poll_action'))) return false
    const [waiting] = await tx<{ found: boolean }[]>`SELECT EXISTS (SELECT 1 FROM poll_action WHERE created_by = ${subjectId}) AS found`
    return waiting!.found
  })) as boolean
}

export function defaultErasureDeps(): ErasureDeps {
  return {
    preflight: (subjectId) => refuseErasure(getDb(), currentTenantId(), subjectId),
    // Module Karenz (Task 12): a module that is switched off for 30 days still holds the person in its
    // external stores (Nextcloud Polls, Matrix), so the modules with a live Karenz row are walked too. A
    // Karenz list that cannot be read is a failing step of its own in the report, never a silent omission.
    enabledModuleIds: async () => {
      const ids = erasureModuleIds(readConfig().modules, await appliedMigrations())
      const karenz = await karenzErasureModules(getTenant())
      return [...new Set([...ids, ...karenz.ids, ...(karenz.unreadable ? [KARENZ_LIST_UNAVAILABLE_MODULE_ID] : [])])]
    },
    hookFor: (id) =>
      id === KERNEL_MODULE_ID
        ? kernelErasureHook
        : id === IDENTITY_MODULE_ID
          ? identityErasureHook
          : id === KARENZ_LIST_UNAVAILABLE_MODULE_ID
            ? karenzListUnavailableHook
            : getErasureHook(id),
    // In-process modules share the tenant pool; a module whose data lives in its own
    // service database reports that itself (its hook returns `skipped`).
    connectionFor: () => {
      try {
        return getDb()
      } catch {
        return null
      }
    },
    resolveSubject: createSubjectResolver({
      getUser: (id) => getKeycloakAdminClientForCurrentTenant().getUser(id),
      hasTenantEvidence: (id) => tenantHoldsSubjectData(getDb(), currentTenantId(), id),
    }),
    store: createPgReportStore(getDb()),
    now: () => new Date(),
  }
}

/**
 * Run an erasure for the current tenant. The subject ID is written to the Karenz erasure ledger FIRST
 * (module_karenz_erasure, id only): a run that fails midway has already erased part of the person, and a
 * module that comes back from a Karenz must replay it. A ledger that cannot be written stops the request
 * before any hook ran, so the retry is safe and nothing is half-done. A request the roster refuses
 * (deps.preflight: the only council admin) stops before the ledger, which a restore replays.
 */
export async function startErasure(
  input: { subjectId: string; requestedBy: string },
  deps: ErasureDeps = defaultErasureDeps(),
  ledger: (subjectId: string) => Promise<void> = (subjectId) => recordKarenzErasure(getDb(), subjectId),
): Promise<ErasureReport> {
  if (typeof input.subjectId === 'string' && input.subjectId.trim() !== '') {
    await deps.preflight?.(input.subjectId)
    await ledger(input.subjectId)
  }
  return runErasure({ tenantId: currentTenantId(), ...input }, deps)
}

/** R33f LOW: close crashed runs before they are read, not only when the next erasure starts. Best effort. */
async function closeStaleRuns(tenantId: string): Promise<void> {
  try {
    const now = Date.now()
    await createPgReportStore(getDb()).sweepStale(tenantId, new Date(now - STALE_RUN_MS), new Date(now))
  } catch (err) {
    console.error('[erasure] stale-run sweep on read failed:', err instanceof Error ? err.message : err)
  }
}

export async function readErasureReport(id: string): Promise<ErasureReport | null> {
  const tenantId = currentTenantId()
  await closeStaleRuns(tenantId)
  return getErasureReport(getDb(), tenantId, id)
}

export async function readErasureReports(opts: { subjectId?: string } = {}): Promise<ErasureReport[]> {
  const tenantId = currentTenantId()
  await closeStaleRuns(tenantId)
  return listErasureReports(getDb(), tenantId, {
    subjectRef: opts.subjectId ? subjectRef(tenantId, opts.subjectId) : undefined,
  })
}
