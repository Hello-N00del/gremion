// src/lib/server/tenant/provisioner/reconcile.ts
// P2.1c (T11) — the R5 drift guard. `reconcile [--verify-only] <slug>|--all`
// asserts (verify) and repairs (apply) the §4 realm contract on EVERY realm
// (including a realm whose client URIs were never minted from a tenant host),
// so realm-template drift gets a mechanical answer from day one. The same
// module backs S5's P2.3 acceptance and the #254/#240 live replay at S4.
//
// PURE over an INJECTED KcTransport (the same transport KcProvisionApi takes), so
// the whole verify+apply flow is unit-testable with a scripted fake KC. The CLI
// (scripts/tenant-provision.ts) supplies the live token-authenticated transport.
//
// Verify reads the live realm via Admin-API GETs and produces one NAMED check per
// §4 contract element (machine-readable JSON + a human table the CLI prints). It
// issues NO mutating calls. Apply replays ONLY the failed checks via the §4-2
// idempotent sequence (KcProvisionApi.configureStepupFlow — flow-exists guard,
// partial realm PUT merging attributes, ORDER: flow before browserFlow), a
// localized sslRequired partial PUT, and the idempotent gremion-admin SA
// realm-management grant (A — assignServiceAccountRealmRoles). Drifts the §4-2
// sequence cannot mechanically repair (per-tenant exact URIs, fixture users,
// fullScopeAllowed, the gremion-ui sub-mapper) are REPORTED but never auto-repaired — a
// re-import is the operator's answer. The one exception among the sub checks is
// `bearer-clients-sub` (TASK-033-a): it adds the missing sub mapper / scope. `vorstand-role`
// (Karenz phase 1) is repaired too: apply creates the realm role and its gremion-ui scope mapping.
// `update-email-action` and `update-email-verification` (the verified e-mail change of Settings > Profil) are repaired
// as well: the action's config, then the action enabled on its live representation (an action the realm does not
// register at all stays reported).
import {
  adminApiStatus,
  KcProvisionApi,
  masterAdminClientId,
  REALM_CREATOR_ROLES,
  realmSeg,
  stepup2faGateProblem,
  type FlowExecRep,
  type KcTransport,
} from './kc-admin-api'
import { ADMIN_CLIENT_ID, GREMION_ADMIN_SA_REALM_ROLES, ACCOUNT_CONSOLE_CLIENT_ID, UPDATE_EMAIL_ACTION, UPDATE_EMAIL_ACTION_CONFIG } from './pipeline'
import { frontendUrlFor, REALM_PASSWORD_POLICY, TENANT_EMAIL_THEME } from './realm-doc'
import type { TenantStatus } from '../registry'
import { DEFAULT_AUDIENCES } from '../../../auth/audience'

/** The exact, ordered set of named checks reconcile runs (the §4 contract). */
export const RECONCILE_CHECK_NAMES = [
  'ssl-required', // §4-3  sslRequired == all (#139/G-080)
  'browser-flow', // §4-1  realm.browserFlow == browser-stepup
  'otp-policy', // §4-1  totp / HmacSHA1 / 6 digits / 30s period
  'acr-loa-map', // §4-1  realm attribute acr.loa.map == {"loa1":1,"loa2":2}
  'stepup-flow', // §4-1  browser-stepup flow + stepup-1fa/2fa subflows exist
  'stepup-loa-config', // §4-1  Condition-LoA configs (loa1/36000, loa2/300)
  'stepup-2fa-otp-gate', // sweep 2 #3  stepup-2fa = REQUIRED subflow [OTP ALTERNATIVE, deny-access ALTERNATIVE]; never a REQUIRED OTP form (enrol-then-loa2)
  'password-policy', // sweep 2 #6  realm passwordPolicy == REALM_PASSWORD_POLICY
  'gremion-ui-client', // §4-1  the gremion-ui client exists
  'gremion-ui-acr-mapper', // §4-1  acr protocol-mapper on gremion-ui
  'gremion-ui-sub-mapper', // §4-1  uid sub protocol-mapper on gremion-ui
  'gremion-ui-auth-time-mapper', // TASK-081  auth_time claim (user-session note AUTH_TIME) on gremion-ui: no claim, no fresh step-up
  'gremion-ui-kernel-audience-mapper', // user management  audience gremion-kernel-api in the gremion-ui access token: the kernel API refuses the Bearer roster writes without it
  'bearer-clients-sub', // TASK-033-a  every client whose tokens reach the Bearer branch issues `sub` in its access token
  'gremion-ui-redirect-uris', // §4-4  exact per-tenant redirect URIs (#240)
  'gremion-ui-web-origins', // §4-4  exact per-tenant web-origins (#240)
  'gremion-ui-pkce', // sweep 2 #6  pkce.code.challenge.method == S256 on gremion-ui
  'full-scope-allowed', // #254   fullScopeAllowed == false on gremion-ui
  'gremion-admin-sa-roles', // (A)   gremion-admin SA holds the realm-management role(s)
  'no-fixture-users', // #239   no seed-subject id and no template fixture username (TASK-043 Q10)
  'smtp-server', // TASK-043 R-E5b: the realm sends as its OWN kc-<token>@ principal, no sentinel
  'frontend-url', // TASK-043 r4: attributes.frontendUrl == https://<tenant host>/auth (mailed links, iss)
  'vorstand-role', // Karenz phase 1: the standard realm role `vorstand` exists AND sits in the gremion-ui scope mappings (fullScopeAllowed is false, so a role absent there never reaches a token)
  'update-email-action', // the required action UPDATE_EMAIL is registered AND enabled (Keycloak ships it disabled): Settings > Profil offers the e-mail change only then
  'account-console-disabled', // the built-in account-console client is disabled (no client scopes on a customer realm, so its page is broken; the app edits the profile). Absent = nothing to disable
  'update-email-verification', // the action's own config verifyEmail == "true": Keycloak 26.6.1 then mails the new address a confirmation link instead of applying it at once
  'email-theme', // realm.emailTheme == gremion (the du wording of the mails Keycloak sends); a realm made before the template selected it keeps the stock formal theme
] as const

/** Failed checks only the HOST can repair (TASK-043 Q7): the realm's sender is
 *  re-stamped by `gremion-vendor-mail realm-smtp --tenant --rotate`, never in
 *  process (tenant-create is not on the mail network, and in-process
 *  reconcile never rotates a principal). */
export const HOST_REPAIRED_CHECKS: readonly ReconcileCheckName[] = ['smtp-server']

export type ReconcileCheckName = (typeof RECONCILE_CHECK_NAMES)[number]

/** DB-level checks the verb appends to a realm report (withKernelAuditCheck); not part of the realm contract. */
export const KERNEL_DB_CHECK_NAMES = ['audit-append-only'] as const
export type KernelDbCheckName = (typeof KERNEL_DB_CHECK_NAMES)[number]

/** Re-ensure checks (kernel issues #88, #89): create-time provisioning that a later release extends is
 *  never re-applied to customers created earlier, so each is a check that reads the post-condition and an
 *  idempotent repair that `--apply` runs (reconcile-reensure.ts). Entries of their own, not part of the realm
 *  contract list above. */
export const REENSURE_CHECK_NAMES = [
  'purger-connect', // #89  the purger role holds CONNECT, schema USAGE and the purge-table grants on the customer's kernel database (the purge run logs in as it)
  'kernel-app-reader', // user management (U3)  the app role's explicit grants on the kernel model idt.* (SELECT on twelve tables, INSERT and UPDATE on nine, never DELETE or TRUNCATE), asserted from its direct grants, so gremion-ui's roster access does not depend on the owner membership (TASK-192); the kernel API uses the same role and needs its own grants before that membership is removed
  'kernel-api-nats-seed', // #88  the kernel-api NATS seed of the customer exists and the broker serves its account
] as const
export type ReensureCheckName = (typeof REENSURE_CHECK_NAMES)[number]

/** A single named contract check result (machine-readable). */
export interface NamedCheck {
  name: ReconcileCheckName
  ok: boolean
  /** Human-readable reason on failure (empty on pass). */
  detail: string
}

/** A check of a report: a realm contract check, or the DB-level one withKernelAuditCheck appends. */
export interface ReportCheck {
  name: ReconcileCheckName | KernelDbCheckName | ReensureCheckName
  ok: boolean
  detail: string
}

export interface ReconcileReport {
  realm: string
  /** True iff EVERY check passed (verify-only exits 1 when false). */
  ok: boolean
  checks: ReportCheck[]
  /** In apply mode: the failed check names whose repair was replayed. */
  applied: (ReconcileCheckName | KernelDbCheckName | ReensureCheckName)[]
  /** Failed checks whose repair is the host's (`repair: host`, HOST_REPAIRED_CHECKS). */
  repairHost: ReconcileCheckName[]
}

// ── (C) reconcile --all fleet driver ────────────────────────────────────────
/** The tenant statuses that OWN a live realm reconcile can read. `active` +
 *  `suspended` carry a real KC realm (a suspended tenant's realm still exists —
 *  the suspension is a control-row status flip, not a realm delete). The other
 *  three do NOT: `provisioning` has no realm yet (the pipeline may not have
 *  reached realm-create), `deleting`/`deleted` are tombstones whose realm has
 *  been (or is being) dropped — reconcile's first `get<RealmRep>('')` would 404
 *  on them. `--all` therefore SKIPS these so one tombstone never aborts the whole
 *  fleet pass. Mirrors the realm-bearing distinction the lifecycle state machine
 *  already enforces (registry.suspendTenant/resumeTenant). */
export const REALM_BEARING_STATUSES: readonly TenantStatus[] = ['active', 'suspended'] as const
export function isRealmBearing(status: TenantStatus): boolean {
  return (REALM_BEARING_STATUSES as readonly string[]).includes(status)
}

/** The minimal tenant shape `reconcileFleet` needs (a structural subset of the
 *  registry `Tenant`) — keeps the fleet driver pure and unit-testable without a
 *  control-DB row. */
export interface FleetTenant {
  slug: string
  status: TenantStatus
  realmName: string
}

/** One per-tenant outcome in a `--all` pass. `skipped` rows are non-realm-bearing
 *  tenants the pass deliberately did NOT touch (never a failure); `error` rows are
 *  genuine reconcile throws (network/Admin-API) — those make the whole pass fail. */
export interface FleetRow {
  slug: string
  realm: string
  outcome: 'reconciled' | 'skipped' | 'error'
  /** Present on outcome==='reconciled' (the §4 contract report). */
  report?: ReconcileReport
  /** Present on outcome==='skipped' (the status that excluded it). */
  skippedStatus?: TenantStatus
  /** Present on outcome==='error' (the throw message). */
  error?: string
}

export interface FleetReport {
  rows: FleetRow[]
  /** True iff ANY reconciled report failed its checks OR any tenant threw. A pass
   *  over a fleet whose only non-green row is a SKIPPED tombstone stays clean. */
  anyFailed: boolean
}

/** Drive `reconcile --all` across a fleet: SKIP every non-realm-bearing tenant
 *  (so a deleted/deleting/provisioning row never aborts the pass on the first
 *  `get<RealmRep>('')`), then run `runOne` for each realm-bearing tenant wrapped
 *  in try/catch so a single tenant's failure (failed checks OR a thrown
 *  Admin-API error) does NOT stop the fleet — it is recorded and `anyFailed` is
 *  set so the CLI still exits 1 on any genuine failure. PURE over the injected
 *  `runOne` (the CLI supplies the live token-authenticated reconcileRealm).
 *  Generic over `T extends FleetTenant` so the CLI's callback receives the FULL
 *  registry `Tenant` (with `issuer` etc.) it needs — no downcast. */
export async function reconcileFleet<T extends FleetTenant>(
  tenants: readonly T[],
  runOne: (tenant: T) => Promise<ReconcileReport>,
): Promise<FleetReport> {
  const rows: FleetRow[] = []
  let anyFailed = false
  for (const tenant of tenants) {
    if (!isRealmBearing(tenant.status)) {
      rows.push({ slug: tenant.slug, realm: tenant.realmName, outcome: 'skipped', skippedStatus: tenant.status })
      continue
    }
    try {
      const report = await runOne(tenant)
      rows.push({ slug: tenant.slug, realm: tenant.realmName, outcome: 'reconciled', report })
      if (!report.ok) anyFailed = true
    } catch (err) {
      rows.push({
        slug: tenant.slug,
        realm: tenant.realmName,
        outcome: 'error',
        error: err instanceof Error ? err.message : String(err),
      })
      anyFailed = true
    }
  }
  return { rows, anyFailed }
}

export interface ReconcileOptions {
  realm: string
  /** The tenant's external host (e.g. `t2.council.example`) — for the exact-URI set. */
  tenantHost: string
  /** The deployment apex domain the base template's exact URIs reference. */
  apexDomain: string
  /** The module-neutral base template (parsed realm-export.base.json) — the
   *  expected per-tenant gremion-ui URI set is derived from it by host swap. */
  base: Record<string, unknown>
  /** verify-only = no mutation; apply (false) replays the repairable failures. */
  verifyOnly: boolean
  /** TASK-043 R-E5b: the sender this realm must carry, kc-<token>@<platformDomain>
   *  through mail.<platformDomain>:587 STARTTLS (the realm's own principal). */
  sender: MailSender
  /** TASK-043 Q10: the identities that mark a FIXTURE user -- every seed-subject
   *  id parsed from the kernel chain's *_seed.sql files (pad-agnostic) and every
   *  template fixture username (fixture-identities.ts). */
  fixtures: { ids: ReadonlySet<string>; usernames: ReadonlySet<string> }
  /** One line per realm setting apply changed on its own (the realm name, never user data). Optional. */
  log?: (line: string) => void
}

// ── KC Admin-API shapes (the subset reconcile reads) ──────────────────────────
interface RealmRep {
  sslRequired?: string
  browserFlow?: string
  otpPolicyType?: string
  otpPolicyAlgorithm?: string
  otpPolicyDigits?: number
  otpPolicyPeriod?: number
  passwordPolicy?: string
  emailTheme?: string
  attributes?: Record<string, unknown>
  smtpServer?: Record<string, unknown>
}
interface FlowRep {
  alias?: string
}
type ExecRep = FlowExecRep
interface ConfigRep {
  alias?: string
  config?: Record<string, string>
}
interface ClientRep {
  id?: string
  clientId?: string
  enabled?: boolean
  fullScopeAllowed?: boolean
  attributes?: Record<string, string>
  redirectUris?: string[]
  webOrigins?: string[]
}
interface MapperRep {
  id?: string
  name?: string
  protocolMapper?: string
  config?: Record<string, string>
}
interface ScopeRep {
  id?: string
  name?: string
}
interface RoleRep {
  id?: string
  name?: string
  description?: string
}

/** The standard Vorstand realm role (Karenz phase 1): added to the realm template, repaired here on realms that predate it. */
const VORSTAND_ROLE = 'vorstand'
const VORSTAND_ROLE_DESCRIPTION = 'Vorstand'
interface UserRep {
  id?: string
  username?: string
  serviceAccountClientId?: string
}

/** A template sentinel the base realm carries (realm-export.base.json:12-20). */
const SMTP_SENTINEL = /__SMTP_[A-Z0-9_]*__/

/** PLAN-mail-transport M1: the sender a realm must carry, by deploy-time mail
 *  transport. Host-owned: the host hands it to reconcile (`--sender-json`), the
 *  container reads no mail.env. A descriptor without a `mode` is the stalwart
 *  one (the shape every caller had before the relay existed). The relay
 *  descriptor carries NO password (the host holds that secret). */
export type MailSender =
  | { mode?: 'stalwart'; platformDomain: string; token: string }
  | { mode: 'relay'; platformDomain: string; host: string; port: number; fromAddress: string; user: string }

/** The host's descriptor (`--sender-json`) -> a MailSender. Absent = stalwart. Pure; throws on anything off. */
export function parseMailSenderJson(raw: string | undefined, platformDomain: string, token: string): MailSender {
  if (raw === undefined || raw === '') return { mode: 'stalwart', platformDomain, token }
  let j: unknown
  try {
    j = JSON.parse(raw)
  } catch {
    throw new Error('reconcile: --sender-json is not JSON (sender descriptor)')
  }
  if (typeof j !== 'object' || j === null || Array.isArray(j)) throw new Error('reconcile: --sender-json is not an object (sender descriptor)')
  const o = j as Record<string, unknown>
  if (o.mode === 'stalwart') return { mode: 'stalwart', platformDomain, token }
  if (o.mode !== 'relay') throw new Error(`reconcile: --sender-json mode ${JSON.stringify(o.mode)} is neither relay nor stalwart`)
  if ('password' in o) throw new Error('reconcile: --sender-json must not carry a password (the host holds the relay secret)')
  const host = typeof o.host === 'string' ? o.host.trim() : ''
  if (!host) throw new Error('reconcile: relay sender descriptor has no host')
  const port = o.port
  if (typeof port !== 'number' || !Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('reconcile: relay sender descriptor has a bad port')
  const fromAddress = typeof o.fromAddress === 'string' ? o.fromAddress.trim() : ''
  if (!fromAddress) throw new Error('reconcile: relay sender descriptor has no fromAddress')
  const user = typeof o.user === 'string' ? o.user.trim() : ''
  return { mode: 'relay', platformDomain, host, port, fromAddress, user }
}

/** TASK-043 R-E5b / PLAN-mail-transport M1: the realm's smtpServer against the
 *  sender its deploy-time mail transport requires. Pure. */
export function smtpServerProblems(smtp: Record<string, unknown> | undefined, sender: MailSender): string[] {
  const s = smtp ?? {}
  const str = (k: string): string => (typeof s[k] === 'string' ? (s[k] as string) : '')
  const problems: string[] = []
  if (SMTP_SENTINEL.test(JSON.stringify(s))) problems.push('an unresolved __SMTP_*__ template sentinel')
  if (sender.mode === 'relay') return relaySmtpProblems(s, sender, problems)
  const want = `kc-${sender.token}@${sender.platformDomain}`
  // A realm stamped for the relay while this host runs stalwart: named residue.
  if (str('host') !== `mail.${sender.platformDomain}` && str('from').startsWith('no-reply@') && !str('user').startsWith('kc-')) {
    problems.push(`the realm carries a relay stamp (host ${JSON.stringify(str('host'))}, from ${str('from')}) but MAIL_TRANSPORT is stalwart -- migration residue`)
  }
  for (const k of ['user', 'from'] as const) {
    const v = str(k)
    if (v === want) continue
    if (v.startsWith('platform@')) problems.push(`${k} is the retired shared sender ${v}`)
    else if (/^kc-[a-z0-9_]+@/.test(v)) problems.push(`${k} is ANOTHER customer's principal ${v}`)
    else problems.push(`${k} is ${JSON.stringify(v)}`)
  }
  if (str('host') !== `mail.${sender.platformDomain}`) problems.push(`host is ${JSON.stringify(str('host'))}`)
  if (str('port') !== '587') problems.push(`port is ${JSON.stringify(str('port'))}`)
  if (str('starttls') !== 'true') problems.push(`starttls is ${JSON.stringify(str('starttls'))}`)
  if (str('auth') !== 'true') problems.push(`auth is ${JSON.stringify(str('auth'))}`)
  if (str('password') === '') problems.push('no password is set')
  return problems.length ? [`expected ${want} via mail.${sender.platformDomain}:587 STARTTLS; ${problems.join('; ')}`] : []
}

function relaySmtpProblems(s: Record<string, unknown>, sender: Extract<MailSender, { mode: 'relay' }>, problems: string[]): string[] {
  const str = (k: string): string => (typeof s[k] === 'string' ? (s[k] as string) : '')
  const implicitTls = sender.port === 465
  const authenticated = sender.user !== ''
  const user = str('user')
  if (/^kc-[a-z0-9_]+@/.test(user) || /^kc-[a-z0-9_]+@/.test(str('from'))) {
    problems.push(`the realm still carries the per-customer principal ${user.startsWith('kc-') ? user : str('from')} but MAIL_TRANSPORT is relay -- migration residue`)
  } else if (user.startsWith('platform@')) {
    problems.push(`user is the retired shared sender ${user}`)
  } else if (user !== sender.user) {
    problems.push(`user is ${JSON.stringify(user)}`)
  }
  if (str('from') !== sender.fromAddress && !str('from').startsWith('kc-')) problems.push(`from is ${JSON.stringify(str('from'))}`)
  if (str('host') !== sender.host) problems.push(`host is ${JSON.stringify(str('host'))}`)
  if (str('port') !== String(sender.port)) problems.push(`port is ${JSON.stringify(str('port'))}`)
  if (str('starttls') !== (implicitTls ? 'false' : 'true')) problems.push(`starttls is ${JSON.stringify(str('starttls'))}`)
  if (implicitTls && str('ssl') !== 'true') problems.push(`ssl is ${JSON.stringify(str('ssl'))} (port 465 is implicit TLS)`)
  if (str('auth') !== (authenticated ? 'true' : 'false')) problems.push(`auth is ${JSON.stringify(str('auth'))}`)
  if (authenticated && str('password') === '') problems.push('no password is set')
  const via = `${sender.host}:${sender.port} ${implicitTls ? 'implicit TLS' : 'STARTTLS'}`
  return problems.length ? [`expected ${sender.fromAddress} via ${via}${authenticated ? ` as ${sender.user}` : ' (unauthenticated relay)'}; ${problems.join('; ')}`] : []
}

/** The expected acr.loa.map literal (matches the base + the §4-2 apply). */
const ACR_LOA_MAP = '{"loa1":1,"loa2":2}'
/** The repairable check family: those the §4-2 step-up sequence covers. */
const STEPUP_REPAIRABLE: ReconcileCheckName[] = [
  'browser-flow',
  'otp-policy',
  'acr-loa-map',
  'stepup-flow',
  'stepup-loa-config',
  'stepup-2fa-otp-gate',
  'gremion-ui-acr-mapper',
]

function arraysEqualAsSet(a: readonly string[] | undefined, b: readonly string[]): boolean {
  if (!a) return false
  if (a.length !== b.length) return false
  const sa = [...a].sort()
  const sb = [...b].sort()
  return sa.every((v, i) => v === sb[i])
}

/** Derive the EXACT expected per-tenant URI set from the base gremion-ui client by
 *  swapping the apex authority for the tenant host (shapes preserved, never a
 *  wildcard — §4-4), then DROPPING every foreign-host / localhost http(s) entry
 *  (#240 B/C) — exactly as buildTenantRealmDoc does on the provisioned path. The
 *  drift guard therefore enforces no-localhost / no-foreign-host on tenant
 *  realms; a live realm still carrying localhost/foreign URIs FAILS the check. */
function swapHost(value: string, apexDomain: string, tenantHost: string): string {
  return value.split(`https://${apexDomain}`).join(`https://${tenantHost}`)
}
/** Mirror of realm-doc.ts uriAllowedForTenant: an http(s) URI survives only if it
 *  points at the tenant host; custom (non-http) schemes always survive. */
function uriAllowedForTenant(uri: string, tenantHost: string): boolean {
  const lower = uri.toLowerCase()
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return true
  const afterScheme = uri.slice(uri.indexOf('://') + 3)
  const slash = afterScheme.indexOf('/')
  const authority = slash >= 0 ? afterScheme.slice(0, slash) : afterScheme
  return authority === tenantHost
}
function expectedUiUris(
  base: Record<string, unknown>,
  apexDomain: string,
  tenantHost: string,
): { redirectUris: string[]; webOrigins: string[] } {
  const clients = (base.clients as ClientRep[] | undefined) ?? []
  const ui = clients.find((c) => c.clientId === 'gremion-ui')
  // Every tenant (TASK-042 Q8: no default-realm exception; RFC 9700 §2.1 exact
  // redirect-URI matching) gets the apex host swapped for its own host AND every
  // localhost/foreign-host http(s) entry dropped — mirroring buildTenantRealmDoc.
  const map = (xs: string[] | undefined) =>
    (xs ?? [])
      .map((u) => swapHost(u, apexDomain, tenantHost))
      .filter((u) => uriAllowedForTenant(u, tenantHost))
  return { redirectUris: map(ui?.redirectUris), webOrigins: map(ui?.webOrigins) }
}

/** (D) #254: the gremion-ui realm-role scopeMappings the base template carries — the
 *  FLOOR every realm must grant (module roles like `finance` are additive and
 *  config-dependent, so the base first-party set is the always-present minimum a
 *  fullScopeAllowed:false client needs to emit realm_access.roles at all). */
function expectedUiScopeRoles(base: Record<string, unknown>): string[] {
  const scopeMappings = (base.scopeMappings as Array<{ client?: string; roles?: string[] }> | undefined) ?? []
  const ui = scopeMappings.find((sm) => sm.client === 'gremion-ui')
  return [...(ui?.roles ?? [])]
}

/** TASK-033-a: the clients whose access tokens reach hooks.server.ts's Bearer branch are the ones the
 *  verifier accepts the audience of (DEFAULT_AUDIENCES are client ids: gremion-ui, gremion-mobile). */
export const BEARER_CLIENT_IDS: readonly string[] = DEFAULT_AUDIENCES

/** A mapper that puts `sub` into the ACCESS token (Bearer tokens are access tokens): Keycloak's own
 *  oidc-sub-mapper (the built-in `basic` scope, 25+) or a property mapper writing claim `sub`. */
function isAccessTokenSubMapper(m: MapperRep): boolean {
  const issuesSub = m.protocolMapper === 'oidc-sub-mapper' || m.config?.['claim.name'] === 'sub'
  return issuesSub && m.config?.['access.token.claim'] === 'true'
}

/**
 * The auth_time mapper the base template's gremion-ui client carries (docker/keycloak/realm-export.base.json). Keycloak 26.6
 * emits no auth_time without it, and TASK-081's step-up (TRD-090: acr loa2 AND auth_time within 300 s) then refuses every
 * privileged grant. A realm created before the mapper existed never got it from the template; reconcile reports and repairs it.
 */
const AUTH_TIME_MAPPER_REP = {
  name: 'auth_time',
  protocol: 'openid-connect',
  protocolMapper: 'oidc-usersessionmodel-note-mapper',
  consentRequired: false,
  config: {
    'user.session.note': 'AUTH_TIME',
    'claim.name': 'auth_time',
    'jsonType.label': 'long',
    'id.token.claim': 'true',
    'access.token.claim': 'true',
    'introspection.token.claim': 'true',
  },
}

/** Is this mapper the auth_time one in the form step-up needs (the claim reaches the access token)? */
function isAuthTimeMapper(m: MapperRep): boolean {
  return (
    m.protocolMapper === 'oidc-usersessionmodel-note-mapper' &&
    m.config?.['user.session.note'] === 'AUTH_TIME' &&
    m.config?.['claim.name'] === 'auth_time' &&
    m.config?.['access.token.claim'] === 'true'
  )
}

/**
 * The audience mapper the base template's gremion-ui client carries (docker/keycloak/realm-export.base.json). The kernel API accepts a
 * Bearer token only when its audience is gremion-kernel-api; the roster writes of the app (user management) call it with the signed-in
 * person's access token. A realm made before the mapper existed never got it from the template; reconcile reports and repairs it.
 */
const KERNEL_AUDIENCE_MAPPER_REP = {
  name: 'audience-gremion-kernel-api',
  protocol: 'openid-connect',
  protocolMapper: 'oidc-audience-mapper',
  consentRequired: false,
  config: {
    'included.custom.audience': 'gremion-kernel-api',
    'id.token.claim': 'false',
    'access.token.claim': 'true',
    'introspection.token.claim': 'true',
  },
}

/** Is this mapper the kernel audience one, in the form the Bearer path needs (the audience reaches the access token)? */
function isKernelAudienceMapper(m: MapperRep): boolean {
  return (
    m.protocolMapper === 'oidc-audience-mapper' &&
    m.config?.['included.custom.audience'] === 'gremion-kernel-api' &&
    m.config?.['access.token.claim'] === 'true'
  )
}

/** The mapper reconcile adds when a Bearer client has no sub: the one the base template's gremion-ui carries. */
const SUB_MAPPER_REP = {
  name: 'sub',
  protocol: 'openid-connect',
  protocolMapper: 'oidc-usermodel-property-mapper',
  consentRequired: false,
  config: {
    'userinfo.token.claim': 'false',
    'user.attribute': 'id',
    'id.token.claim': 'false',
    'access.token.claim': 'true',
    'claim.name': 'sub',
    'jsonType.label': 'String',
  },
}

/**
 * #48: the provisioner SA got 403 on a realm. It holds only master `create-realm`,
 * and Keycloak gives it admin on the realms it CREATED; a realm created before the
 * SA existed, or by another admin, refuses it every Admin API call. The
 * message names the missing grant and the one command that makes it.
 */
export class RealmNotAdoptedError extends Error {
  constructor(
    readonly realm: string,
    readonly denied: string,
    cause?: unknown,
  ) {
    super(
      `realm "${realm}" was most likely not created by the provisioner service account, which holds only master create-realm (Keycloak gives it admin on the realms it created): ${denied}. ` +
        `Missing grant: the realm-creator roles of master client "${masterAdminClientId(realm)}" (${REALM_CREATOR_ROLES.join(', ')}). ` +
        `Grant them once with the Keycloak admin credential: tenant-create bootstrap-provisioner --adopt-realm ${realm} (KEYCLOAK_ADMIN and KEYCLOAK_ADMIN_PASSWORD set; docs/ops/runbook/upgrade.md), then rerun reconcile. ` +
        `If --adopt-realm reports nothing to grant, the 403 has another cause (the original error is above).`,
      { cause },
    )
    this.name = 'RealmNotAdoptedError'
  }
}

/** The transport reconcile runs on: a 403 becomes RealmNotAdoptedError, everything else passes as it was. */
function adoptionGuard(transport: KcTransport, realm: string): KcTransport {
  return async (method, path, body) => {
    try {
      return await transport(method, path, body)
    } catch (err) {
      if (!(err instanceof RealmNotAdoptedError) && adminApiStatus(err) === 403) throw new RealmNotAdoptedError(realm, `403 on ${method} ${path} (${err instanceof Error ? err.message : String(err)})`, err)
      throw err
    }
  }
}

export async function reconcileRealm(rawTransport: KcTransport, opts: ReconcileOptions): Promise<ReconcileReport> {
  const { realm, tenantHost, apexDomain, base, verifyOnly } = opts
  const transport = adoptionGuard(rawTransport, realm)
  // (FIX3-B) Encode the realm name as a single path segment via the SHARED
  // realmSeg helper (same encoding KcProvisionApi applies) — defence-in-depth so
  // these GET/PUT paths can never break out of their segment even though the CLI
  // already validateSlug's the realm.
  const get = <T>(path: string): Promise<T> =>
    transport('GET', `/admin/realms/${realmSeg(realm)}${path}`) as Promise<T>

  const checks: NamedCheck[] = []
  const pass = (name: ReconcileCheckName) => checks.push({ name, ok: true, detail: '' })
  const fail = (name: ReconcileCheckName, detail: string) => checks.push({ name, ok: false, detail })

  // ── realm rep: ssl / browserFlow / otpPolicy / acr.loa.map ──────────────────
  const realmRep = await get<RealmRep>('')
  if (realmRep.sslRequired === 'all') {
    pass('ssl-required')
  } else {
    fail('ssl-required', `sslRequired is "${realmRep.sslRequired}" (expected "all" — #139/G-080)`)
  }
  if (realmRep.browserFlow === 'browser-stepup') {
    pass('browser-flow')
  } else {
    fail('browser-flow', `browserFlow is "${realmRep.browserFlow}" (expected "browser-stepup")`)
  }
  const otpOk =
    realmRep.otpPolicyType === 'totp' &&
    realmRep.otpPolicyAlgorithm === 'HmacSHA1' &&
    realmRep.otpPolicyDigits === 6 &&
    realmRep.otpPolicyPeriod === 30
  if (otpOk) {
    pass('otp-policy')
  } else {
    fail(
      'otp-policy',
      `otpPolicy drifted (type=${realmRep.otpPolicyType} alg=${realmRep.otpPolicyAlgorithm} digits=${realmRep.otpPolicyDigits} period=${realmRep.otpPolicyPeriod}; expected totp/HmacSHA1/6/30)`,
    )
  }
  if (realmRep.attributes?.['acr.loa.map'] === ACR_LOA_MAP) {
    pass('acr-loa-map')
  } else {
    fail('acr-loa-map', `acr.loa.map is ${JSON.stringify(realmRep.attributes?.['acr.loa.map'])} (expected ${ACR_LOA_MAP})`)
  }

  // ── step-up flow existence + subflows ───────────────────────────────────────
  const flows = (await get<FlowRep[]>('/authentication/flows')) ?? []
  const stepupExists = flows.some((f) => f.alias === 'browser-stepup')
  // The two LoA subflow execution lists double as the subflow-existence probe + the
  // source for the Condition-LoA config check below.
  const e1 = stepupExists ? (await get<ExecRep[]>('/authentication/flows/stepup-1fa/executions')) ?? [] : []
  const e2 = stepupExists ? (await get<ExecRep[]>('/authentication/flows/stepup-2fa/executions')) ?? [] : []
  const sub1Ok = e1.some((e) => e.providerId === 'auth-username-password-form')
  const sub2Ok = e2.some((e) => e.providerId === 'auth-otp-form')
  if (stepupExists && sub1Ok && sub2Ok) {
    pass('stepup-flow')
  } else {
    fail(
      'stepup-flow',
      !stepupExists
        ? 'browser-stepup flow is absent'
        : `stepup subflows incomplete (1fa-password=${sub1Ok}, 2fa-otp=${sub2Ok})`,
    )
  }

  // ── Condition-LoA configs (loa1 / 36000, loa2 / 300) ────────────────────────
  async function loaConfig(execs: ExecRep[]): Promise<ConfigRep | undefined> {
    const cond = execs.find((e) => e.providerId === 'conditional-level-of-authentication')
    if (!cond?.authenticationConfig) return undefined
    return get<ConfigRep>(`/authentication/config/${cond.authenticationConfig}`)
  }
  if (!stepupExists) {
    fail('stepup-loa-config', 'browser-stepup flow absent — LoA configs cannot be verified')
  } else {
    const cfg1 = await loaConfig(e1)
    const cfg2 = await loaConfig(e2)
    const c1Ok = cfg1?.config?.['loa-condition-level'] === '1' && cfg1?.config?.['loa-max-age'] === '36000'
    const c2Ok = cfg2?.config?.['loa-condition-level'] === '2' && cfg2?.config?.['loa-max-age'] === '300'
    if (c1Ok && c2Ok) {
      pass('stepup-loa-config')
    } else {
      fail(
        'stepup-loa-config',
        `Condition-LoA configs drifted (loa1: ${JSON.stringify(cfg1?.config)}; loa2: ${JSON.stringify(cfg2?.config)}; expected level1/36000 + level2/300)`,
      )
    }
  }

  // ── sweep 2 #3: a user without OTP must not enroll one inside the step-up ─────
  if (!stepupExists) {
    fail('stepup-2fa-otp-gate', 'browser-stepup flow absent — the second-factor gate cannot be verified')
  } else {
    const problem = stepup2faGateProblem(e2)
    if (problem === null) pass('stepup-2fa-otp-gate')
    else fail('stepup-2fa-otp-gate', `${problem} (security sweep 2: a stolen session could enroll its own authenticator and pass the fresh-2FA gate)`)
  }

  // ── sweep 2 #6: password policy ───────────────────
  if (realmRep.passwordPolicy === REALM_PASSWORD_POLICY) pass('password-policy')
  else fail('password-policy', `passwordPolicy is ${JSON.stringify(realmRep.passwordPolicy)} (expected ${JSON.stringify(REALM_PASSWORD_POLICY)})`)
  // The du e-mail theme: only a NEW realm gets it from the template; without it the realm sends the stock
  // formal mails while every page speaks du.
  if (realmRep.emailTheme === TENANT_EMAIL_THEME) pass('email-theme')
  else fail('email-theme', `emailTheme is ${JSON.stringify(realmRep.emailTheme)} (expected ${JSON.stringify(TENANT_EMAIL_THEME)}: without it the realm sends the stock formal e-mails)`)
  // Refresh-token rotation (revokeRefreshToken / refreshTokenMaxReuse) is
  // deliberately NOT checked or set: gremion-ui refreshes concurrently (several
  // locals.auth() consumers per request, parallel tabs), so rotation with no
  // reuse logs users out. It needs a single-flight refresh first (wiki page Sign-in-and-rights <https://github.com/Hello-N00del/gremion/wiki/Sign-in-and-rights>).

  // ── gremion-ui client: existence, mappers, exact URIs, fullScopeAllowed ────────
  const clients = (await get<ClientRep[]>('/clients?clientId=gremion-ui')) ?? []
  const ui = clients[0]
  if (!ui?.id) {
    fail('gremion-ui-client', 'the gremion-ui client is absent from the realm')
    // Dependent checks cannot be evaluated without the client — record them failed
    // (a missing client is itself a contract violation; verify exits 1).
    fail('gremion-ui-acr-mapper', 'gremion-ui client absent — acr mapper cannot be verified')
    fail('gremion-ui-sub-mapper', 'gremion-ui client absent — sub mapper cannot be verified')
    fail('gremion-ui-auth-time-mapper', 'gremion-ui client absent — auth_time mapper cannot be verified')
    fail('gremion-ui-kernel-audience-mapper', 'gremion-ui client absent — the kernel audience mapper cannot be verified')
    fail('gremion-ui-redirect-uris', 'gremion-ui client absent — redirect URIs cannot be verified')
    fail('gremion-ui-web-origins', 'gremion-ui client absent — web-origins cannot be verified')
    fail('gremion-ui-pkce', 'gremion-ui client absent — PKCE cannot be verified')
    fail('full-scope-allowed', 'gremion-ui client absent — fullScopeAllowed cannot be verified')
    fail('vorstand-role', 'gremion-ui client absent — the vorstand scope mapping cannot be verified')
  } else {
    pass('gremion-ui-client')
    const mappers = (await get<MapperRep[]>(`/clients/${ui.id}/protocol-mappers/models`)) ?? []
    if (mappers.some((m) => m.protocolMapper === 'oidc-acr-mapper')) {
      pass('gremion-ui-acr-mapper')
    } else {
      fail('gremion-ui-acr-mapper', 'gremion-ui has no oidc-acr-mapper (#164 acr claim)')
    }
    if (
      mappers.some(
        (m) => m.protocolMapper === 'oidc-usermodel-property-mapper' && m.config?.['claim.name'] === 'sub',
      )
    ) {
      pass('gremion-ui-sub-mapper')
    } else {
      fail('gremion-ui-sub-mapper', 'gremion-ui has no uid sub-mapper (oidc-usermodel-property-mapper -> sub)')
    }
    if (mappers.some(isAuthTimeMapper)) {
      pass('gremion-ui-auth-time-mapper')
    } else {
      fail('gremion-ui-auth-time-mapper', 'gremion-ui has no auth_time mapper (oidc-usersessionmodel-note-mapper AUTH_TIME -> auth_time in the access token): a privileged grant cannot pass its fresh step-up (TASK-081)')
    }

    if (mappers.some(isKernelAudienceMapper)) {
      pass('gremion-ui-kernel-audience-mapper')
    } else {
      fail('gremion-ui-kernel-audience-mapper', 'gremion-ui has no audience mapper for gremion-kernel-api (oidc-audience-mapper, access token): the kernel API refuses the roster writes of the app')
    }

    const expected = expectedUiUris(base, apexDomain, tenantHost)
    if (arraysEqualAsSet(ui.redirectUris, expected.redirectUris)) {
      pass('gremion-ui-redirect-uris')
    } else {
      fail(
        'gremion-ui-redirect-uris',
        `redirect URIs not the exact per-tenant set (#240). got=${JSON.stringify(ui.redirectUris)} expected=${JSON.stringify(expected.redirectUris)}`,
      )
    }
    if (arraysEqualAsSet(ui.webOrigins, expected.webOrigins)) {
      pass('gremion-ui-web-origins')
    } else {
      fail(
        'gremion-ui-web-origins',
        `web-origins not the exact per-tenant set (#240). got=${JSON.stringify(ui.webOrigins)} expected=${JSON.stringify(expected.webOrigins)}`,
      )
    }
    if (ui.attributes?.['pkce.code.challenge.method'] === 'S256') {
      pass('gremion-ui-pkce')
    } else {
      fail(
        'gremion-ui-pkce',
        `pkce.code.challenge.method is ${JSON.stringify(ui.attributes?.['pkce.code.challenge.method'])} (expected "S256": an intercepted authorization code must be useless without the verifier)`,
      )
    }
    // #254 — fullScopeAllowed:false alone is NOT enough: WITHOUT explicit realm-role
    // scope-mappings the gremion-ui client silently emits NO realm_access.roles, which
    // is the exact #254 silent role-filtering break. So the check ALSO asserts the
    // expected base gremion-ui realm-role scopeMappings are present on the live client
    // (module roles are additive + config-dependent, so the base set is the floor).
    if (ui.fullScopeAllowed !== false) {
      fail('full-scope-allowed', `fullScopeAllowed is ${ui.fullScopeAllowed} (expected false — #254)`)
    } else {
      const expectedRoles = expectedUiScopeRoles(base)
      const mapped = (await get<Array<{ name?: string }>>(`/clients/${ui.id}/scope-mappings/realm`)) ?? []
      const mappedNames = new Set(mapped.map((r) => r.name).filter((n): n is string => typeof n === 'string'))
      const missing = expectedRoles.filter((r) => !mappedNames.has(r))
      if (missing.length === 0) {
        pass('full-scope-allowed')
      } else {
        fail(
          'full-scope-allowed',
          `fullScopeAllowed is false but the expected gremion-ui realm-role scopeMappings are missing (#254 silent role-filtering break): missing=[${missing.join(', ')}] got=[${[...mappedNames].join(', ')}]`,
        )
      }
    }
  }

  // ── Karenz phase 1: the standard `vorstand` realm role ────────────────────────
  // Two halves: the role exists in the realm, and it sits in the gremion-ui client's realm-role scope
  // mappings (fullScopeAllowed is false, so a role absent from the mappings never reaches a token). Realms
  // created before the role was added to the template have neither. Reported per half in `detail`, repaired
  // by apply. A 404 on the role GET is "absent", never an error.
  let vorstandRole: RoleRep | undefined
  let vorstandMapped = false
  if (ui?.id) {
    try {
      vorstandRole = (await get<RoleRep | undefined>(`/roles/${encodeURIComponent(VORSTAND_ROLE)}`)) ?? undefined
    } catch (err) {
      if (adminApiStatus(err) !== 404) throw err
    }
    const mappedRoles = (await get<RoleRep[]>(`/clients/${ui.id}/scope-mappings/realm`)) ?? []
    vorstandMapped = mappedRoles.some((r) => r.name === VORSTAND_ROLE)
    const problems: string[] = []
    if (!vorstandRole?.name) problems.push(`the realm role "${VORSTAND_ROLE}" is absent`)
    if (!vorstandMapped) problems.push(`the gremion-ui client scope mappings do not list "${VORSTAND_ROLE}" (fullScopeAllowed is false: the role would never reach a token)`)
    if (problems.length === 0) pass('vorstand-role')
    else fail('vorstand-role', problems.join('; '))
  }

  // ── TASK-033-a: every Bearer client issues `sub` ──────────────────────────────
  // A token without `sub` has no session (sessionUserFromPayload), so a client whose access token lacks
  // it locks its own users out. Read, per Bearer client, the client's own mappers and the mappers of its
  // default client scopes (Keycloak 25+ issues `sub` through the built-in `basic` scope; a realm built
  // from our template has no such scope). A client absent from the realm issues no tokens.
  const subMissing: Array<{ clientId: string; id: string }> = []
  for (const clientId of BEARER_CLIENT_IDS) {
    const c = ((await get<ClientRep[]>(`/clients?clientId=${encodeURIComponent(clientId)}`)) ?? [])[0]
    if (!c?.id) continue
    let issues = ((await get<MapperRep[]>(`/clients/${c.id}/protocol-mappers/models`)) ?? []).some(isAccessTokenSubMapper)
    if (!issues) {
      for (const scope of (await get<ScopeRep[]>(`/clients/${c.id}/default-client-scopes`)) ?? []) {
        if (!scope.id) continue
        const mappers = (await get<MapperRep[]>(`/client-scopes/${scope.id}/protocol-mappers/models`)) ?? []
        if (mappers.some(isAccessTokenSubMapper)) {
          issues = true
          break
        }
      }
    }
    if (!issues) subMissing.push({ clientId, id: c.id })
  }
  if (subMissing.length === 0) pass('bearer-clients-sub')
  else {
    fail(
      'bearer-clients-sub',
      `no sub in the access token of client(s) ${subMissing.map((m) => m.clientId).join(', ')}: neither a sub mapper on the client nor a default client scope (basic) carrying one -- tokens without sub have no session (TRD-147)`,
    )
  }

  // ── #239 / TASK-043 Q10: no FIXTURE user ─────────────────────────────────────
  // NARROWED, not dropped: a provisioned realm now holds its real first
  // administrators (PRD-IDN-005), so "any non-service-account user" is no
  // longer a defect. What stays a defect is a fixture imported into a live
  // realm: a user whose id is a seed subject of the kernel chain's *_seed.sql
  // files, or whose username is a template fixture username. This is the only
  // detector of fixtures imported later; "maps to a person" arrives with TASK-080.
  const users = (await get<UserRep[]>('/users?max=2000')) ?? []
  const offenders = users.filter(
    (u) =>
      typeof u.serviceAccountClientId !== 'string' &&
      !(typeof u.username === 'string' && u.username.startsWith('service-account-')) &&
      ((typeof u.id === 'string' && opts.fixtures.ids.has(u.id.toLowerCase())) ||
        (typeof u.username === 'string' && opts.fixtures.usernames.has(u.username.toLowerCase()))),
  )
  if (offenders.length === 0) {
    pass('no-fixture-users')
  } else {
    fail(
      'no-fixture-users',
      `fixture user(s) present (#239, a seed-subject id or a template fixture username): ${offenders.map((u) => u.username ?? '<no username>').join(', ')}`,
    )
  }

  // ── TASK-043 R-E5b: the realm's OWN sender ─────────────────────────────────
  const smtp = smtpServerProblems(realmRep.smtpServer, opts.sender)
  if (smtp.length === 0) pass('smtp-server')
  else {
    const repair =
      opts.sender.mode === 'relay'
        ? `gremion-mail realm-smtp --realm ${realm} --tenant ${realm.replace(/-/g, '_')}`
        : `gremion-vendor-mail realm-smtp --realm ${realm} --tenant ${opts.sender.token} --rotate`
    fail('smtp-server', `${smtp.join('; ')} (repair: host -- ${repair})`)
  }

  // ── TASK-043 r4: the realm's frontendUrl is the customer's own host ─────────
  // Keycloak has no --hostname: without it every link Keycloak mails is built
  // from the address the admin call used (the internal https://keycloak:8443).
  const wantFrontend = frontendUrlFor(tenantHost, realm)
  if (realmRep.attributes?.frontendUrl === wantFrontend) pass('frontend-url')
  else fail('frontend-url', `attributes.frontendUrl is ${JSON.stringify(realmRep.attributes?.frontendUrl)} (expected ${wantFrontend}: mailed links would name another address)`)

  // ── the verified e-mail change (Settings > Profil) ────────────────────────────
  // The required action ships registered but DISABLED. Keycloak 26.6.1 UpdateEmail changes the address AT ONCE
  // unless the realm verifies e-mail or the action's own config verifyEmail is "true"; the config is used (a
  // realm-wide verifyEmail would route every user with an unverified address through VERIFY_EMAIL at login).
  const updateEmailPath = `/authentication/required-actions/${encodeURIComponent(UPDATE_EMAIL_ACTION)}`
  let updateEmail: { enabled?: boolean } | undefined
  try {
    updateEmail = (await get<{ enabled?: boolean } | undefined>(updateEmailPath)) ?? undefined
  } catch (err) {
    if (adminApiStatus(err) !== 404) throw err
  }
  if (!updateEmail) {
    const absent = `the required action ${UPDATE_EMAIL_ACTION} is not registered in this realm (apply cannot register it; Settings > Profil hides the e-mail change)`
    fail('update-email-action', absent)
    fail('update-email-verification', absent)
  } else {
    if (updateEmail.enabled === true) pass('update-email-action')
    else fail('update-email-action', `the required action ${UPDATE_EMAIL_ACTION} is disabled (Keycloak's default; Settings > Profil hides the e-mail change)`)
    let stored: Record<string, string> = {}
    try {
      stored = (await get<{ config?: Record<string, string> } | undefined>(`${updateEmailPath}/config`))?.config ?? {}
    } catch (err) {
      if (adminApiStatus(err) !== 404) throw err // 404 = no config stored yet
    }
    const unmet = Object.entries(UPDATE_EMAIL_ACTION_CONFIG).filter(([k, v]) => stored[k] !== v)
    if (unmet.length === 0) pass('update-email-verification')
    else fail('update-email-verification', `the ${UPDATE_EMAIL_ACTION} config lacks ${unmet.map(([k, v]) => `${k}=${v}`).join(', ')} (a new e-mail address would apply without being verified)`)
  }

  // ── the built-in account console is off ───────────────────────────────────────
  const accountConsole = ((await get<ClientRep[] | undefined>(`/clients?clientId=${encodeURIComponent(ACCOUNT_CONSOLE_CLIENT_ID)}`)) ?? [])[0]
  if (!accountConsole?.id || accountConsole.enabled === false) pass('account-console-disabled')
  else fail('account-console-disabled', `the ${ACCOUNT_CONSOLE_CLIENT_ID} client is enabled, but a customer realm gives it no client scopes, so its page is broken (the app edits the profile itself)`)

  // ── (A) gremion-admin SA realm-management roles ───────────────────────────────
  // KC 26's import does NOT carry service-account role mappings reliably, so a
  // provisioned realm's gremion-admin SA can do client_credentials but every Admin
  // REST op 403s (governance sync, newsletter group resolution, #164 step-up
  // freshness). The provisioner grants GREMION_ADMIN_SA_REALM_ROLES post-create;
  // this check asserts they are STILL present (read via the Admin-API reader) and
  // apply re-runs the idempotent grant when they have drifted away.
  const saRoles = await new KcProvisionApi(transport).getServiceAccountRealmRoleNames(realm, ADMIN_CLIENT_ID)
  const saRoleSet = new Set(saRoles)
  const missingSaRoles = GREMION_ADMIN_SA_REALM_ROLES.filter((r) => !saRoleSet.has(r))
  if (missingSaRoles.length === 0) {
    pass('gremion-admin-sa-roles')
  } else {
    fail(
      'gremion-admin-sa-roles',
      `the ${ADMIN_CLIENT_ID} service account is missing realm-management role(s) (A — KC 26 import drops SA mappings -> every Admin REST op 403s): missing=[${missingSaRoles.join(', ')}] got=[${saRoles.join(', ')}]`,
    )
  }

  // ── verdict ─────────────────────────────────────────────────────────────────
  const ok = checks.every((c) => c.ok)
  const applied: ReconcileCheckName[] = []
  const repairHost = checks.filter((c) => !c.ok && HOST_REPAIRED_CHECKS.includes(c.name)).map((c) => c.name)

  if (verifyOnly || ok) {
    return { realm, ok, checks, applied, repairHost }
  }

  // ── APPLY: replay ONLY the failed, mechanically-repairable checks (§4-2). ────
  const failedNames = new Set(checks.filter((c) => !c.ok).map((c) => c.name))

  // The §4-2 step-up sequence (flow-exists guard, ORDER: flow before browserFlow
  // PUT, idempotent acr-mapper) repairs the whole step-up/realm-config family in
  // one call — run it once if ANY of those checks failed.
  const stepupFailed = STEPUP_REPAIRABLE.filter((n) => failedNames.has(n))
  if (stepupFailed.length > 0) {
    await new KcProvisionApi(transport).configureStepupFlow(realm)
    applied.push(...stepupFailed)
  }

  // sslRequired is repaired by a localized partial realm PUT that MERGES the
  // existing attributes (a full round-tripped realm rep 500s on KC 26).
  // The frontendUrl rides on the same partial PUT (one realm write).
  if (failedNames.has('ssl-required') || failedNames.has('frontend-url')) {
    const fresh = await get<RealmRep>('')
    // (FIX3-B) encode the realm path segment via the shared helper (matches get()).
    await transport('PUT', `/admin/realms/${realmSeg(realm)}`, {
      realm,
      sslRequired: 'all',
      attributes: { ...fresh.attributes, 'acr.loa.map': ACR_LOA_MAP, frontendUrl: frontendUrlFor(tenantHost, realm) },
    })
    if (failedNames.has('ssl-required')) applied.push('ssl-required')
    if (failedNames.has('frontend-url')) applied.push('frontend-url')
  }

  // Security sweep 2 #6: the password policy is one partial realm PUT (only this
  // field; a full round-tripped rep 500s on KC 26).
  if (failedNames.has('password-policy')) {
    await transport('PUT', `/admin/realms/${realmSeg(realm)}`, {
      realm,
      passwordPolicy: REALM_PASSWORD_POLICY,
    })
    applied.push('password-policy')
  }

  // The du e-mail theme: one partial realm PUT with exactly this field (the realm's other fields and attributes
  // are never sent), logged as one line naming the realm. A realm that already has the theme never gets here.
  if (failedNames.has('email-theme')) {
    await transport('PUT', `/admin/realms/${realmSeg(realm)}`, {
      realm,
      emailTheme: TENANT_EMAIL_THEME,
    })
    applied.push('email-theme')
    opts.log?.(`reconcile: realm "${realm}" emailTheme set to "${TENANT_EMAIL_THEME}"`)
  }

  // The verified e-mail change: ONE call, which writes the action's config BEFORE it enables the action, so the
  // action is never live without the verification it relies on. An action the realm does not register ('absent')
  // is not repairable here: it stays red in the re-verify below and is not recorded as applied.
  if (failedNames.has('update-email-action') || failedNames.has('update-email-verification')) {
    if ((await new KcProvisionApi(transport).ensureRequiredActionEnabled(realm, UPDATE_EMAIL_ACTION, UPDATE_EMAIL_ACTION_CONFIG)) !== 'absent') {
      for (const n of ['update-email-action', 'update-email-verification'] as const) if (failedNames.has(n)) applied.push(n)
    }
  }

  // The account console: a partial client PUT (enabled false); the `account` client is never touched.
  if (failedNames.has('account-console-disabled')) {
    await new KcProvisionApi(transport).ensureClientDisabled(realm, ACCOUNT_CONSOLE_CLIENT_ID)
    applied.push('account-console-disabled')
  }

  // Security sweep 2 #6: PKCE S256 on gremion-ui, a partial client PUT that merges
  // the live attributes (the post-logout URIs live there).
  if (failedNames.has('gremion-ui-pkce') && ui?.id) {
    await transport('PUT', `/admin/realms/${realmSeg(realm)}/clients/${ui.id}`, {
      id: ui.id,
      clientId: 'gremion-ui',
      attributes: { ...ui.attributes, 'pkce.code.challenge.method': 'S256' },
    })
    applied.push('gremion-ui-pkce')
  }

  // (A) The gremion-admin SA realm-management grant is mechanically repairable: the
  // ported assign_realm_admin_to_sa is idempotent (KC no-ops duplicate mappings),
  // so apply simply re-runs it when the role mapping has drifted away.
  if (failedNames.has('gremion-admin-sa-roles')) {
    await new KcProvisionApi(transport).assignServiceAccountRealmRoles(
      realm,
      ADMIN_CLIENT_ID,
      GREMION_ADMIN_SA_REALM_ROLES,
    )
    applied.push('gremion-admin-sa-roles')
  }

  // TASK-081: the auth_time mapper on gremion-ui. A drifted mapper of that name is updated in place (a second POST would
  // 409 on the name); a missing one is added. The post-apply re-verify below reads the result.
  if (failedNames.has('gremion-ui-auth-time-mapper') && ui?.id) {
    const live = (await get<MapperRep[]>(`/clients/${ui.id}/protocol-mappers/models`)) ?? []
    const existing = live.find((m) => m.name === 'auth_time' && m.id)
    const path = `/admin/realms/${realmSeg(realm)}/clients/${ui.id}/protocol-mappers/models`
    if (existing?.id) await transport('PUT', `${path}/${existing.id}`, { ...AUTH_TIME_MAPPER_REP, id: existing.id })
    else await transport('POST', path, AUTH_TIME_MAPPER_REP)
    applied.push('gremion-ui-auth-time-mapper')
  }

  // The kernel audience mapper on gremion-ui: a drifted mapper of that name is updated in place (a second POST would 409 on the name),
  // a missing one is added. The post-apply re-verify below reads the result.
  if (failedNames.has('gremion-ui-kernel-audience-mapper') && ui?.id) {
    const live = (await get<MapperRep[]>(`/clients/${ui.id}/protocol-mappers/models`)) ?? []
    const existing = live.find((m) => m.name === KERNEL_AUDIENCE_MAPPER_REP.name && m.id)
    const path = `/admin/realms/${realmSeg(realm)}/clients/${ui.id}/protocol-mappers/models`
    if (existing?.id) await transport('PUT', `${path}/${existing.id}`, { ...KERNEL_AUDIENCE_MAPPER_REP, id: existing.id })
    else await transport('POST', path, KERNEL_AUDIENCE_MAPPER_REP)
    applied.push('gremion-ui-kernel-audience-mapper')
  }

  // Karenz phase 1: create the `vorstand` realm role when it is absent (a 409 means another writer won the race
  // and is fine; any other error propagates so a half repair is never reported as applied), then add it to the
  // gremion-ui realm-role scope mappings when it is not there. Both steps are idempotent. The post-apply
  // re-verify below reads the result.
  if (failedNames.has('vorstand-role') && ui?.id) {
    if (!vorstandRole?.name) {
      try {
        await transport('POST', `/admin/realms/${realmSeg(realm)}/roles`, { name: VORSTAND_ROLE, description: VORSTAND_ROLE_DESCRIPTION })
      } catch (err) {
        if (adminApiStatus(err) !== 409) throw err
      }
    }
    if (!vorstandMapped) {
      const role = vorstandRole?.id ? vorstandRole : await get<RoleRep | undefined>(`/roles/${encodeURIComponent(VORSTAND_ROLE)}`)
      if (!role?.id) throw new Error(`reconcile: the realm role "${VORSTAND_ROLE}" cannot be read back after create in realm "${realm}"`)
      await transport('POST', `/admin/realms/${realmSeg(realm)}/clients/${ui.id}/scope-mappings/realm`, [role])
    }
    applied.push('vorstand-role')
  }

  // TASK-033-a: a Bearer client without `sub` gets it. The realm's own `basic` scope when it has one (Keycloak
  // 25+ native), else the same sub mapper the base template puts on gremion-ui. The post-apply re-verify below
  // reads the result; nothing here is assumed.
  if (failedNames.has('bearer-clients-sub') && subMissing.length > 0) {
    const scopes = (await get<ScopeRep[]>('/client-scopes')) ?? []
    const basic = scopes.find((sc) => sc.name === 'basic' && sc.id)
    for (const m of subMissing) {
      if (basic?.id) {
        await transport('PUT', `/admin/realms/${realmSeg(realm)}/clients/${m.id}/default-client-scopes/${basic.id}`)
      } else {
        await transport('POST', `/admin/realms/${realmSeg(realm)}/clients/${m.id}/protocol-mappers/models`, SUB_MAPPER_REP)
      }
    }
    applied.push('bearer-clients-sub')
  }

  // The remaining failures (exact URIs / fixture users / fullScopeAllowed / the
  // gremion-ui sub-mapper) are NOT mechanically repaired by the §4-2 sequence — they stay
  // reported so the operator re-imports/re-stamps the realm. Re-verify so the
  // report reflects post-apply state.
  const after = await reconcileRealm(transport, { ...opts, verifyOnly: true })
  return { realm, ok: after.ok, checks: after.checks, applied, repairHost: after.repairHost }
}

// ── TASK-033-a: the kernel audit record is append-only ─────────────────────────
/**
 * The customer's kernel database, as reconcile sees it for ONE tenant: `problems`
 * reads the effective privileges (tenant-store kernelAuditAppendOnlyProblems),
 * `repair` re-asserts them (ensureKernelAuditAppendOnly). The verb supplies the
 * live pair; this module stays pure over it.
 */
export interface KernelAuditPort {
  problems(): Promise<string[]>
  repair(): Promise<void>
}

/**
 * Appends the `audit-append-only` check to a realm report. The kernel's audit_log is a
 * governance record (RC-GOV-CHAIN): the app and owner roles must hold no DELETE, UPDATE or
 * TRUNCATE on it. Verify only reads; apply repairs once and READS AGAIN (the post-condition is
 * observed, not assumed). A port that throws fails the check with the reason. The check can turn
 * a green report red, never a red one green.
 */
export async function withKernelAuditCheck(report: ReconcileReport, port: KernelAuditPort | null, verifyOnly: boolean): Promise<ReconcileReport> {
  if (port === null) return report
  const name: KernelDbCheckName = 'audit-append-only'
  let problems: string[]
  let repaired = false
  try {
    problems = await port.problems()
    if (problems.length > 0 && !verifyOnly) {
      await port.repair()
      repaired = true
      problems = await port.problems()
    }
  } catch (err) {
    problems = [`cannot read or repair the kernel database privileges: ${err instanceof Error ? err.message : String(err)}`]
  }
  const check = { name, ok: problems.length === 0, detail: problems.join('; ') }
  return {
    ...report,
    ok: report.ok && check.ok,
    checks: [...report.checks, check],
    applied: repaired && check.ok ? [...report.applied, name] : report.applied,
  }
}
