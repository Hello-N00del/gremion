// src/lib/server/tenant/provisioner/lifecycle.ts
// P2.1c (T17, §8.7) — the tenant DELETE lifecycle: crypto-shred-on-delete with a
// crypto-shred-FIRST ordering (design `2026-06-08-pillar2-tenancy-design.md`
// §3-step-9 / §7.9 / R8). PURE orchestration over INJECTED dependencies (a secret
// shredder, a DB-drop executor, the KC realm-delete, registry fns) so the
// fail-closed ordering is unit-testable with fully-mocked subsystems; the CLI
// (scripts/tenant-provision.ts cmdDelete) supplies the live deps.
//
// The §8.7 contract (design §3-step-9): `delete` destroys the per-tenant backup
// key FIRST — that instantly crypto-shreds EVERY backup the tenant ever wrote (the
// key is the §7.9 exactly-one canonical location) — THEN drops the data-plane DB +
// role, THEN each deployed leaf module's catalog row and slug database, THEN deletes
// the realm, THEN marks NC/Matrix for MANUAL teardown (silo
// satellites this operator script cannot reach), and FINALLY tombstones the row
// `status='deleted'`. Identifier reuse is forbidden on delete (§7.8,
// subdomain-takeover defence): the tombstone is terminal — a re-provision of a
// deleted slug refuses (guarded in pipeline.provisionTenant), and re-running
// delete on a tombstoned row is a terminal-safe no-op.
//
// Resumability: the row is flipped to 'deleting' BEFORE the first destructive
// step, so a crash mid-sequence leaves a VISIBLE, resumable state in the control
// plane (the row is not 'active', so the resolver 404s it — no stale resolution).
// A re-run from 'deleting' replays every step; each step is idempotent and
// terminal-safe (re-shredding an already-shredded key is harmless; DROP … IF
// EXISTS; DELETE realm tolerates 404), so re-runs converge on 'deleted'.
//
// suspend/resume are the trivial status flips that ALSO evict the runtime — they
// route through registry.updateTenantStatus (the ONE lifecycle seam, P2.1b T8),
// which is wired directly in the CLI (cmdStatusFlip); this module owns only the
// multi-step DELETE that needs the shred/drop/realm-delete ordering.
import { validateSlug } from '$lib/server/tenant/slug'
import { PROVISIONER_SECRET_CLIENTS } from './realm-doc'
import { tenantSecretHostPath } from '$lib/server/tenant/secrets'
import type { Tenant, TenantStatus, TenantSubsystem } from '$lib/server/tenant/registry'

/** Host-side DB admin executor for the delete path — drops the customer's
 *  kernel database t_<hex32>__kernel and ALL THREE of its roles (owner, app,
 *  purger): the inverse of @gremion/tenant-store/lifecycle ensureKernelDatabase
 *  (TASK-043 Q3; the pre-TASK-043 t_<slug> database and its one LOGIN owner are
 *  gone with the provisioner that made them). */
export interface DeleteDbExecutor {
  /** Idempotent: DROP DATABASE … WITH (FORCE) when present, then the three roles. */
  dropKernelDatabase(tenantId: string): Promise<void>
  /** TASK-084-a: idempotent: DROP DATABASE t_<hex32>__governance WITH (FORCE), then its three roles
   *  (a customer made before the governance server existed has neither: a no-op). Required: phase A
   *  makes the database for every customer, so a delete that cannot drop it must not compile. */
  dropGovernanceDatabase(tenantId: string): Promise<void>
}

/** Client secret files a pre-TASK-043 provisioner wrote for clients no template
 *  carries (PROVISIONER_SECRET_CLIENTS shrank, Q11). Still SHREDDED on delete, so
 *  a tenant made before the shrink leaves no credential behind. */
export const LEGACY_SECRET_CLIENTS = ['nextcloud', 'helios', 'helios-voter'] as const

/** The KC Admin-API surface the delete path needs (realm teardown). */
export interface DeleteKc {
  /** Idempotent: DELETE /admin/realms/<realm>; a 404 (already gone) is a no-op. */
  deleteRealm(realm: string): Promise<void>
}

/** The registry surface the delete path needs (real registry.ts fns, or mocks). */
export interface DeleteRegistry {
  getTenantBySlug(slug: string): Promise<Tenant | null>
  updateTenantStatus(tenantId: string, status: TenantStatus): Promise<Tenant | null>
  markTenantResourceFailed(tenantId: string, subsystem: TenantSubsystem, error: string): Promise<void>
  evictTenantRuntime(tenantId: string): void
}

/** The per-customer data of one leaf module (content, publishing, finance) on its own Postgres server: the
 *  slug database <prefix><slug> and the customer's row in the leaf control database's tenant_catalog.
 *  Both operations are idempotent, so a re-run after a partial delete is safe. */
export interface LeafShredExecutor {
  /** Idempotent: remove the customer's catalog row (a missing row, control database or table is zero rows). */
  deleteCatalogRow(tenantId: string): Promise<number | void>
  /** Idempotent: drop the slug database; true when it existed. */
  dropDatabase(slug: string): Promise<boolean>
  /** Release the connection this executor holds. */
  close?(): Promise<void>
}

/** What delete knows about one leaf module on this install, decided before anything is changed.
 *  ready: the module is deployed and its server has a usable admin credential (open() connects lazily);
 *  not-deployed: the module is not part of this install, named in the result;
 *  no-credential: the module is deployed but its server cannot be reached with a credential: delete refuses. */
export type LeafShredPlan =
  | { module: string; state: 'ready'; open(): LeafShredExecutor }
  | { module: string; state: 'not-deployed'; detail: string }
  | { module: string; state: 'no-credential'; detail: string }

/** One line of the delete result: what happened to one module's per-customer data.
 *  dropped: removed by this delete; not-deployed: the module is not on this install, nothing was looked for;
 *  manual: a service this script cannot reach, torn down by hand (see the runbook). */
export interface LeafOutcome {
  module: string
  kind: 'dropped' | 'not-deployed' | 'manual'
  detail: string
}

export interface DeleteDeps {
  /** Crypto-shred: securely delete the given HOST secret-file paths. Idempotent
   *  (a missing path is a no-op) so a re-run after a partial shred is safe. */
  shredSecretFiles(paths: readonly string[]): Promise<void>
  db: DeleteDbExecutor
  kc: DeleteKc
  registry: DeleteRegistry
  /** The HOST root for per-tenant secret files (mirrors tenantSecretHostPath). */
  tenantSecretsDir: string
  /** TASK-084-a: the directory of the per-customer governance credential files (<hex32>, never under
   *  tenantSecretsDir); the customer's file is shredded with the other secrets. Required, like the
   *  database drop: delete never reports DELETED while a governance credential file may survive. */
  governanceSecretsDir: string
  /** One plan per leaf module the install may run. Required, like the database drops: a delete that
   *  cannot say what happens to a leaf must not compile. A leaf whose plan is `no-credential` refuses the
   *  delete before anything is changed; a real failure of a `ready` leaf aborts the delete before the
   *  tombstone, leaving the tenant in 'deleting' and the delete retryable. */
  leaves: readonly LeafShredPlan[]
}

export interface DeleteResult {
  slug: string
  /** True when this run actually performed the destructive sequence; false when
   *  the tenant was already a tombstone (terminal-safe no-op). */
  shredded: boolean
  /** The host secret paths that were shredded (empty on the no-op path). */
  shreddedPaths: readonly string[]
  /** Per module: what was dropped, what is not deployed here, what stays a manual teardown
   *  (empty on the no-op path). */
  outcomes: readonly LeafOutcome[]
}

/** The lines a delete report must carry for everything it did not remove itself. */
export function formatDeleteResiduals(outcomes: readonly LeafOutcome[]): string[] {
  return outcomes.filter((o) => o.kind !== 'dropped').map((o) => `${o.module}: ${o.kind === 'manual' ? 'manual teardown' : 'not deployed'} (${o.detail})`)
}

/**
 * Translate a per-tenant `file:` secret REF to its HOST path, or null for a
 * non-file ref (e.g. an `env:` ref — nothing to shred). Reuses
 * tenantSecretHostPath so the shred target is the SAME path the backup script
 * (T16) and provisioner (T10) write.
 */
function hostPathForRef(ref: string | null | undefined): string | null {
  if (!ref || !ref.startsWith('file:')) return null
  return tenantSecretHostPath(ref)
}

/**
 * Collect EVERY per-tenant secret-file host path to crypto-shred for `tenant`:
 * the backup key FIRST (the §7.9 exactly-one location — shredding it voids all
 * backups), then the data-plane DB credential and every confidential-client
 * secret, so no live credential outlives the tenant. Deterministic file names
 * mirror pipeline.provisionTenant; refs that are not `file:` (`env:` refs)
 * contribute nothing. De-duplicated, backup key first.
 */
function shredTargets(tenant: Tenant, tenantSecretsDir: string): string[] {
  const root = tenantSecretsDir.replace(/\/$/, '')
  const fromName = (name: string) => `${root}/${name}`
  const paths: string[] = []
  // (1) the backup key FIRST — the crypto-shred that voids all backups. Resolve it
  // BOTH via the registry ref (the §7.9 exactly-one-location source of truth) AND
  // via the deterministic name on the PASSED tenantSecretsDir: tenantSecretHostPath
  // resolves the ref RELATIVE to CWD (`./secrets/tenants`), which silently misses
  // the real absolute file when the CLI runs from a different CWD (e.g. under
  // `pnpm -C gremion-ui`) — leaving the key un-shredded and §7.9 violated. The
  // name-based path uses the same absolute base as the db/client secrets below.
  const keyPath = hostPathForRef(tenant.backupKeyRef)
  if (keyPath) paths.push(keyPath)
  paths.push(fromName(`tenant_${tenant.slug}_backup_key`))
  // (2) the data-plane DB credential + every confidential-client secret. These
  // are deterministic per-tenant file names (pipeline.provisionTenant), placed
  // here directly so a ref the registry never stored (e.g. extra clients) is
  // still covered by the slug-derived name set.
  paths.push(fromName(`tenant_${tenant.slug}_db`))
  for (const client of [...PROVISIONER_SECRET_CLIENTS, ...LEGACY_SECRET_CLIENTS]) {
    paths.push(fromName(`tenant_${tenant.slug}_client_${client}`))
  }
  // De-dup while preserving order (the backup key stays first).
  return [...new Set(paths)]
}

/**
 * Crypto-shred-on-delete (§8.7). See the file header for the full contract.
 * Order: status->deleting → KEY SHRED (first) → DB drop → realm delete → NC/Matrix
 * marked for manual teardown → tombstone status='deleted' + evict runtime.
 * Idempotent + resumable; a tombstoned slug is a terminal-safe no-op (§7.8 —
 * the slug is never reusable). TASK-042: every tenant is deletable, a slug
 * spelled `default` included (TRD-042 [D R15-2]: there is no bootstrap tenant).
 */
export async function deleteTenant(slugInput: string, deps: DeleteDeps): Promise<DeleteResult> {
  // (0) slug guard before ANY subsystem touch.
  const v = validateSlug(slugInput)
  if (!v.ok) throw new Error(`invalid slug "${slugInput}": ${v.reason}`)
  const slug = v.slug

  const tenant = await deps.registry.getTenantBySlug(slug)
  if (!tenant) throw new Error(`unknown tenant "${slug}"`)

  // (0b) §7.8 tombstone is terminal — a re-run on an already-deleted tenant is a
  // no-op (the destructive work is done; the slug stays reserved forever).
  if (tenant.status === 'deleted') {
    return { slug, shredded: false, shreddedPaths: [], outcomes: [] }
  }

  // (0c) the governance credential file is shredded with the rest: an empty directory would skip it
  // silently and leave a live credential behind, so it is refused before the first change.
  if (!deps.governanceSecretsDir.trim()) throw new Error('deleteTenant: governanceSecretsDir is empty (the per-customer governance credential would not be shredded)')

  // (0d) a leaf module that is deployed here but cannot be reached with a credential would keep its customer
  // database, so the delete is refused, naming the module, before the first change.
  for (const leaf of deps.leaves) {
    if (leaf.state === 'no-credential') throw new Error(`deleteTenant: the ${leaf.module} server is deployed but has no usable admin credential (${leaf.detail}); nothing was changed`)
  }

  const tenantId = tenant.id

  // (1) flip to 'deleting' BEFORE the first destructive step, so a mid-sequence
  // crash leaves a VISIBLE resumable state (the resolver already 404s non-active
  // rows). Idempotent — a re-run from 'deleting' just re-sets it.
  await deps.registry.updateTenantStatus(tenantId, 'deleting')

  // (2) CRYPTO-SHRED FIRST — destroy the per-tenant backup key (voids all backups
  // instantly) plus every live per-tenant credential file. Idempotent: shredding
  // an already-gone file is a no-op, so a re-run is terminal-safe.
  const shreddedPaths = shredTargets(tenant, deps.tenantSecretsDir)
  shreddedPaths.push(`${deps.governanceSecretsDir.replace(/[/\\]+$/, '')}/${tenantId.replaceAll('-', '')}`)
  await deps.shredSecretFiles(shreddedPaths)

  // (3) drop the kernel database t_<hex32>__kernel and its three roles
  // (idempotent). The name follows the tenant ID, never the slug (TASK-043 Q3).
  await deps.db.dropKernelDatabase(tenantId)

  // (3a) TASK-084-a: the governance database t_<hex32>__governance and its three roles (idempotent).
  // A throw aborts the delete before the tombstone, like the leaf shred below.
  await deps.db.dropGovernanceDatabase(tenantId)

  // (3b) leaf shred, per deployed leaf module: the customer's catalog row first, then its slug database.
  // The row goes first because the leaf's background loops walk the catalog and open a database for every
  // row they find; with the row gone nothing recreates the database that is about to be dropped. A missing
  // row or database is a no-op, so a real throw is a genuine failure (connection, permission) and aborts
  // the delete before the tombstone, naming the module. The tenant stays in 'deleting' and a re-run repeats
  // the step.
  const outcomes: LeafOutcome[] = []
  for (const leaf of deps.leaves) {
    if (leaf.state === 'not-deployed') {
      outcomes.push({ module: leaf.module, kind: 'not-deployed', detail: leaf.detail })
      continue
    }
    if (leaf.state !== 'ready') continue
    const executor = leaf.open()
    try {
      await executor.deleteCatalogRow(tenantId)
      const existed = await executor.dropDatabase(slug)
      outcomes.push({ module: leaf.module, kind: 'dropped', detail: existed ? 'database dropped' : 'no database was present' })
    } catch (err) {
      throw new Error(`deleteTenant: the ${leaf.module} leaf could not be shredded (${err instanceof Error ? err.message : 'unknown error'}); the tenant stays in 'deleting', re-run delete ${slug} after fixing it`, { cause: err })
    } finally {
      await executor.close?.().catch(() => undefined)
    }
  }

  // (4) delete the realm (idempotent: 404 tolerated).
  await deps.kc.deleteRealm(tenant.realmName)

  // (5) NC/Matrix are silo satellites the operator script cannot reach — flag them
  // for MANUAL teardown in the ledger (the runbook documents the residual).
  await deps.registry.markTenantResourceFailed(tenantId, 'nextcloud', 'crypto-shred delete: manual teardown required')
  await deps.registry.markTenantResourceFailed(tenantId, 'matrix', 'crypto-shred delete: manual teardown required')
  outcomes.push(
    { module: 'nextcloud', kind: 'manual', detail: "the install's shared Nextcloud: files, polls, CalDAV collection" },
    { module: 'matrix', kind: 'manual', detail: "the install's shared Synapse: the customer's chat spaces" },
  )

  // (6) TOMBSTONE — status='deleted' (terminal; the slug stays reserved, §7.8) and
  // evict the runtime (updateTenantStatus also evicts, but evict again so a CLI
  // mock of updateTenantStatus that skips eviction still drops the handles).
  await deps.registry.updateTenantStatus(tenantId, 'deleted')
  deps.registry.evictTenantRuntime(tenantId)

  return { slug, shredded: true, shreddedPaths, outcomes }
}
