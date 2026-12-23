// src/lib/server/tenant/provisioner/customer-adapters.ts
// TASK-043: gremion-ui's implementations of the @gremion/provisioning ports
// that need $lib -- the control registry, the tenant config file, Keycloak,
// the kernel data plane (gremion-ui's OWN migrator, Q3/Q21), the first body
// (the org-unit projection, Q8), the domain binding and the broker account.
// The order and the post-conditions live in the package; every function here
// reads before it writes, so a rerun over a completed customer mutates nothing.
//
// Runs in the tenant-create one-shot (scripts/tenant-provision.ts), never in
// the app process.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import postgres from 'postgres'
import { checkTenantHostDns, type EdgeAddresses } from '@gremion/edge-routers'
import { ensureTenantAccount, withPlatformIdentities } from '@gremion/nats-auth'
import type { AdminSpec, BoardLocationPort, ControlRow, CustomerRef, GovernancePostCondition, KernelPostCondition, ProvisioningDeps, RosterPort, SmtpReadBack } from '@gremion/provisioning'
import {
  bindGovernanceDatabase,
  ensureGovernanceDatabase,
  ensureKernelAppReaderFor,
  ensureKernelAuditAppendOnly,
  ensureKernelDatabase,
  ensureKernelPurgeGrants,
  governanceDbName,
  governancePostCondition,
  governanceRoles,
  kernelAuditAppendOnlyProblems,
  kernelDbName,
  kernelRoles,
  migrateGovernanceDatabase,
  type ModuleServer,
  type PurgeServer,
} from '@gremion/tenant-store/lifecycle'
import type { ModuleManifest } from '$lib/modules/types'
import { runMigrations } from '$lib/server/db'
import { createOrgUnit, type OrgUnit } from '$lib/server/governance/org-units-db'
import { provisionOrgUnit } from '$lib/server/governance/provisioning/orchestrator'
import { DEFAULT_BLUEPRINT_REF } from '$lib/server/seed/blueprint-registry'
import { createKeycloakSubsystem } from '$lib/server/governance/provisioning/subsystems/keycloak'
import type { Adapters, ProvisioningSubsystem } from '$lib/server/governance/provisioning/types'
import { runWithTenant, getTenant } from '$lib/server/tenant/context'
import {
  addTenantDomain,
  configPathForTenant,
  contextForProvisioningTenant,
  ensureTenantResource,
  evictTenantRuntime,
  getTenantById,
  getTenantBySlug,
  markTenantResourceOk,
  primaryHostForTenant,
  registerTenant,
  resolveTenantById,
  resumeTenant,
  suspendTenant,
  updateTenantStatus,
  type Tenant,
  type TenantInput,
} from '$lib/server/tenant/registry'
import { getDb } from '$lib/server/db'
import { assertBoardLocationModule, setBoardLocationModule } from './board-location-flag'
import { adoptKernelRoster } from './kernel-adoption'
import { KcProvisionApi } from './kc-admin-api'
import { assertBrandIdentityComplete, materializeConfig } from './materialize'
import { ADMIN_CLIENT_ID, GREMION_ADMIN_SA_REALM_ROLES, ACCOUNT_CONSOLE_CLIENT_ID, UPDATE_EMAIL_ACTION, UPDATE_EMAIL_ACTION_CONFIG } from './pipeline'
import { withKernelAuditCheck, type ReconcileReport } from './reconcile'
import { buildTenantRealmDoc, issuerForTenant, kcInternalForTenant, PROVISIONER_SECRET_CLIENTS } from './realm-doc'

/** The container path per-tenant secrets live at (D-SECMOUNT). */
export const CONTAINER_SECRETS_PREFIX = '/run/secrets/tenants'

export interface CustomerAdapterOptions {
  /** DOMAIN: the apex the base realm template's exact URIs reference. */
  apexDomain: string
  /** AUTH_KEYCLOAK_INTERNAL-derived base for the realm's kc_internal. */
  kcInternalBase?: string
  /** Where this process writes the tenant secret files (TENANT_SECRETS_DIR). */
  tenantSecretsDir: string
  /** DATABASE_URL: the runtime pooler authority a tenant's db secret uses. */
  runtimeDatabaseUrl: string
  /** The kernel server's POSTGRES_USER, DIRECT (never the pooler). */
  kernelAdminUrl: string
  /** TASK-084-a: the governance server's POSTGRES_USER, DIRECT (never the pooler). */
  governanceAdminUrl: string
  /**
   * TASK-084-a: where the per-customer governance credential files are written
   * (the container path of the rw mount, GOVERNANCE_SECRETS_DIR): a directory
   * of its own, never TENANT_SECRETS_DIR, whose read-only mounts reach three
   * other containers. The files are 0600 and owned by this process; handing
   * them to the governance image's uid is 084-b (GOVERNANCE_SECRETS_UID, DV4).
   */
  governanceSecretsDir: string
  /** TASK-084-a: services/governance/migrations as shipped in this image. */
  governanceMigrationsDir: string
  /** TASK-084-a: the release this run ships (ledger release_ref). */
  releaseRef: string
  /** The operator's --config (the tenant's vertical config, brand identity included). */
  configFile: string
  /** The first body's display name (Q8). */
  bodyName: string
  /** The edge's public addresses for the DNS pre-flight; null = the operator switched it off. */
  edge: EdgeAddresses | null
  /** The storage root (<root>/<tenant id>/...), or null when this container mounts none. */
  storageRoot: string | null
  manifests: ModuleManifest[]
  loadBaseRealm(): Record<string, unknown>
  genSecret(): string
  writeSecretFile(hostPath: string, value: string): Promise<void>
  /** TASK-084-a: a governance credential file, 0600, written atomically; the CLI's (no hand-over to the tenant reader). */
  writeGovernanceSecretFile(hostPath: string, value: string): Promise<void>
  /** Writes the tenant's config.json atomically (the CLI's writer: this module
   *  holds no write-capable fs call, check-storage-seam s3). */
  writeConfigFile(path: string, text: string): void
  /** #49: hands an EXISTING tenant config (and its slug dir) to the reader; the CLI's. Required: an
   *  unwired repair would silently leave a root-owned config behind. */
  repairConfigOwner(path: string): void
  /** Creates a 0700 directory; the CLI's (same reason). */
  makePrivateDir(dir: string): void
  kc: KcProvisionApi
  /** Admin-assisted SA-role bootstrap (see pipeline.ts ProvisionDeps.adminKc). */
  adminKc?: Pick<KcProvisionApi, 'assignServiceAccountRealmRoles'>
  log?: (line: string) => void
}

const secretName = {
  db: (slug: string) => `tenant_${slug}_db`,
  backupKey: (slug: string) => `tenant_${slug}_backup_key`,
  client: (slug: string, client: string) => `tenant_${slug}_client_${client}`,
}
const containerRef = (name: string) => `file:${CONTAINER_SECRETS_PREFIX}/${name}`

/** The password of the customer's own app login, from its database secret under `tenantSecretsDir`; null: there is none. */
export function appLoginPassword(tenantSecretsDir: string, slug: string): string | null {
  const path = `${tenantSecretsDir.replace(/\/$/, '')}/${secretName.db(slug)}`
  if (!existsSync(path)) return null
  return decodeURIComponent(new URL(readFileSync(path, 'utf-8').trim()).password) || null
}

/** scheme://authority and ?query of a postgres url, with the credentials dropped. */
function authorityOf(url: string, what: string): { scheme: string; hostPort: string; query: string } {
  const m = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/?#]+)[^?#]*(\?[^#]*)?/i.exec(url)
  if (!m) throw new Error(`${what}: cannot parse scheme and authority`)
  return { scheme: m[1]!, hostPort: m[2]!, query: m[3] ?? '' }
}

/**
 * What the admin sets on a customer's kernel database once the kernel chain created its tables
 * (provisioning time; reconcile re-asserts the second half):
 *   1. the purger's SELECT, DELETE on exactly the purge tables (PURGE_RULES);
 *   2. TASK-033-a: audit_log is a governance record (RC-GOV-CHAIN), append-only for the app and the
 *      owner, and the chain anchor read-only. No timer purges it.
 * The second is a hard requirement of a provisioned customer: a missing audit_log or a privilege that
 * is still held after the REVOKE fails the step instead of leaving the record deletable.
 */
export async function ensureKernelPostMigrationPrivileges(server: PurgeServer, tenantId: string, log: (line: string) => void): Promise<void> {
  const dbName = kernelDbName(tenantId)
  const g = await ensureKernelPurgeGrants(server, tenantId)
  if (g.absent.length) log(`kernel database ${dbName}: purge tables not created by the kernel chain: ${g.absent.join(', ')}`)
  const a = await ensureKernelAuditAppendOnly(server, tenantId)
  if (a.absent.length) {
    throw new Error(`kernel database ${dbName}: ${a.absent.join(', ')} not created by the kernel chain: the audit record cannot be made append-only`)
  }
  const problems = await kernelAuditAppendOnlyProblems(server, tenantId)
  if (problems.length) throw new Error(`kernel database ${dbName}: audit record is not append-only after the REVOKE: ${problems.join('; ')}`)
  log(`kernel database ${dbName}: audit record append-only (${a.revoked.join(', ')})`)
  // User management (U3): the app role's explicit access to the kernel model (idt.*). On a new customer the
  // kernel-api chain runs AFTER this step, so its tables may not exist yet: they are named, not fatal, and
  // reconcile grants them once they do (the same call, the `kernel-app-reader` check).
  const r = await ensureKernelAppReaderFor(server, tenantId)
  log(
    r.absent.length
      ? `kernel database ${dbName}: app reader on idt: ${r.absent.length} table(s) not created yet (reconcile grants them after the kernel-api chain)`
      : `kernel database ${dbName}: app reader asserted on idt`,
  )
}

/**
 * TASK-033-a: the reconcile verb's DB-level half. The realm report gains the `audit-append-only` check, read from
 * (verify) and re-asserted in (apply) THIS tenant's kernel database through the same tenant-store functions the
 * provisioning step uses. scripts/tenant-provision.ts reconcileOne is the only caller; reconcile-wiring.test.ts
 * keeps it that way.
 */
export function reconcileKernelAudit(report: ReconcileReport, server: PurgeServer, tenantId: string, verifyOnly: boolean): Promise<ReconcileReport> {
  return withKernelAuditCheck(
    report,
    {
      // requirePresent: reconcile runs after the kernel chain, so an absent audit table is a problem (as it is fatal at provisioning)
      problems: () => kernelAuditAppendOnlyProblems(server, tenantId, { requirePresent: true }),
      repair: async () => {
        const { absent } = await ensureKernelAuditAppendOnly(server, tenantId)
        // never discard `absent`: a table the REVOKE could not reach is a failed repair, not a clean one
        if (absent.length) throw new Error(`${absent.join(', ')} not created by the kernel chain: the audit record cannot be made append-only`)
      },
    },
    verifyOnly,
  )
}

/** The runtime DATABASE_URL goes through PgBouncer (the pooled stack: pgbouncer-<stack>:6432). */
function isPooled(runtimeDatabaseUrl: string): boolean {
  const hostPort = authorityOf(runtimeDatabaseUrl, 'DATABASE_URL').hostPort
  return /pgbouncer/i.test(hostPort) || hostPort.endsWith(':6432')
}

function dbUrl(base: string, user: string, password: string, db: string, extraQuery = ''): string {
  const a = authorityOf(base, 'database url')
  const q = [a.query.replace(/^\?/, ''), extraQuery].filter(Boolean).join('&')
  return `${a.scheme}://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${a.hostPort}/${db}${q ? `?${q}` : ''}`
}

/**
 * The kernel server behind KERNEL_PG_ADMIN (ModuleServer shape, for
 * ensureKernelDatabase; `login` for the purge run, which logs in AS each
 * customer's purger role instead of SET ROLE inside this superuser's session).
 */
export function kernelServer(adminUrl: string): PurgeServer & { close(): Promise<void> } {
  const admin = postgres(adminUrl, { max: 2, onnotice: () => {}, connect_timeout: 15 })
  const pools: postgres.Sql[] = []
  return {
    admin,
    open(database) {
      const u = new URL(adminUrl)
      u.pathname = `/${database}`
      // the superuser inside a CUSTOMER database: search_path as a startup parameter overrides the
      // owner's ALTER DATABASE SET (a planted public.format would otherwise run as the superuser)
      const sql = postgres(u.toString(), { max: 2, onnotice: () => {}, connect_timeout: 15, connection: { search_path: 'pg_catalog' } })
      pools.push(sql)
      return sql
    },
    login(database, user, password) {
      const u = new URL(adminUrl)
      u.username = encodeURIComponent(user)
      u.password = encodeURIComponent(password)
      u.pathname = `/${database}`
      // search_path as a startup parameter overrides an ALTER DATABASE SET by the customer's owner
      const sql = postgres(u.toString(), { max: 1, onnotice: () => {}, connect_timeout: 15, fetch_types: false, connection: { search_path: 'pg_catalog' } })
      pools.push(sql)
      return sql
    },
    async close() {
      await Promise.all([admin, ...pools].map((s) => s.end({ timeout: 5 }).catch(() => {})))
    },
  }
}

/**
 * The governance server behind GOVERNANCE_PG_ADMIN_FILE (ModuleServer shape):
 * `open` pins search_path for the admin, and starts the session AS a role when
 * one is given (the owner for the migration, as enableModule does).
 */
export function governanceServer(adminUrl: string): ModuleServer & { close(): Promise<void> } {
  const admin = postgres(adminUrl, { max: 2, onnotice: () => {}, connect_timeout: 15 })
  const pools: postgres.Sql[] = []
  return {
    admin,
    open(database, options) {
      const u = new URL(adminUrl)
      u.pathname = `/${database}`
      const sql = postgres(u.toString(), {
        max: 2,
        onnotice: () => {},
        connect_timeout: 15,
        connection: options?.role ? { options: `-c role=${options.role}` } : { search_path: 'pg_catalog' },
      })
      pools.push(sql)
      return sql
    },
    async close() {
      await Promise.all([admin, ...pools].map((s) => s.end({ timeout: 5 }).catch(() => {})))
    },
  }
}

async function tenantOf(c: CustomerRef): Promise<Tenant> {
  const t = await getTenantById(c.id)
  if (!t) throw new Error(`customer ${c.slug} (${c.id}) has no control row`)
  return t
}

export async function inProvisioningContext<T>(c: CustomerRef, fn: () => Promise<T>, opts: { dbUrl?: string } = {}): Promise<T> {
  const tenant = await tenantOf(c)
  // Pools are keyed by tenant id: drop any pool opened for another url first,
  // and drop this one after, so the owner-role migration pool never serves
  // anything else in this process.
  evictTenantRuntime(c.id)
  try {
    const ctx = await contextForProvisioningTenant(tenant, opts)
    return await runWithTenant(ctx, fn)
  } finally {
    evictTenantRuntime(c.id)
  }
}

/**
 * gremion#82: the tenant context of an ACTIVE customer, for the work that runs
 * after provisioning (seed-vertical, import-validate, import-apply).
 * inProvisioningContext serves `provisioning` rows only (the Q21 guard) and
 * throws for an active one. resolveTenantById returns a context for an active
 * row and null for every other status, so a provisioning, suspended or deleting
 * customer is refused here. The runtime db secret is used as it is (no owner-role
 * url override); the pool is dropped before and after, like inProvisioningContext.
 */
export async function inActiveContext<T>(c: CustomerRef, fn: () => Promise<T>): Promise<T> {
  evictTenantRuntime(c.id)
  try {
    const ctx = await resolveTenantById(c.id)
    if (!ctx) throw new Error(`customer ${c.slug} is not active: no tenant context`)
    return await runWithTenant(ctx, fn)
  } finally {
    evictTenantRuntime(c.id)
  }
}

/**
 * The adapters of the first-body projection (Q8): Keycloak only. The body is
 * created with wantsMatrixRoom and wantsNextcloudFolder false, so the
 * orchestrator never calls the other two; should it ever, they refuse BY NAME
 * instead of failing on an undefined adapter (review B2, r2).
 */
export function firstBodyAdapters(keycloak: ProvisioningSubsystem): Adapters {
  const notWanted = (name: 'matrix' | 'nextcloud'): ProvisioningSubsystem => {
    const refuse = (): Promise<never> => Promise.reject(new Error(`the first body wants no ${name} resource: the ${name} adapter must not be called`))
    return { name, ensureResource: refuse, removeResource: refuse, addMember: refuse, removeMember: refuse, reconcileMembers: refuse }
  }
  return { keycloak, matrix: notWanted('matrix'), nextcloud: notWanted('nextcloud') }
}

export function customerAdapters(o: CustomerAdapterOptions): Pick<ProvisioningDeps, 'control' | 'config' | 'realm' | 'kernel' | 'governance' | 'domain' | 'storage' | 'firstBody' | 'broker'> & { boardLocation: BoardLocationPort; roster: RosterPort } {
  const log = o.log ?? (() => {})
  const hostPath = (name: string) => `${o.tenantSecretsDir.replace(/\/$/, '')}/${name}`
  const readSecretFile = (name: string): string | null => (existsSync(hostPath(name)) ? readFileSync(hostPath(name), 'utf-8').trim() : null)

  /**
   * TASK-043b F3: the gremion-admin SA's realm-management roles, read first.
   * A realm this provisioner creates carries them in the realm document it POSTs
   * (buildTenantRealmDoc), so nothing is granted. Only a realm without them (one
   * created before that document carried them, or drift) is granted -- through
   * adminKc when the caller supplied one, else the provisioner, which
   * Keycloak refuses for realm-admin (403, measured on 26.6.1): that is a named
   * failure whose remedy is the admin console (`gremion-tenant create` passes the
   * one-shot no master-admin credential), never a silent pass. The post-condition is the
   * read-back, never the grant's exit.
   */
  async function ensureAdminSaRoles(realm: string): Promise<void> {
    const missingOf = (held: readonly string[]) => GREMION_ADMIN_SA_REALM_ROLES.filter((r) => !held.includes(r))
    const missing = missingOf(await o.kc.getServiceAccountRealmRoleNames(realm, ADMIN_CLIENT_ID))
    if (missing.length === 0) return
    try {
      await (o.adminKc ?? o.kc).assignServiceAccountRealmRoles(realm, ADMIN_CLIENT_ID, GREMION_ADMIN_SA_REALM_ROLES)
    } catch (err) {
      throw new Error(
        `the ${ADMIN_CLIENT_ID} service account of realm ${realm} lacks [${missing.join(', ')}] and the grant failed (${err instanceof Error ? err.message : String(err)}). ` +
          'A realm created by tenant-create carries these roles in the realm document it POSTs (TASK-043b); a realm created before needs them granted once by a Keycloak master admin in the admin console ' +
          `(realm ${realm} > Users > service-account-${ADMIN_CLIENT_ID} > Role mapping > Assign role > client realm-management: ${missing.join(', ')}), then rerun the verb`,
        { cause: err },
      )
    }
    const still = missingOf(await o.kc.getServiceAccountRealmRoleNames(realm, ADMIN_CLIENT_ID))
    if (still.length) throw new Error(`the ${ADMIN_CLIENT_ID} service account of realm ${realm} still lacks [${still.join(', ')}] after the grant`)
  }

  async function toRow(t: Tenant): Promise<ControlRow> {
    return { id: t.id, slug: t.slug, status: t.status, realm: t.realmName, host: await primaryHostForTenant(t.id) }
  }

  return {
    control: {
      async getBySlug(slug) {
        const t = await getTenantBySlug(slug)
        return t ? toRow(t) : null
      },
      async registerProvisioning({ slug, host, realm }) {
        const insert: TenantInput = {
          slug,
          status: 'provisioning',
          dbConnRef: containerRef(secretName.db(slug)),
          realmName: realm,
          issuer: issuerForTenant(host, realm),
          kcInternal: kcInternalForTenant(realm, o.kcInternalBase),
          kcClientId: ADMIN_CLIENT_ID,
          kcClientRef: containerRef(secretName.client(slug, ADMIN_CLIENT_ID)),
          authClientRef: containerRef(secretName.client(slug, 'gremion-ui')),
          ncTarget: {},
          matrixSpace: { aliasNamespace: `${slug}-` },
          domainProfile: { residencyZone: 'eu' },
          brandRef: `config:${slug}`,
          // The registry's default, not a second literal (review r4 LOW): a
          // customer is made with GREMION_DISABLE_SEEDS, so no blueprint seeds
          // it; the default is the neutral KERNEL_BLUEPRINT@1 (no vertical in the kernel).
          blueprintRef: DEFAULT_BLUEPRINT_REF,
          connProfile: { perTenantMax: 4, prepare: true },
          backupKeyRef: containerRef(secretName.backupKey(slug)),
          audiences: ['gremion-ui', 'gremion-mobile'],
        }
        const t = await registerTenant(insert)
        // TASK-042's one path for a primary host: reserved-host refusal, owner
        // pre-read, eviction, one transaction. Never a second insert path.
        await addTenantDomain(t.id, host, { isPrimary: true })
        for (const sub of ['db', 'realm', 'nextcloud', 'matrix'] as const) await ensureTenantResource(t.id, sub)
        return toRow(t)
      },
      async bindPrimaryHost(id, host) {
        // the repair of a registration that died after registerTenant (MED-2); both calls re-runnable
        await addTenantDomain(id, host, { isPrimary: true })
        for (const sub of ['db', 'realm', 'nextcloud', 'matrix'] as const) await ensureTenantResource(id, sub)
      },
      async setStatus(id, status) {
        const t = await getTenantById(id)
        if (!t) throw new Error(`no control row ${id}`)
        if (t.status === status) return
        if (status === 'suspended') await suspendTenant(t.slug)
        else if (t.status === 'suspended') await resumeTenant(t.slug)
        else if (t.status === 'provisioning') await updateTenantStatus(id, 'active')
        else throw new Error(`refusing ${t.slug} ${t.status} -> ${status}`)
      },
    },

    config: {
      async ensure(c) {
        const path = configPathForTenant(c.slug)
        if (existsSync(path)) {
          // A config written before #49 is root:root and unreadable to gremion-ui: hand it over whenever this
          // step runs again (a retried database_created). A finished create skips the step: materialize-config.
          o.repairConfigOwner(path)
          return false
        }
        const merged = materializeConfig(JSON.parse(readFileSync(o.configFile, 'utf-8')) as unknown)
        assertBrandIdentityComplete(merged, c.slug)
        o.writeConfigFile(path, `${JSON.stringify({ ...merged, setup_complete: false }, null, 2)}\n`)
        return true
      },
      async setupComplete(c) {
        const path = configPathForTenant(c.slug)
        return existsSync(path) && (JSON.parse(readFileSync(path, 'utf-8')) as { setup_complete?: unknown }).setup_complete === true
      },
      async markSetupComplete(c) {
        const path = configPathForTenant(c.slug)
        const cur = JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>
        o.writeConfigFile(path, `${JSON.stringify({ ...cur, setup_complete: true }, null, 2)}\n`)
      },
    },

    realm: {
      async ensureRealm(c) {
        if (!(await o.kc.realmExists(c.realm))) {
          const clientSecrets: Record<string, string> = {}
          for (const client of PROVISIONER_SECRET_CLIENTS) {
            clientSecrets[client] = o.genSecret()
            await o.writeSecretFile(hostPath(secretName.client(c.slug, client)), clientSecrets[client]!)
          }
          const doc = buildTenantRealmDoc({
            base: o.loadBaseRealm() as never,
            manifests: o.manifests,
            config: { modules: {} },
            slug: c.slug,
            realmName: c.realm,
            tenantHost: c.host,
            apexDomain: o.apexDomain,
            clientSecrets,
            smtp: null,
          })
          await o.kc.createRealm(doc as Record<string, unknown>)
        }
        await o.kc.configureStepupFlow(c.realm)
        // Settings > Profil offers the e-mail change only while the realm has UPDATE_EMAIL enabled; Keycloak
        // ships it registered but disabled. The new address is verified by mail (the action's own config).
        // Reconcile (update-email-action, update-email-verification) repairs realms that predate this.
        if ((await o.kc.ensureRequiredActionEnabled(c.realm, UPDATE_EMAIL_ACTION, UPDATE_EMAIL_ACTION_CONFIG)) === 'absent') {
          log(`realm ${c.realm}: the required action ${UPDATE_EMAIL_ACTION} is not registered, so the e-mail change stays hidden; reconcile reports it`)
        }
        // The built-in account console is broken on a customer realm (no client scopes); the app edits the profile.
        await o.kc.ensureClientDisabled(c.realm, ACCOUNT_CONSOLE_CLIENT_ID)
        await ensureAdminSaRoles(c.realm)
        await markTenantResourceOk(c.id, 'realm', c.realm)
      },
      async readSmtp(realm): Promise<SmtpReadBack> {
        const s = await o.kc.getRealmSmtp(realm)
        return { host: s.host, port: s.port, user: s.passwordSet ? s.user : null, from: s.from, starttls: s.starttls }
      },
      async ensureAdmins(c, admins: readonly AdminSpec[]) {
        const created: string[] = []
        const invited: string[] = []
        for (const a of admins) {
          const r = await o.kc.ensureInvitedUser(c.realm, { email: a.email, realmRole: a.role })
          if (r.created) created.push(a.email)
          if (r.invited) invited.push(a.email)
        }
        return { created, invited }
      },
      isEnabled: (realm) => o.kc.isRealmEnabled(realm),
      setEnabled: (realm, enabled) => o.kc.setRealmEnabled(realm, enabled),
    },

    kernel: {
      async ensureDatabase(c) {
        const dbSecret = readSecretFile(secretName.db(c.slug))
        const appPassword = dbSecret ? decodeURIComponent(new URL(dbSecret).password) : o.genSecret()
        const server = kernelServer(o.kernelAdminUrl)
        try {
          const r = await ensureKernelDatabase(server, c.id, appPassword)
          // Behind PgBouncer the tenant's app role is resolved through
          // pgbouncer.get_auth as pgbouncer_auth; without that role every pooled
          // connection fails at runtime, far from here. Fail the step instead
          // (the ledger keeps it not-done, so a rerun re-applies the grants).
          if (r.pgbouncerGrant !== 'applied') {
            if (isPooled(o.runtimeDatabaseUrl)) {
              throw new Error(
                `the kernel server has no pgbouncer_auth role, so PgBouncer cannot resolve ${r.app} for ${r.dbName}: create it (docs/runbooks/pgbouncer.md) and rerun create`,
              )
            }
            log(`kernel database ${r.dbName}: no pgbouncer_auth role on the kernel server (the runtime DATABASE_URL is direct, so none is needed)`)
          }
          if (!dbSecret) {
            await o.writeSecretFile(hostPath(secretName.db(c.slug)), dbUrl(o.runtimeDatabaseUrl, r.app, appPassword, r.dbName))
          }
          if (readSecretFile(secretName.backupKey(c.slug)) === null) {
            await o.writeSecretFile(hostPath(secretName.backupKey(c.slug)), o.genSecret())
          }
          await markTenantResourceOk(c.id, 'db', r.dbName)
          log(`kernel database ${r.dbName} ${r.created ? 'created' : 'present'}`)
        } finally {
          await server.close()
        }
      },
      async migrate(c) {
        if (process.env.GREMION_DISABLE_SEEDS !== 'true') {
          throw new Error('GREMION_DISABLE_SEEDS is not "true" in this container: the kernel migration would apply the dev *_seed.sql files (TDD 6)')
        }
        const dbSecret = readSecretFile(secretName.db(c.slug))
        if (!dbSecret) throw new Error(`the db secret of ${c.slug} is missing: database_created has not run`)
        const app = new URL(dbSecret)
        const { owner } = kernelRoles(c.id)
        // DIRECT to the kernel server (never the pooler), as the app role with
        // its session role set to the OWNER (Q3), so every object is the owner's.
        const direct = dbUrl(o.kernelAdminUrl, decodeURIComponent(app.username), decodeURIComponent(app.password), kernelDbName(c.id), `options=${encodeURIComponent(`-c role=${owner}`)}`)
        await inProvisioningContext(c, () => runMigrations(), { dbUrl: direct })
        // TRD-144/145 + TASK-033-a: the purger's SELECT, DELETE on exactly the purge tables, and audit_log made
        // append-only, now that the chain created them (provisioning time; the purge run never grants)
        const server = kernelServer(o.kernelAdminUrl)
        try {
          await ensureKernelPostMigrationPrivileges(server, c.id, log)
        } finally {
          await server.close()
        }
      },
      async postCondition(c): Promise<KernelPostCondition> {
        const u = new URL(o.kernelAdminUrl)
        u.pathname = `/${kernelDbName(c.id)}`
        const sql = postgres(u.toString(), { max: 1, onnotice: () => {}, connect_timeout: 15 })
        try {
          const cols = await sql<{ c: string }[]>`
            SELECT column_name AS c FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'schema_migrations' ORDER BY ordinal_position`
          const has = async (t: string) => ((await sql<{ p: boolean }[]>`SELECT to_regclass(${`public.${t}`}) IS NOT NULL AS p`)[0]?.p ?? false)
          const seedRows = cols.length
            ? (await sql<{ f: string }[]>`SELECT filename AS f FROM public.schema_migrations WHERE filename ~ '_seed\\.sql$' ORDER BY 1`).map((r) => r.f)
            : []
          const count = async (t: string) => (await has(t) ? Number((await sql.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM public.${t}`))[0]?.n ?? 0) : 0)
          return { ledgerColumns: cols.map((r) => r.c), seedRows, orgUnits: await count('org_units'), committees: await count('committees') }
        } finally {
          await sql.end({ timeout: 5 })
        }
      },
    },

    governance: {
      async ensureDatabase(c) {
        const roles = governanceRoles(c.id)
        const dbName = governanceDbName(c.id)
        const file = `${o.governanceSecretsDir.replace(/[\\/]$/, '')}/${c.id.replaceAll('-', '')}`
        // read first: a present, well-formed credential keeps the app role's password; a present file that
        // is not the credential of THIS customer's role and database fails the step and is never overwritten
        let appPassword: string | null = null
        if (existsSync(file)) {
          const text = readFileSync(file, 'utf-8').trim()
          let u: URL | null = null
          let user: string | null = null
          try {
            u = new URL(text)
            // a malformed percent sequence parses as a URL but does not decode: same refusal, not a bare URIError
            user = decodeURIComponent(u.username)
            if (u.password) appPassword = decodeURIComponent(u.password)
          } catch {
            u = null
            appPassword = null
          }
          if (!u || user !== roles.app || u.pathname !== `/${dbName}` || !u.password) {
            throw new Error(`the governance credential file ${file} is not the credential of ${roles.app} on ${dbName}: refusing to overwrite it; inspect it and remove it by hand to have it regenerated`)
          }
        }
        const server = governanceServer(o.governanceAdminUrl)
        try {
          // a rerun after a crash between CREATE DATABASE and the file write has no file: a fresh password is
          // generated, the role's verifier is reset to it, and the file is written once, AFTER the database step
          const password = appPassword ?? o.genSecret()
          const r = await ensureGovernanceDatabase(server, c.id, password)
          if (appPassword === null) await o.writeGovernanceSecretFile(file, dbUrl(o.governanceAdminUrl, r.app, password, r.dbName))
          log(`governance database ${r.dbName} ${r.created ? 'created' : 'present'}`)
        } finally {
          await server.close()
        }
      },
      async migrate(c) {
        const server = governanceServer(o.governanceAdminUrl)
        try {
          const r = await migrateGovernanceDatabase(server, c.id, { dir: o.governanceMigrationsDir, releaseRef: o.releaseRef, log })
          log(`governance database ${governanceDbName(c.id)}: ${r.applied.length} migration(s) applied, ${r.alreadyApplied} already applied`)
        } finally {
          await server.close()
        }
      },
      async bind(c) {
        const server = governanceServer(o.governanceAdminUrl)
        try {
          const r = await bindGovernanceDatabase(server, { id: c.id, token: c.token })
          log(`governance database ${governanceDbName(c.id)}: binding ${r.inserted ? 'written' : 'present'}`)
        } finally {
          await server.close()
        }
      },
      async postCondition(c): Promise<GovernancePostCondition> {
        const roles = governanceRoles(c.id)
        const server = governanceServer(o.governanceAdminUrl)
        try {
          const state = await governancePostCondition(server, c.id)
          const dir = o.governanceMigrationsDir
          const shipped = readdirSync(dir)
            .filter((f) => f.endsWith('.sql'))
            .sort()
            .map((filename) => ({ filename, sha256: createHash('sha256').update(readFileSync(join(dir, filename))).digest('hex') }))
          return {
            ...state,
            shipped,
            expectedConnectGrantees: [roles.owner, roles.app, roles.purger].sort(),
            expectedDatabase: governanceDbName(c.id),
          }
        } finally {
          await server.close()
        }
      },
    },

    domain: {
      async assertBound(c) {
        const primary = await primaryHostForTenant(c.id)
        if (primary !== c.host) throw new Error(`the primary tenant_domain of ${c.slug} is ${primary ?? 'absent'}, not ${c.host}`)
        if (o.edge === null) {
          log(`WARNING: the DNS pre-flight for ${c.host} is switched off by the operator (TENANT_DNS_PREFLIGHT=off)`)
          return
        }
        const r = await checkTenantHostDns(c.host, { edge: o.edge })
        if (!r.ok) throw new Error(`${c.host} does not resolve to this edge: ${r.problems.map((p) => `${p.code} ${p.detail}`).join('; ')}`)
      },
    },

    storage: {
      async reservePrefix(c) {
        // The storage key space is <root>/<tenant id>/... (@gremion/storage);
        // the tenant id is a fresh UUIDv7, so the prefix is unique by
        // construction. Where the root is mounted, the directory is created
        // 0700 and must be empty (a leftover would be another tenant's data).
        if (o.storageRoot === null) {
          log(`storage prefix ${c.id}/ reserved by id (no storage root is mounted in this container)`)
          return
        }
        const dir = join(o.storageRoot, c.id)
        if (existsSync(dir)) {
          if (!statSync(dir).isDirectory() || readdirSync(dir).length > 0) throw new Error(`storage prefix ${dir} exists and is not an empty directory`)
          return
        }
        o.makePrivateDir(dir)
      },
    },

    firstBody: {
      async ensure(c) {
        return inProvisioningContext(c, async () => {
          const ctx = getTenant()
          const existing = await getDb()<OrgUnit[]>`SELECT * FROM org_units WHERE parent_id IS NULL ORDER BY created_at LIMIT 2`
          if (existing.length > 1) throw new Error(`customer ${c.slug} already holds ${existing.length} top-level bodies`)
          const unit =
            existing[0] ??
            (await createOrgUnit({
              name: o.bodyName,
              description: null,
              parentId: null,
              kind: 'council',
              visibility: 'all_members',
              wantsMatrixRoom: false,
              wantsNextcloudFolder: false,
            }))
          // Q8: the Keycloak group through the org-unit projection (the same
          // ledger + adapter the provisioning worker uses), never KC Organizations.
          const report = await provisionOrgUnit(unit.id, firstBodyAdapters(createKeycloakSubsystem(ctx.kcAdminClient)))
          if (report.overall === 'failed') {
            throw new Error(`the Keycloak group of ${unit.name} was not provisioned: ${report.subsystems.map((s) => `${s.subsystem}=${s.status}${s.error ? ` (${s.error})` : ''}`).join(', ')}`)
          }
          return { created: existing.length === 0 }
        })
      },
    },

    // Where the board of a NEW customer lives (create path only): `module` once the board's own database exists.
    // The customer's own kernel database, through the same context the kernel steps use: a provisioning
    // customer through the provisioning context (the flag is written), a finished one through the active one (read only).
    boardLocation: {
      async setModule(c) {
        const t = await tenantOf(c)
        // only a customer still being created has no traffic, so only it is flipped; a finished one (a rerun of the
        // create) is read, and a flag that is not `module` is a refusal that points at board-move
        if (t.status === 'active') return inActiveContext(c, () => assertBoardLocationModule(getDb()))
        return inProvisioningContext(c, () => setBoardLocationModule(getDb()))
      },
    },

    // Moving the roster of a customer to the kernel model (user management): its own operation, called at the end of phase B for a customer that
    // is still being created and by the `adopt-kernel-roster` verb (the only way to switch an active customer; phase B never asks for one). The context
    // is the one the board location uses: a customer still being created through the provisioning context, a finished one through the active one. The Keycloak client is the context's own (the customer realm's admin service account).
    roster: {
      async adoptKernelRoster(c) {
        const t = await tenantOf(c)
        const run = () =>
          adoptKernelRoster({
            kc: getTenant().kcAdminClient,
            // the system writer writes idt as the app role: its explicit grants (the `kernel-app-reader` check) are asserted first, so adoption does not
            // depend on a reconcile having run. Tables the kernel-api chain has not created yet are named by the probe, not here.
            ensureAppReader: async () => {
              const server = kernelServer(o.kernelAdminUrl)
              try {
                const r = await ensureKernelAppReaderFor(server, c.id)
                if (r.absent.length) log(`kernel database ${kernelDbName(c.id)}: app reader on idt: ${r.absent.length} table(s) not created yet`)
              } finally {
                await server.close()
              }
            },
            nextCommand: `adopt-kernel-roster ${c.slug}`,
            log,
          })
        return t.status === 'active' ? inActiveContext(c, run) : inProvisioningContext(c, run)
      },
    },

    broker: {
      async ensure(c, modules) {
        // The registry's module set plus the platform identities (kernel-api, kernel issue #88): ensure is
        // declarative, so a set without kernel-api would delete the seed the relay needs on every enable,
        // disable, suspend and resume. Create gives a new customer the seed; reconcile --apply an older one.
        return ensureTenantAccount({ tenant: c.slug, modules: withPlatformIdentities(modules) })
      },
    },
  }
}
