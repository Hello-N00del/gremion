// TASK-043 deletion-aware pass: pipeline.test.ts went with the P2.1c pipeline,
// and with it the only unit tests of what customer-adapters.ts now does in its
// place. These restore them over the adapters themselves:
//   - a new realm is created WITHOUT a sender, then the #164 step-up contract
//     is applied and the gremion-admin SA gets realm-admin -- through adminKc
//     when given (admin-assist), never the least-privilege provisioner;
//   - the control row is registered `provisioning`, with the issuer minted
//     from the SUPPLIED host (TASK-042 Q2) and the KC-admin client id, and
//     exactly ONE primary tenant_domain row through addTenantDomain (the one
//     path with the reserved-host / owner refusals);
//   - status moves only along provisioning -> active, active <-> suspended.
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const reg = vi.hoisted(() => ({
  addTenantDomain: vi.fn(async () => {}),
  configPathForTenant: vi.fn((slug: string) => `/nonexistent/${slug}/config.json`),
  contextForProvisioningTenant: vi.fn(),
  ensureTenantResource: vi.fn(async () => {}),
  evictTenantRuntime: vi.fn(),
  getTenantById: vi.fn(),
  getTenantBySlug: vi.fn(),
  resolveTenantById: vi.fn(),
  markTenantResourceOk: vi.fn(async () => {}),
  primaryHostForTenant: vi.fn(async () => 'rat.musterstadt.example'),
  registerTenant: vi.fn(async (input: { slug: string }) => ({ id: '0192f1a2-3b4c-7d5e-8f60-718293a4b5c6', slug: input.slug, status: 'provisioning', realmName: input.slug })),
  resumeTenant: vi.fn(async () => {}),
  suspendTenant: vi.fn(async () => {}),
  updateTenantStatus: vi.fn(async () => {}),
}))
vi.mock('$lib/server/tenant/registry', () => reg)
vi.mock('$lib/server/db', () => ({ runMigrations: vi.fn(), getDb: vi.fn() }))
vi.mock('$lib/server/governance/org-units-db', () => ({ createOrgUnit: vi.fn() }))
vi.mock('$lib/server/governance/provisioning/orchestrator', () => ({ provisionOrgUnit: vi.fn() }))
vi.mock('$lib/server/governance/provisioning/subsystems/keycloak', () => ({ createKeycloakSubsystem: vi.fn() }))
vi.mock('$lib/server/tenant/context', () => ({ runWithTenant: vi.fn(), getTenant: vi.fn() }))
const adoption = vi.hoisted(() => ({ adoptKernelRoster: vi.fn() }))
vi.mock('./kernel-adoption', () => adoption)
vi.mock('@gremion/nats-auth', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ensureTenantAccount: vi.fn() }))
const lc = vi.hoisted(() => ({
  ensureKernelDatabase: vi.fn(),
  ensureKernelPurgeGrants: vi.fn(),
  ensureKernelAuditAppendOnly: vi.fn(),
  kernelAuditAppendOnlyProblems: vi.fn(),
  ensureKernelAppReaderFor: vi.fn(async (): Promise<{ absent: string[] }> => ({ absent: [] })),
  ensureGovernanceDatabase: vi.fn(),
  migrateGovernanceDatabase: vi.fn(),
  bindGovernanceDatabase: vi.fn(),
  governancePostCondition: vi.fn(),
}))
vi.mock('@gremion/tenant-store/lifecycle', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ensureKernelDatabase: lc.ensureKernelDatabase,
  ensureKernelPurgeGrants: lc.ensureKernelPurgeGrants,
  ensureKernelAuditAppendOnly: lc.ensureKernelAuditAppendOnly,
  kernelAuditAppendOnlyProblems: lc.kernelAuditAppendOnlyProblems,
  ensureKernelAppReaderFor: lc.ensureKernelAppReaderFor,
  ensureGovernanceDatabase: lc.ensureGovernanceDatabase,
  migrateGovernanceDatabase: lc.migrateGovernanceDatabase,
  bindGovernanceDatabase: lc.bindGovernanceDatabase,
  governancePostCondition: lc.governancePostCondition,
}))

// the real driver (pools connect lazily), recorded: kernelServer's startup parameters
const pg = vi.hoisted(() => ({ calls: [] as { url: string; opts: Record<string, unknown> }[] }))
vi.mock('postgres', async (orig) => {
  const real = ((await orig()) as { default: (url: string, opts: Record<string, unknown>) => unknown }).default
  return {
    default: (url: string, opts: Record<string, unknown>) => {
      pg.calls.push({ url, opts })
      return real(url, opts)
    },
  }
})

const { customerAdapters, kernelServer, ensureKernelPostMigrationPrivileges, reconcileKernelAudit, inActiveContext, appLoginPassword } = await import('./customer-adapters')
const { runWithTenant, getTenant } = await import('$lib/server/tenant/context')
const { runMigrations, getDb } = await import('$lib/server/db')

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..')
const BASE = JSON.parse(readFileSync(join(REPO, 'docker', 'keycloak', 'realm-export.base.json'), 'utf8')) as Record<string, unknown>
const C = { id: '0192f1a2-3b4c-7d5e-8f60-718293a4b5c6', slug: 'musterstadt', token: 'musterstadt', realm: 'musterstadt', host: 'rat.musterstadt.example' }

// held: the realm-management roles the gremion-admin SA holds, as read back
// (before, and after a grant). Default: none held, and a grant makes them held.
function kcFake(exists: boolean, held: string[][] = [[], ['realm-admin']]) {
  const reads = [...held]
  return {
    realmExists: vi.fn(async () => exists),
    // typed with the parameter it receives, so mock.calls[0][0] type-checks (review B2-HIGH, r2)
    createRealm: vi.fn(async (_doc: Record<string, unknown>) => {}),
    configureStepupFlow: vi.fn(async () => {}),
    ensureRequiredActionEnabled: vi.fn(async (_realm: string, _alias: string, _config?: Readonly<Record<string, string>>): Promise<'enabled' | 'already' | 'absent'> => 'enabled'),
    ensureClientDisabled: vi.fn(async (_realm: string, _clientId: string): Promise<'disabled' | 'already' | 'absent'> => 'disabled'),
    assignServiceAccountRealmRoles: vi.fn(async (_realm: string, _client: string, _roles: readonly string[]) => {}),
    getServiceAccountRealmRoleNames: vi.fn(async (_realm: string, _client: string) => (reads.length > 1 ? reads.shift()! : reads[0]!)),
  }
}

function adapters(kc: ReturnType<typeof kcFake>, adminKc?: { assignServiceAccountRealmRoles: ReturnType<typeof vi.fn> }, tenantSecretsDir = '/secrets', over: Record<string, unknown> = {}) {
  const written: string[] = []
  const govWritten: { path: string; value: string }[] = []
  const a = customerAdapters({
    apexDomain: 'platform.example',
    tenantSecretsDir,
    runtimeDatabaseUrl: 'postgresql://gremion:x@pgbouncer:6432/gremion',
    kernelAdminUrl: 'postgresql://postgres:x@postgres:5432/postgres',
    configFile: '/nonexistent/config.json',
    bodyName: 'Rat',
    edge: null,
    storageRoot: null,
    manifests: [],
    loadBaseRealm: () => JSON.parse(JSON.stringify(BASE)) as Record<string, unknown>,
    genSecret: () => 'unit-generated-secret-0123456789',
    writeSecretFile: async (p) => void written.push(p),
    governanceAdminUrl: 'postgresql://governance:x@governance-postgres:5432/postgres',
    governanceSecretsDir: '/nonexistent/governance',
    governanceMigrationsDir: '/nonexistent/migrations',
    releaseRef: 'dist-unit',
    writeGovernanceSecretFile: async (path: string, value: string) => void govWritten.push({ path, value }),
    writeConfigFile: () => {},
    repairConfigOwner: () => {},
    makePrivateDir: () => {},
    kc: kc as never,
    ...(adminKc ? { adminKc: adminKc as never } : {}),
    ...over,
  })
  return { a, written, govWritten }
}

// Review B2 MEDIUM (r2): the first-body projection passed `{keycloak} as
// unknown as Adapters`, so an orchestrator call into matrix or nextcloud was a
// TypeError on undefined. firstBodyAdapters is a complete Adapters whose two
// unwanted subsystems refuse BY NAME.
describe('firstBodyAdapters', () => {
  it('carries the given keycloak subsystem and refuses matrix and nextcloud by name, on every method', async () => {
    const { firstBodyAdapters } = await import('./customer-adapters')
    const keycloak = { name: 'keycloak' } as never
    const a = firstBodyAdapters(keycloak)
    expect(a.keycloak).toBe(keycloak)
    for (const s of [a.matrix, a.nextcloud]) {
      expect(['matrix', 'nextcloud']).toContain(s.name)
      await expect(s.ensureResource({} as never, { parentKeycloakGroupId: null }, null)).rejects.toThrow(new RegExp(`first body wants no ${s.name}`))
      await expect(s.removeResource('x')).rejects.toThrow(/first body wants no/)
      await expect(s.addMember('x', 'u')).rejects.toThrow(/first body wants no/)
      await expect(s.removeMember('x', 'u')).rejects.toThrow(/first body wants no/)
      await expect(s.reconcileMembers('x', [])).rejects.toThrow(/first body wants no/)
    }
  })
})

describe('customerAdapters.realm.ensureRealm', () => {
  beforeEach(() => vi.clearAllMocks())

  it('creates an absent realm without a sender, then applies the step-up contract and the gremion-admin SA grant', async () => {
    const kc = kcFake(false)
    const { a, written } = adapters(kc)
    await a.realm.ensureRealm(C)
    expect(kc.createRealm).toHaveBeenCalledOnce()
    const doc = kc.createRealm.mock.calls[0]![0]
    expect(doc.realm).toBe('musterstadt')
    expect(doc).not.toHaveProperty('smtpServer')
    expect(JSON.stringify(doc)).not.toMatch(/__[A-Z_]+__/)
    expect(kc.configureStepupFlow).toHaveBeenCalledWith('musterstadt')
    expect(kc.assignServiceAccountRealmRoles).toHaveBeenCalledWith('musterstadt', 'gremion-admin', ['realm-admin'])
    expect(written.length).toBeGreaterThan(0)
    expect(reg.markTenantResourceOk).toHaveBeenCalledWith(C.id, 'realm', 'musterstadt')
  })

  it('enables the UPDATE_EMAIL action, with its own address verification, on a new and on an existing realm (Settings > Profil offers the e-mail change only while it is on)', async () => {
    for (const exists of [false, true]) {
      const kc = kcFake(exists)
      await adapters(kc).a.realm.ensureRealm(C)
      expect(kc.ensureRequiredActionEnabled).toHaveBeenCalledWith('musterstadt', 'UPDATE_EMAIL', { verifyEmail: 'true' })
    }
  })

  it('switches the account console off on a new and on an existing realm, and never the account client', async () => {
    for (const exists of [false, true]) {
      const kc = kcFake(exists)
      await adapters(kc).a.realm.ensureRealm(C)
      expect(kc.ensureClientDisabled.mock.calls).toEqual([['musterstadt', 'account-console']])
    }
  })

  it('a realm that does not register UPDATE_EMAIL does not fail the create; the step says so in its log', async () => {
    const kc = kcFake(false)
    kc.ensureRequiredActionEnabled.mockResolvedValueOnce('absent')
    const lines: string[] = []
    const { a } = adapters(kc, undefined, '/secrets', { log: (m: string) => void lines.push(m) })
    await a.realm.ensureRealm(C)
    expect(reg.markTenantResourceOk).toHaveBeenCalledWith(C.id, 'realm', 'musterstadt')
    expect(lines.join(', ')).toMatch(/UPDATE_EMAIL.*not registered/)
  })

  it('routes the SA grant through adminKc when given, never the least-privilege provisioner (admin-assist)', async () => {
    const kc = kcFake(false)
    const adminKc = { assignServiceAccountRealmRoles: vi.fn(async () => {}) }
    const { a } = adapters(kc, adminKc)
    await a.realm.ensureRealm(C)
    expect(adminKc.assignServiceAccountRealmRoles).toHaveBeenCalledWith('musterstadt', 'gremion-admin', ['realm-admin'])
    expect(kc.assignServiceAccountRealmRoles).not.toHaveBeenCalled()
  })

  it('an existing realm is never re-created (no second import), but step-up and the grant are re-asserted', async () => {
    const kc = kcFake(true)
    const { a, written } = adapters(kc)
    await a.realm.ensureRealm(C)
    expect(kc.createRealm).not.toHaveBeenCalled()
    expect(written).toEqual([])
    expect(kc.configureStepupFlow).toHaveBeenCalledWith('musterstadt')
    expect(kc.assignServiceAccountRealmRoles).toHaveBeenCalledOnce()
  })

  // TASK-043b F3: the live proof's 403. The provisioner may READ the SA's
  // mappings (measured 200) but never map realm-admin (measured 403); the
  // import carries realm-admin, so a provisioner-created realm needs no grant.
  it('the SA already holds the roles (the import carried them): no grant at all, neither the provisioner nor adminKc (TASK-043b F3)', async () => {
    const kc = kcFake(false, [['manage-users', 'realm-admin']])
    const adminKc = { assignServiceAccountRealmRoles: vi.fn(async () => {}) }
    const { a } = adapters(kc, adminKc)
    await a.realm.ensureRealm(C)
    expect(kc.getServiceAccountRealmRoleNames).toHaveBeenCalledWith('musterstadt', 'gremion-admin')
    expect(kc.assignServiceAccountRealmRoles).not.toHaveBeenCalled()
    expect(adminKc.assignServiceAccountRealmRoles).not.toHaveBeenCalled()
    expect(reg.markTenantResourceOk).toHaveBeenCalledWith(C.id, 'realm', 'musterstadt')
  })

  it('a refused grant (the provisioner\'s 403 on an older realm) fails the step by name, with the remedy, and the realm is not marked ok (TASK-043b F3)', async () => {
    const kc = kcFake(true, [['manage-users']])
    kc.assignServiceAccountRealmRoles.mockRejectedValueOnce(new Error('Keycloak Admin API error: 403 on POST /admin/realms/musterstadt/users/u/role-mappings/clients/rm: {"error":"HTTP 403 Forbidden"}'))
    const { a } = adapters(kc)
    const err: unknown = await a.realm.ensureRealm(C).then(() => null, (e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    const msg = (err as Error).message
    expect(msg).toMatch(/gremion-admin service account of realm musterstadt lacks \[realm-admin\].*403/)
    // The remedy must be one an operator can actually take: `gremion-tenant
    // create` never passes a master-admin credential to the one-shot (only
    // `init`'s bootstrap-provisioner gets one), so "rerun with
    // KEYCLOAK_ADMIN in the one-shot" is not a remedy (r2 verifier, LOW).
    expect(msg).toMatch(/admin console/)
    expect(msg).toMatch(/service-account-gremion-admin/)
    expect(msg).not.toMatch(/KEYCLOAK_ADMIN/)
    expect(reg.markTenantResourceOk).not.toHaveBeenCalled()
  })

  it('a grant that "succeeds" but does not read back fails the step (the post-condition, not the exit) (TASK-043b F3)', async () => {
    const kc = kcFake(true, [[], []])
    const { a } = adapters(kc)
    await expect(a.realm.ensureRealm(C)).rejects.toThrow(/still lacks \[realm-admin\]/)
    expect(reg.markTenantResourceOk).not.toHaveBeenCalled()
  })
})

describe('customerAdapters.kernel.ensureDatabase: the PgBouncer grant (review B1, r2)', () => {
  beforeEach(() => vi.clearAllMocks())
  const made = (grant: 'applied' | 'skipped-no-role') => ({
    dbName: 't_0192f1a23b4c7d5e8f60718293a4b5c6__kernel',
    created: true,
    owner: 'k_x_owner',
    app: 'k_x_app',
    purger: 'k_x_purger',
    pgbouncerGrant: grant,
  })

  it('on a pooled host (DATABASE_URL is PgBouncer) a missing pgbouncer_auth role FAILS the step loudly, before the db secret is written', async () => {
    lc.ensureKernelDatabase.mockResolvedValueOnce(made('skipped-no-role'))
    const { a, written } = adapters(kcFake(true))
    await expect(a.kernel.ensureDatabase(C)).rejects.toThrow(/pgbouncer_auth/)
    expect(written).toEqual([])
    expect(reg.markTenantResourceOk).not.toHaveBeenCalled()
  })

  it('with the grant applied the step completes and records the database', async () => {
    lc.ensureKernelDatabase.mockResolvedValueOnce(made('applied'))
    const { a, written } = adapters(kcFake(true))
    await a.kernel.ensureDatabase(C)
    expect(written.some((p) => p.endsWith('tenant_musterstadt_db'))).toBe(true)
    expect(reg.markTenantResourceOk).toHaveBeenCalledWith(C.id, 'db', 't_0192f1a23b4c7d5e8f60718293a4b5c6__kernel')
  })
})

describe('customerAdapters.governance (TASK-084-a)', () => {
  const HEX = C.id.replaceAll('-', '')
  const DB = `t_${HEX}__governance`
  const APP = `g_${HEX}_app`
  const roles = { owner: `g_${HEX}_owner`, app: APP, purger: `g_${HEX}_purger` }
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 't084-gov-'))
    for (const f of Object.values(lc)) f.mockReset()
    lc.ensureGovernanceDatabase.mockResolvedValue({ dbName: DB, created: true, ...roles })
    lc.migrateGovernanceDatabase.mockResolvedValue({ applied: [], alreadyApplied: 1 })
    lc.bindGovernanceDatabase.mockResolvedValue({ inserted: true })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('ensureDatabase writes the credential file once, under governanceSecretsDir, never under tenantSecretsDir', async () => {
    const { a, written, govWritten } = adapters(kcFake(true), undefined, '/tenantsecrets', { governanceSecretsDir: dir })
    await a.governance.ensureDatabase(C)
    expect(govWritten).toHaveLength(1)
    expect(govWritten[0]!.path.replaceAll('\\', '/')).toBe(`${dir.replaceAll('\\', '/')}/${HEX}`)
    expect(govWritten[0]!.value).toBe(`postgresql://${APP}:unit-generated-secret-0123456789@governance-postgres:5432/${DB}`)
    expect(written).toEqual([]) // writeSecretFile (the tenant dir) is never called
    expect(lc.ensureGovernanceDatabase).toHaveBeenCalledWith(expect.anything(), C.id, 'unit-generated-secret-0123456789')
  })

  it('a present credential file is read, not rewritten: the password is passed on', async () => {
    writeFileSync(join(dir, HEX), `postgresql://${APP}:from-the-file-0123456789@governance-postgres:5432/${DB}\n`)
    const { a, govWritten } = adapters(kcFake(true), undefined, '/tenantsecrets', { governanceSecretsDir: dir })
    await a.governance.ensureDatabase(C)
    expect(govWritten).toEqual([])
    expect(lc.ensureGovernanceDatabase).toHaveBeenCalledWith(expect.anything(), C.id, 'from-the-file-0123456789')
  })

  it('an unparsable existing credential file fails the step naming the file and is not overwritten', async () => {
    writeFileSync(join(dir, HEX), 'this is not a url')
    const { a, govWritten } = adapters(kcFake(true), undefined, '/tenantsecrets', { governanceSecretsDir: dir })
    await expect(a.governance.ensureDatabase(C)).rejects.toThrow(new RegExp(HEX))
    expect(govWritten).toEqual([])
    expect(lc.ensureGovernanceDatabase).not.toHaveBeenCalled()
    expect(readFileSync(join(dir, HEX), 'utf8')).toBe('this is not a url')
  })

  it('a credential file with a malformed percent sequence is refused with the file-naming error, not a bare URIError', async () => {
    writeFileSync(join(dir, HEX), `postgresql://${APP}:bad%zzsecret@governance-postgres:5432/${DB}`)
    const { a, govWritten } = adapters(kcFake(true), undefined, '/tenantsecrets', { governanceSecretsDir: dir })
    await expect(a.governance.ensureDatabase(C)).rejects.toThrow(/refusing to overwrite/)
    expect(govWritten).toEqual([])
    expect(lc.ensureGovernanceDatabase).not.toHaveBeenCalled()
  })

  it('a credential file for another role or database is refused the same way', async () => {
    writeFileSync(join(dir, HEX), 'postgresql://someone_else:x1234567890123456@governance-postgres:5432/other')
    const { a } = adapters(kcFake(true), undefined, '/tenantsecrets', { governanceSecretsDir: dir })
    await expect(a.governance.ensureDatabase(C)).rejects.toThrow(new RegExp(HEX))
    expect(lc.ensureGovernanceDatabase).not.toHaveBeenCalled()
  })

  it('migrate passes the shipped dir and the release ref; bind passes (id, token)', async () => {
    const { a } = adapters(kcFake(true), undefined, '/tenantsecrets', { governanceMigrationsDir: '/ship/migrations', releaseRef: 'dist-v9' })
    await a.governance.migrate(C)
    expect(lc.migrateGovernanceDatabase).toHaveBeenCalledWith(expect.anything(), C.id, expect.objectContaining({ dir: '/ship/migrations', releaseRef: 'dist-v9' }))
    await a.governance.bind(C)
    expect(lc.bindGovernanceDatabase).toHaveBeenCalledWith(expect.anything(), { id: C.id, token: C.token })
  })

  it('postCondition fills shipped from the migrations dir (filename + sha256 of every *.sql, sorted) and expectedDatabase / expectedConnectGrantees from the id', async () => {
    const mig = join(dir, 'migrations')
    mkdirSync(mig)
    writeFileSync(join(mig, '0002_b.sql'), 'select 2;\n')
    writeFileSync(join(mig, '0001_a.sql'), 'select 1;\n')
    writeFileSync(join(mig, 'manifest.json'), '{}')
    lc.governancePostCondition.mockResolvedValue({
      binding: { customerId: C.id, tenantToken: C.token, contextCode: 'gov' },
      ledger: [],
      unforcedRlsTables: [],
      connectGrantees: [roles.owner],
      currentDatabase: DB,
    })
    const { a } = adapters(kcFake(true), undefined, '/tenantsecrets', { governanceMigrationsDir: mig })
    const pc = await a.governance.postCondition(C)
    const sha = (t: string) => createHash('sha256').update(t).digest('hex')
    expect(pc.shipped).toEqual([
      { filename: '0001_a.sql', sha256: sha('select 1;\n') },
      { filename: '0002_b.sql', sha256: sha('select 2;\n') },
    ])
    expect(pc.expectedDatabase).toBe(DB)
    expect(pc.expectedConnectGrantees).toEqual([roles.owner, roles.app, roles.purger].sort())
    expect(pc.currentDatabase).toBe(DB)
    expect(pc.binding).toEqual({ customerId: C.id, tenantToken: C.token, contextCode: 'gov' })
  })

  it('the governance server is closed after every call', async () => {
    const { a } = adapters(kcFake(true), undefined, '/tenantsecrets', { governanceSecretsDir: dir })
    const closed: ReturnType<typeof vi.fn>[] = []
    const spy = (server: { close(): Promise<void> }) => {
      const s = vi.fn(server.close.bind(server))
      server.close = s as never
      closed.push(s)
    }
    lc.ensureGovernanceDatabase.mockImplementation(async (server) => (spy(server), { dbName: DB, created: true, ...roles }))
    lc.migrateGovernanceDatabase.mockImplementation(async (server) => (spy(server), { applied: [], alreadyApplied: 1 }))
    lc.bindGovernanceDatabase.mockImplementation(async (server) => (spy(server), { inserted: true }))
    await a.governance.ensureDatabase(C)
    await a.governance.migrate(C)
    await a.governance.bind(C)
    expect(closed).toHaveLength(3)
    for (const s of closed) expect(s).toHaveBeenCalledTimes(1)
  })
})

describe('customerAdapters.control', () => {
  beforeEach(() => vi.clearAllMocks())

  it('registers the row provisioning, the issuer from the SUPPLIED host, the KC-admin client, and ONE primary domain', async () => {
    const { a } = adapters(kcFake(false))
    const row = await a.control.registerProvisioning({ slug: 'musterstadt', host: 'rat.musterstadt.example', realm: 'musterstadt' })
    expect(reg.registerTenant).toHaveBeenCalledOnce()
    const input = reg.registerTenant.mock.calls[0]![0] as unknown as Record<string, unknown>
    expect(input).toMatchObject({
      slug: 'musterstadt',
      status: 'provisioning',
      realmName: 'musterstadt',
      issuer: 'https://rat.musterstadt.example/auth/realms/musterstadt',
      kcClientId: 'gremion-admin',
    })
    expect(String(input.issuer)).not.toContain('platform.example')
    expect(reg.addTenantDomain).toHaveBeenCalledOnce()
    expect(reg.addTenantDomain).toHaveBeenCalledWith(C.id, 'rat.musterstadt.example', { isPrimary: true })
    expect(row).toMatchObject({ id: C.id, slug: 'musterstadt', status: 'provisioning', host: 'rat.musterstadt.example' })
  })

  it('a refused host (reserved, or another customer owns it) fails the registration: addTenantDomain decides, nothing is bypassed', async () => {
    reg.addTenantDomain.mockRejectedValueOnce(new Error('host rat.musterstadt.example belongs to another tenant'))
    const { a } = adapters(kcFake(false))
    await expect(a.control.registerProvisioning({ slug: 'musterstadt', host: 'rat.musterstadt.example', realm: 'musterstadt' })).rejects.toThrow(/another tenant/)
    expect(reg.ensureTenantResource).not.toHaveBeenCalled()
  })

  it.each([
    ['provisioning', 'active', 'updateTenantStatus'],
    ['active', 'suspended', 'suspendTenant'],
    ['suspended', 'active', 'resumeTenant'],
  ] as const)('%s -> %s goes through %s', async (from, to, fn) => {
    reg.getTenantById.mockResolvedValueOnce({ id: C.id, slug: 'musterstadt', status: from })
    const { a } = adapters(kcFake(true))
    await a.control.setStatus(C.id, to)
    expect(reg[fn]).toHaveBeenCalledOnce()
  })

  it('refuses any other transition (a deleted tombstone never comes back)', async () => {
    reg.getTenantById.mockResolvedValueOnce({ id: C.id, slug: 'musterstadt', status: 'deleted' })
    const { a } = adapters(kcFake(true))
    await expect(a.control.setStatus(C.id, 'active')).rejects.toThrow(/refusing/)
    expect(reg.updateTenantStatus).not.toHaveBeenCalled()
  })
})

// TASK-033-a: after the kernel chain created the tables, provisioning takes the purger's grants AND
// makes audit_log append-only (a governance record, RC-GOV-CHAIN). The second is not optional:
// a customer whose app role can still DELETE from audit_log is not a provisioned customer.
describe('ensureKernelPostMigrationPrivileges: purge grants, then the append-only audit record', () => {
  beforeEach(() => vi.clearAllMocks())
  const server = {} as never
  const T = '0192f1a2-3b4c-7d5e-8f60-718293a4b5c6'

  it('grants the purger, revokes the audit privileges, then checks the post-condition (in that order)', async () => {
    const order: string[] = []
    lc.ensureKernelPurgeGrants.mockImplementation(async () => (order.push('grants'), { granted: ['event_consumption'], absent: [] }))
    lc.ensureKernelAuditAppendOnly.mockImplementation(async () => (order.push('append-only'), { revoked: ['audit_log', 'audit_log_chain_anchor'], absent: [] }))
    lc.kernelAuditAppendOnlyProblems.mockImplementation(async () => (order.push('check'), []))
    await ensureKernelPostMigrationPrivileges(server, T, () => {})
    expect(order).toEqual(['grants', 'append-only', 'check'])
    expect(lc.ensureKernelAuditAppendOnly).toHaveBeenCalledWith(server, T)
  })

  it('FAILS the step when audit_log is absent after the kernel chain (nothing silently stays unprotected)', async () => {
    lc.ensureKernelPurgeGrants.mockResolvedValue({ granted: [], absent: [] })
    lc.ensureKernelAuditAppendOnly.mockResolvedValue({ revoked: ['audit_log_chain_anchor'], absent: ['audit_log'] })
    lc.kernelAuditAppendOnlyProblems.mockResolvedValue([])
    await expect(ensureKernelPostMigrationPrivileges(server, T, () => {})).rejects.toThrow(/audit_log/)
  })

  it('FAILS the step when the effective privileges still allow a write (the post-condition is read, not assumed)', async () => {
    lc.ensureKernelPurgeGrants.mockResolvedValue({ granted: [], absent: [] })
    lc.ensureKernelAuditAppendOnly.mockResolvedValue({ revoked: ['audit_log', 'audit_log_chain_anchor'], absent: [] })
    lc.kernelAuditAppendOnlyProblems.mockResolvedValue(['audit_log: k_x_app still holds DELETE (the kernel audit record is append-only)'])
    await expect(ensureKernelPostMigrationPrivileges(server, T, () => {})).rejects.toThrow(/still holds DELETE/)
  })

  // User management (U3): the app role's explicit access to the kernel model (idt.*) is asserted at provisioning too
  it('asserts the app reader on idt after the audit post-condition, for this customer', async () => {
    const order: string[] = []
    lc.ensureKernelPurgeGrants.mockResolvedValue({ granted: [], absent: [] })
    lc.ensureKernelAuditAppendOnly.mockResolvedValue({ revoked: ['audit_log', 'audit_log_chain_anchor'], absent: [] })
    lc.kernelAuditAppendOnlyProblems.mockImplementation(async () => (order.push('check'), []))
    lc.ensureKernelAppReaderFor.mockImplementation(async () => (order.push('app-reader'), { absent: [] }))
    await ensureKernelPostMigrationPrivileges(server, T, () => {})
    expect(order).toEqual(['check', 'app-reader'])
    expect(lc.ensureKernelAppReaderFor).toHaveBeenCalledWith(server, T)
  })

  it('idt tables the kernel-api chain has not created yet are logged, not fatal (it runs after this step on a new customer)', async () => {
    lc.ensureKernelPurgeGrants.mockResolvedValue({ granted: [], absent: [] })
    lc.ensureKernelAuditAppendOnly.mockResolvedValue({ revoked: ['audit_log', 'audit_log_chain_anchor'], absent: [] })
    lc.kernelAuditAppendOnlyProblems.mockResolvedValue([])
    lc.ensureKernelAppReaderFor.mockResolvedValue({ absent: ['body', 'person'] })
    const logs: string[] = []
    await ensureKernelPostMigrationPrivileges(server, T, (m) => logs.push(m))
    expect(logs.join(' | ')).toMatch(/app reader on idt: 2 table\(s\) not created yet/)
  })

  it('FAILS the step when the app reader cannot be asserted (a post-condition that does not hold is not a provisioned customer)', async () => {
    lc.ensureKernelPurgeGrants.mockResolvedValue({ granted: [], absent: [] })
    lc.ensureKernelAuditAppendOnly.mockResolvedValue({ revoked: ['audit_log', 'audit_log_chain_anchor'], absent: [] })
    lc.kernelAuditAppendOnlyProblems.mockResolvedValue([])
    lc.ensureKernelAppReaderFor.mockRejectedValueOnce(new Error('the app role k_x_app is not the explicit reader'))
    await expect(ensureKernelPostMigrationPrivileges(server, T, () => {})).rejects.toThrow(/explicit reader/)
  })

  it('an absent purge table is logged, not fatal (the pre-existing behaviour)', async () => {
    lc.ensureKernelPurgeGrants.mockResolvedValue({ granted: [], absent: ['event_consumption'] })
    lc.ensureKernelAuditAppendOnly.mockResolvedValue({ revoked: ['audit_log', 'audit_log_chain_anchor'], absent: [] })
    lc.kernelAuditAppendOnlyProblems.mockResolvedValue([])
    const logs: string[] = []
    await ensureKernelPostMigrationPrivileges(server, T, (m) => logs.push(m))
    expect(logs.join(' | ')).toContain('event_consumption')
  })
})

// TASK-033-a r1 MED: the helper above is proven in isolation; this proves the REAL provisioning step
// calls it. customerAdapters().kernel.migrate is what `gremion-tenant create` runs after the kernel
// chain; if the REVOKE were unwired from it, every test above would stay green and a new customer's
// app role would keep DELETE on the governance record.
describe('customerAdapters.kernel.migrate: the append-only REVOKE is wired into the real step', () => {
  let secretsDir: string
  beforeEach(() => {
    vi.clearAllMocks()
    secretsDir = mkdtempSync(join(tmpdir(), 'gremion-adapters-'))
    writeFileSync(join(secretsDir, `tenant_${C.slug}_db`), 'postgresql://k_app:pw@pgbouncer:6432/t_x__kernel\n')
    vi.stubEnv('GREMION_DISABLE_SEEDS', 'true')
    reg.getTenantById.mockResolvedValue({ id: C.id, slug: C.slug, status: 'provisioning' })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(secretsDir, { recursive: true, force: true })
  })

  it('runs the kernel chain, THEN the purger grants, THEN the audit REVOKE, THEN reads the post-condition', async () => {
    const order: string[] = []
    vi.mocked(runWithTenant).mockImplementation(async (_ctx, fn) => (order.push('chain'), fn()))
    vi.mocked(runMigrations).mockImplementation(async () => void order.push('runMigrations'))
    lc.ensureKernelPurgeGrants.mockImplementation(async () => (order.push('grants'), { granted: [], absent: [] }))
    lc.ensureKernelAuditAppendOnly.mockImplementation(async () => (order.push('append-only'), { revoked: ['audit_log', 'audit_log_chain_anchor'], absent: [] }))
    lc.kernelAuditAppendOnlyProblems.mockImplementation(async () => (order.push('check'), []))
    const { a } = adapters(kcFake(true), undefined, secretsDir)
    await a.kernel.migrate(C)
    expect(order).toEqual(['chain', 'runMigrations', 'grants', 'append-only', 'check'])
    expect(lc.ensureKernelAuditAppendOnly).toHaveBeenCalledWith(expect.anything(), C.id)
  })

  it('a privilege still held after the REVOKE fails the migrate step itself (the customer is not marked provisioned)', async () => {
    vi.mocked(runWithTenant).mockImplementation(async (_ctx, fn) => fn())
    lc.ensureKernelPurgeGrants.mockResolvedValue({ granted: [], absent: [] })
    lc.ensureKernelAuditAppendOnly.mockResolvedValue({ revoked: ['audit_log', 'audit_log_chain_anchor'], absent: [] })
    lc.kernelAuditAppendOnlyProblems.mockResolvedValue(['audit_log: k_x_app still holds DELETE (the kernel audit record is append-only)'])
    const { a } = adapters(kcFake(true), undefined, secretsDir)
    await expect(a.kernel.migrate(C)).rejects.toThrow(/still holds DELETE/)
  })

  it('a failing chain never reaches the REVOKE (nothing to revoke from; the step fails on the chain)', async () => {
    vi.mocked(runWithTenant).mockImplementation(async () => {
      throw new Error('migration 0059 failed')
    })
    const { a } = adapters(kcFake(true), undefined, secretsDir)
    await expect(a.kernel.migrate(C)).rejects.toThrow(/0059 failed/)
    expect(lc.ensureKernelAuditAppendOnly).not.toHaveBeenCalled()
  })
})

// TASK-033-a r1 MED: the reconcile verb's DB-level half. scripts/tenant-provision.ts reconcileOne
// delegates to reconcileKernelAudit (reconcile-wiring.test.ts proves it does); here the helper is
// proven to call the tenant-store read for verify and the tenant-store REVOKE for apply.
describe('reconcileKernelAudit: the reconcile verb reads and re-asserts the audit privileges', () => {
  beforeEach(() => vi.clearAllMocks())
  const server = { marker: 'server' } as never
  const T = '0192f1a2-3b4c-7d5e-8f60-718293a4b5c6'
  const green = { realm: 'musterstadt', ok: true, checks: [{ name: 'ssl-required' as const, ok: true, detail: '' }], applied: [], repairHost: [] }

  it('verify-only reads the effective privileges of THIS tenant and never revokes', async () => {
    lc.kernelAuditAppendOnlyProblems.mockResolvedValue(['audit_log: k_x_app still holds DELETE (the kernel audit record is append-only)'])
    const r = await reconcileKernelAudit(green, server, T, true)
    // requirePresent: an absent audit_log / chain anchor is a PROBLEM for reconcile, exactly as it is fatal at provisioning
    expect(lc.kernelAuditAppendOnlyProblems).toHaveBeenCalledWith(server, T, { requirePresent: true })
    expect(lc.ensureKernelAuditAppendOnly).not.toHaveBeenCalled()
    expect(r.ok).toBe(false)
    expect(r.checks.at(-1)).toMatchObject({ name: 'audit-append-only', ok: false })
  })

  it('verify-only turns red for an ABSENT audit table (the read asks for requirePresent and its problem surfaces)', async () => {
    lc.kernelAuditAppendOnlyProblems.mockImplementation(async (_s: unknown, _t: unknown, o?: { requirePresent?: boolean }) =>
      o?.requirePresent ? ['audit_log: table is absent (the kernel chain has not created it)'] : [],
    )
    const r = await reconcileKernelAudit(green, server, T, true)
    expect(r.ok).toBe(false)
    expect(r.checks.at(-1)!.detail).toContain('audit_log')
  })

  it('apply does not discard `absent`: a repair that finds the table missing stays RED even if the re-read is clean', async () => {
    lc.kernelAuditAppendOnlyProblems.mockResolvedValue([])
    lc.ensureKernelAuditAppendOnly.mockResolvedValue({ revoked: ['audit_log_chain_anchor'], absent: ['audit_log'] })
    // a first read with a problem triggers the repair; the repair reports audit_log absent
    lc.kernelAuditAppendOnlyProblems.mockResolvedValueOnce(['audit_log_chain_anchor: k_x_app still holds INSERT'])
    const r = await reconcileKernelAudit(green, server, T, false)
    expect(lc.ensureKernelAuditAppendOnly).toHaveBeenCalledWith(server, T)
    expect(r.ok).toBe(false)
    expect(r.checks.at(-1)!.detail).toContain('audit_log')
    expect(r.applied).not.toContain('audit-append-only')
  })

  it('apply runs the tenant-store REVOKE for THIS tenant, re-reads, and the report turns green', async () => {
    lc.kernelAuditAppendOnlyProblems.mockResolvedValueOnce(['audit_log: k_x_app still holds DELETE']).mockResolvedValue([])
    lc.ensureKernelAuditAppendOnly.mockResolvedValue({ revoked: ['audit_log', 'audit_log_chain_anchor'], absent: [] })
    const r = await reconcileKernelAudit(green, server, T, false)
    expect(lc.ensureKernelAuditAppendOnly).toHaveBeenCalledWith(server, T)
    expect(lc.kernelAuditAppendOnlyProblems).toHaveBeenCalledTimes(2)
    expect(lc.kernelAuditAppendOnlyProblems).toHaveBeenLastCalledWith(server, T, { requirePresent: true })
    expect(r.ok).toBe(true)
    expect(r.applied).toContain('audit-append-only')
  })
})

describe('kernelServer: every admin open of a customer database pins search_path (r33f CRIT)', () => {
  it('open() sends search_path=pg_catalog as a startup parameter (it overrides the owner\'s ALTER DATABASE SET)', async () => {
    const server = kernelServer('postgresql://postgres:x@postgres:5432/postgres')
    try {
      await server.open('t_0192f1a23b4c7d5e8f60718293a4b5c6__kernel')
      const call = pg.calls.find((c) => c.url.endsWith('/t_0192f1a23b4c7d5e8f60718293a4b5c6__kernel'))
      expect(call?.opts.connection).toMatchObject({ search_path: 'pg_catalog' })
    } finally {
      await server.close()
    }
  })
})

// #49: a tenant created before the fix has a root:root config.json that gremion-ui cannot read; a
// re-run of tenant-create must hand it to the reader instead of reporting "already there" and leaving it.
describe('customerAdapters.config.ensure: an existing config is handed to the reader (#49)', () => {
  it('calls repairConfigOwner on an existing config and does not rewrite it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfg49-'))
    const existing = join(dir, 'config.json')
    writeFileSync(existing, '{"product":"x"}\n')
    const repaired: string[] = []
    const writes: string[] = []
    const a = customerAdapters({
      apexDomain: 'platform.example', tenantSecretsDir: '/secrets', runtimeDatabaseUrl: 'postgresql://gremion:x@pgbouncer:6432/gremion',
      kernelAdminUrl: 'postgresql://postgres:x@postgres:5432/postgres', configFile: '/nonexistent/config.json', bodyName: 'Rat', edge: null,
      governanceAdminUrl: 'postgresql://governance:x@governance-postgres:5432/postgres', governanceSecretsDir: '/nonexistent/governance',
      governanceMigrationsDir: '/nonexistent/migrations', releaseRef: 'dist-unit', writeGovernanceSecretFile: async () => {},
      storageRoot: null, manifests: [], loadBaseRealm: () => ({}), genSecret: () => 'g', writeSecretFile: async () => {},
      writeConfigFile: (p) => void writes.push(p), repairConfigOwner: (p) => void repaired.push(p), makePrivateDir: () => {}, kc: {} as never,
    })
    reg.configPathForTenant.mockReturnValueOnce(existing)
    try {
      await expect(a.config.ensure(C)).resolves.toBe(false)
      expect(repaired).toEqual([existing])
      expect(writes).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// Kernel issue #88: ensureTenantAccount is declarative -- a module set without kernel-api deletes the seed the
// kernel API relay reads. Every broker.ensure (create phase B, enable, disable, suspend, resume) therefore
// carries the platform identities beside the registry's module set.
describe('customerAdapters.broker.ensure: the kernel-api identity rides with every module set (#88)', () => {
  it('passes the module set plus kernel-api, sorted, to nats-auth; the empty (suspended) set keeps kernel-api', async () => {
    const { ensureTenantAccount } = await import('@gremion/nats-auth')
    const ensure = vi.mocked(ensureTenantAccount)
    ensure.mockClear()
    const { a } = adapters(kcFake(true))
    await a.broker.ensure(C, ['finance', 'calendar'])
    expect(ensure).toHaveBeenLastCalledWith({ tenant: 'musterstadt', modules: ['calendar', 'finance', 'kernel-api'] })
    await a.broker.ensure(C, [])
    expect(ensure).toHaveBeenLastCalledWith({ tenant: 'musterstadt', modules: ['kernel-api'] })
  })
})

// gremion#82: the member-import verbs (seed-vertical, import-validate, import-apply) run on an ACTIVE
// customer. inProvisioningContext refuses an active row (the Q21 guard stays as it is), so they use
// inActiveContext: the ordinary tenant context (resolveTenantById: active rows only, null otherwise),
// the pool evicted before and after, no owner-role url override.
describe('inActiveContext: a tenant context for an active customer only (gremion#82)', () => {
  const ctx = { id: C.id, slug: C.slug }
  // resolveTenantById's contract (registry.ts): the context for an active row, null for any other status
  const registryRow = (status: string) => reg.resolveTenantById.mockImplementation(async () => (status === 'active' ? ctx : null))
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(runWithTenant).mockImplementation(async (_ctx, fn) => fn())
  })

  it('runs fn inside runWithTenant with the resolved context for an active row, and returns its value', async () => {
    registryRow('active')
    const seen: unknown[] = []
    vi.mocked(runWithTenant).mockImplementation(async (c, fn) => (seen.push(c), fn()))
    await expect(inActiveContext(C, async () => 'done')).resolves.toBe('done')
    expect(reg.resolveTenantById).toHaveBeenCalledWith(C.id)
    expect(seen).toEqual([ctx])
    expect(reg.contextForProvisioningTenant).not.toHaveBeenCalled()
  })

  it('evicts the tenant pool before the context is built and again after fn', async () => {
    registryRow('active')
    const order: string[] = []
    reg.evictTenantRuntime.mockImplementation(() => void order.push('evict'))
    reg.resolveTenantById.mockImplementation(async () => (order.push('resolve'), ctx))
    await inActiveContext(C, async () => void order.push('fn'))
    expect(order).toEqual(['evict', 'resolve', 'fn', 'evict'])
    expect(reg.evictTenantRuntime).toHaveBeenCalledWith(C.id)
    reg.evictTenantRuntime.mockReset()
  })

  it.each(['provisioning', 'suspended', 'deleting'])('throws for a %s row and never runs fn', async (status) => {
    registryRow(status)
    const fn = vi.fn(async () => 'never')
    await expect(inActiveContext(C, fn)).rejects.toThrow(/not active/)
    expect(fn).not.toHaveBeenCalled()
    expect(runWithTenant).not.toHaveBeenCalled()
  })

  it('evicts the pool in finally when fn throws, and when the row is not active', async () => {
    registryRow('active')
    reg.evictTenantRuntime.mockClear()
    await expect(inActiveContext(C, async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(reg.evictTenantRuntime).toHaveBeenCalledTimes(2)
    reg.evictTenantRuntime.mockClear()
    registryRow('suspended')
    await expect(inActiveContext(C, async () => 1)).rejects.toThrow(/not active/)
    expect(reg.evictTenantRuntime).toHaveBeenCalledTimes(2)
  })
})

// The create flow's board location flag: the adapter picks the kernel context by the customer's status (a
// create is `provisioning`, a rerun over a finished customer is `active`), runs the flag writer on THAT
// customer's connection, and never reaches for another customer's (the pool is dropped around the call).
describe('customerAdapters.boardLocation: the flag is written in the own kernel context of the customer', () => {
  /** a connection that reads `module` at once, so the writer returns without a transaction */
  const connectionReading = (location: string | null) => Object.assign(async () => (location === null ? [] : [{ location }]), { begin: vi.fn() })
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(runWithTenant).mockImplementation(async (_ctx, fn) => fn())
    reg.contextForProvisioningTenant.mockResolvedValue({ id: C.id })
    reg.resolveTenantById.mockResolvedValue({ id: C.id })
    vi.mocked(getDb).mockReturnValue(connectionReading('module') as never)
  })

  it('a provisioning customer is served through the provisioning context', async () => {
    reg.getTenantById.mockResolvedValue({ id: C.id, slug: C.slug, status: 'provisioning' })
    const { a } = adapters(kcFake(true))
    await expect(a.boardLocation.setModule(C)).resolves.toEqual({ changed: false })
    expect(reg.contextForProvisioningTenant).toHaveBeenCalledTimes(1)
    expect(reg.resolveTenantById).not.toHaveBeenCalled()
  })

  it('an active customer (a rerun of the create) is served through the active context', async () => {
    reg.getTenantById.mockResolvedValue({ id: C.id, slug: C.slug, status: 'active' })
    const { a } = adapters(kcFake(true))
    await expect(a.boardLocation.setModule(C)).resolves.toEqual({ changed: false })
    expect(reg.resolveTenantById).toHaveBeenCalledTimes(1)
    expect(reg.contextForProvisioningTenant).not.toHaveBeenCalled()
  })

  it('an active customer is never flipped: kernel is refused (the move carries it), with no transaction opened', async () => {
    reg.getTenantById.mockResolvedValue({ id: C.id, slug: C.slug, status: 'active' })
    const conn = connectionReading('kernel')
    vi.mocked(getDb).mockReturnValue(conn as never)
    const { a } = adapters(kcFake(true))
    await expect(a.boardLocation.setModule(C)).rejects.toMatchObject({ code: 'CUSTOMER_STATE', message: expect.stringContaining('not part of this release') })
    expect(conn.begin).not.toHaveBeenCalled()
  })

  it('a provisioning customer with no row is written (a transaction is opened)', async () => {
    reg.getTenantById.mockResolvedValue({ id: C.id, slug: C.slug, status: 'provisioning' })
    const conn = connectionReading(null)
    conn.begin.mockResolvedValue(true)
    vi.mocked(getDb).mockReturnValue(conn as never)
    const { a } = adapters(kcFake(true))
    await a.boardLocation.setModule(C).catch(() => {}) // the read-back of this stand-in sees no row; only the write path is asserted
    expect(conn.begin).toHaveBeenCalledTimes(1)
  })

  it('a customer without a control row fails by name and runs nothing', async () => {
    reg.getTenantById.mockResolvedValue(null)
    const { a } = adapters(kcFake(true))
    await expect(a.boardLocation.setModule(C)).rejects.toThrow(/has no control row/)
    expect(runWithTenant).not.toHaveBeenCalled()
  })

  it('drops the pool after the call, also when the writer throws', async () => {
    reg.getTenantById.mockResolvedValue({ id: C.id, slug: C.slug, status: 'provisioning' })
    vi.mocked(getDb).mockReturnValue(connectionReading('moving') as never)
    reg.evictTenantRuntime.mockClear()
    const { a } = adapters(kcFake(true))
    await expect(a.boardLocation.setModule(C)).rejects.toMatchObject({ code: 'CUSTOMER_STATE' })
    expect(reg.evictTenantRuntime).toHaveBeenCalledTimes(2)
  })
})

// The move of the roster to the kernel model: the adapter picks the context by the customer's status like the board location does, hands the operation the
// context's own Keycloak client, and asserts the app role's access to idt first (the system writer writes as that role).
describe('customerAdapters.roster: adoption runs in the own context of the customer', () => {
  const ANSWER = { status: 'pending', code: 'idt_missing', next: `adopt-kernel-roster ${C.slug}` } as const
  const admin = { getUser: vi.fn(), listRealmRoleMembers: vi.fn() }
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(runWithTenant).mockImplementation(async (_ctx, fn) => fn())
    vi.mocked(getTenant).mockReturnValue({ id: C.id, kcAdminClient: admin } as never)
    reg.contextForProvisioningTenant.mockResolvedValue({ id: C.id })
    reg.resolveTenantById.mockResolvedValue({ id: C.id })
    adoption.adoptKernelRoster.mockResolvedValue(ANSWER)
  })

  it('a provisioning customer is served through the provisioning context, an active one through the active context', async () => {
    reg.getTenantById.mockResolvedValue({ id: C.id, slug: C.slug, status: 'provisioning' })
    const { a } = adapters(kcFake(true))
    await expect(a.roster.adoptKernelRoster(C)).resolves.toEqual(ANSWER)
    expect(reg.contextForProvisioningTenant).toHaveBeenCalledTimes(1)
    expect(reg.resolveTenantById).not.toHaveBeenCalled()
    vi.clearAllMocks()
    vi.mocked(runWithTenant).mockImplementation(async (_ctx, fn) => fn())
    vi.mocked(getTenant).mockReturnValue({ id: C.id, kcAdminClient: admin } as never)
    reg.resolveTenantById.mockResolvedValue({ id: C.id })
    adoption.adoptKernelRoster.mockResolvedValue(ANSWER)
    reg.getTenantById.mockResolvedValue({ id: C.id, slug: C.slug, status: 'active' })
    await a.roster.adoptKernelRoster(C)
    expect(reg.resolveTenantById).toHaveBeenCalledTimes(1)
    expect(reg.contextForProvisioningTenant).not.toHaveBeenCalled()
  })

  it('hands over the context\'s own admin client, the next command with the slug, and nothing about a person', async () => {
    reg.getTenantById.mockResolvedValue({ id: C.id, slug: C.slug, status: 'provisioning' })
    const { a } = adapters(kcFake(true))
    await a.roster.adoptKernelRoster(C)
    const given = adoption.adoptKernelRoster.mock.calls[0]![0] as { kc: unknown; nextCommand: string; ensureAppReader: () => Promise<void> }
    expect(given.kc).toBe(admin)
    expect(given.nextCommand).toBe(`adopt-kernel-roster ${C.slug}`)
  })

  it('asserts the app reader on idt for THIS customer first, and closes its server', async () => {
    reg.getTenantById.mockResolvedValue({ id: C.id, slug: C.slug, status: 'provisioning' })
    const { a } = adapters(kcFake(true))
    await a.roster.adoptKernelRoster(C)
    expect(lc.ensureKernelAppReaderFor).not.toHaveBeenCalled() // not before the operation asks
    await (adoption.adoptKernelRoster.mock.calls[0]![0] as { ensureAppReader: () => Promise<void> }).ensureAppReader()
    expect(lc.ensureKernelAppReaderFor).toHaveBeenCalledTimes(1)
    expect(lc.ensureKernelAppReaderFor.mock.calls[0]).toEqual([expect.anything(), C.id])
  })

  it('a customer without a control row fails by name and runs nothing', async () => {
    reg.getTenantById.mockResolvedValue(null)
    const { a } = adapters(kcFake(true))
    await expect(a.roster.adoptKernelRoster(C)).rejects.toThrow(/has no control row/)
    expect(adoption.adoptKernelRoster).not.toHaveBeenCalled()
  })
})

describe('appLoginPassword: the password the reconcile check of the app role logs in with', () => {
  it('is the one of the database secret, decoded; null where there is no secret file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gremion-app-login-'))
    try {
      expect(appLoginPassword(dir, C.slug)).toBeNull()
      writeFileSync(join(dir, `tenant_${C.slug}_db`), 'postgres://k_x_app:p%40ss@pgbouncer:6432/t_x__kernel\n')
      expect(appLoginPassword(`${dir}/`, C.slug)).toBe('p@ss')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
