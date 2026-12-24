// packages/provisioning/src/ports.ts — one port per resource the customer
// lifecycle touches. The package holds no adapter for Keycloak, the control
// registry or the kernel data plane: gremion-ui's provisioner/** implements
// those (it owns $lib); this package holds the ORDER and the post-conditions.
//
// Rule for every port: a read never mutates, and a mutating call is made only
// when the read says it is needed -- so a rerun over a completed customer makes
// zero mutating calls (TDD 16, the recording adapters in the unit suite).
import type { LedgerPort } from './ledger.ts'

/**
 * Who acts on a module: the platform operator (panel, host break-glass) or a
 * person (a council admin's own request). The same two values the tenant-store
 * `Actor.kind` and the `*_by_kind` columns allow; default `operator` everywhere.
 */
export type ActorKind = 'operator' | 'person'

/** The customer as provisioning addresses it. */
export interface CustomerRef {
  /** control tenant.id = customer_id (Q1), a UUIDv7. */
  id: string
  slug: string
  /** slug with '-' -> '_' (the mail principal token). */
  token: string
  /** The Keycloak realm (= slug). */
  realm: string
  /** The primary host (tenant_domain, is_primary). */
  host: string
}

export type CustomerStatus = 'provisioning' | 'active' | 'suspended' | 'deleting' | 'deleted'

export interface ControlRow {
  id: string
  slug: string
  status: CustomerStatus
  realm: string
  /** The primary tenant_domain host, or null when none is bound. */
  host: string | null
}

/** The control registry (control DB: tenant, tenant_domain). */
export interface ControlPort {
  getBySlug(slug: string): Promise<ControlRow | null>
  /**
   * Inserts the `provisioning` row and binds the primary host through
   * TASK-042's addTenantDomain (reserved-host refusal, owner pre-read,
   * eviction, one transaction). Only called when getBySlug found nothing.
   */
  registerProvisioning(input: { slug: string; host: string; realm: string }): Promise<ControlRow>
  /**
   * Binds the primary host (and the tenant's resource rows) of a row that has
   * none: the repair of a registerProvisioning that died between the tenant
   * insert and addTenantDomain. Idempotent.
   */
  bindPrimaryHost(id: string, host: string): Promise<void>
  /** Guarded status transition (suspend: active -> suspended; resume: suspended -> active; create: provisioning -> active). */
  setStatus(id: string, status: 'active' | 'suspended'): Promise<void>
}

/** The tenant's config file (/data/<slug>/config.json), written before the kernel migration (Q21). */
export interface ConfigPort {
  /** Writes the operator's --config (materialized, brand identity complete) when absent or different; returns whether it wrote. */
  ensure(c: CustomerRef): Promise<boolean>
  /** Reads setup_complete. */
  setupComplete(c: CustomerRef): Promise<boolean>
  /** Sets setup_complete:true (phase B end). */
  markSetupComplete(c: CustomerRef): Promise<void>
}

export interface SmtpReadBack {
  host: string | null
  port: string | null
  user: string | null
  from: string | null
  starttls: string | null
}

export interface RealmPort {
  /** realm_created: the realm with service accounts only and NO sender (the host phase stamps it). */
  ensureRealm(c: CustomerRef): Promise<void>
  /** The non-secret smtpServer fields, for the host phase's post-condition. */
  readSmtp(realm: string): Promise<SmtpReadBack>
  /** first_accounts_created: the IT- and council-administrator, execute-actions mail each; adopts a 409 and sends nothing then. */
  ensureAdmins(c: CustomerRef, admins: readonly AdminSpec[]): Promise<{ created: string[]; invited: string[] }>
  isEnabled(realm: string): Promise<boolean>
  /** false: enabled:false, notBefore now, logout all sessions. true: enabled:true. */
  setEnabled(realm: string, enabled: boolean): Promise<void>
}

export interface AdminSpec {
  email: string
  /** The realm role: it-admin or council-admin. */
  role: 'it-admin' | 'council-admin'
}

export interface KernelPostCondition {
  /** The ledger's columns, in order (gremion-ui's shape is filename, applied_at). */
  ledgerColumns: string[]
  seedRows: string[]
  orgUnits: number
  committees: number
}

export interface KernelDbPort {
  /** ensureKernelDatabase (G1) + the tenant's db secret file; never migrates. */
  ensureDatabase(c: CustomerRef): Promise<void>
  /** gremion-ui's db.ts runMigrations() in runWithTenant(provisioning ctx), as the owner, seeds off. */
  migrate(c: CustomerRef): Promise<void>
  /** Read from the database itself, never from a return code. */
  postCondition(c: CustomerRef): Promise<KernelPostCondition>
}

/**
 * TASK-084-a: what the governance step reads back from the governance database
 * itself. `shipped`, `expected*` are what the adapter says the database should
 * hold; the step compares the two sides (never a runner's return value).
 */
export interface GovernancePostCondition {
  binding: { customerId: string; tenantToken: string; contextCode: string } | null
  ledger: { filename: string; sha256: string }[]
  shipped: { filename: string; sha256: string }[]
  unforcedRlsTables: string[]
  connectGrantees: string[]
  expectedConnectGrantees: string[]
  currentDatabase: string
  expectedDatabase: string
}

export interface GovernanceDbPort {
  /** ensureGovernanceDatabase + the customer's governance credential file; creates nothing twice. */
  ensureDatabase(c: CustomerRef): Promise<void>
  /** The governance chain, applied as the customer's owner role. */
  migrate(c: CustomerRef): Promise<void>
  /** The binding row (customer id, tenant token, context gov). */
  bind(c: CustomerRef): Promise<void>
  /** Read from the database itself, never from a return code. */
  postCondition(c: CustomerRef): Promise<GovernancePostCondition>
}

export interface DomainPort {
  /** The primary host is bound to this customer and resolves (checkTenantHostDns). */
  assertBound(c: CustomerRef): Promise<void>
}

export interface StoragePort {
  reservePrefix(c: CustomerRef): Promise<void>
}

export interface FirstBodyPort {
  /** The council org_units row and its Keycloak group (projection, Q8); adopts what exists. */
  ensure(c: CustomerRef): Promise<{ created: boolean }>
}

export interface BrokerPort {
  /** @gremion/nats-auth ensureTenantAccount (kernel always added). */
  ensure(c: CustomerRef, modules: readonly string[]): Promise<{ accountRef: string; reloaded: boolean; createdUsers: string[]; removedUsers: string[] }>
}

/** What ModulesPort.disable reports. */
export interface DisableModuleResult {
  noop: boolean
  /** false since the Karenz: nothing is dropped before day 30. */
  dropped: boolean
  /** true when the module database is kept alive but unreachable for the app role. */
  blocked: boolean
  /** The day the Karenz ends (the platform's final_at); null when no Karenz row exists for this call. */
  finalAt: Date | null
  database: string | null
  export: { path: string; sha256: string; bytes: number } | null
}

export interface ModulesPort {
  /** Catalogue ids (loadCatalogue). */
  catalogueIds(): readonly string[]
  /**
   * The ids among `ids` with NO plt.module_version row for their catalogue
   * version (what `init` left undecided, Q20): enableModule would refuse them
   * MODULE_VERSION_UNKNOWN, so create refuses them before any write.
   */
  unloaded(ids: readonly string[]): Promise<string[]>
  /** enableModule with the given gate; returns whether it was a no-op. */
  enable(c: CustomerRef, moduleId: string, gate: import('@gremion/tenant-store/lifecycle').EnableGate, operatorId: string, actorKind?: ActorKind): Promise<{ noop: boolean; database: string | null }>
  /**
   * disableModule (TRD-424, module Karenz 2026-10-30): the level-1 switch off, the module database
   * exported and verified, then BLOCKED (kept alive, unreachable for the app role) until the 30-day
   * Karenz ends; `dropped` is false. `finalAt` is the day the Karenz ends (null when no clock was
   * opened: a repeat on a module that was never on). A repeat on a disabled module is a no-op.
   */
  disable(c: CustomerRef, moduleId: string, operatorId: string, actorKind?: ActorKind): Promise<DisableModuleResult>
  /**
   * Day 30 of every Karenz row that is due (finalizeDueKarenz): the platform side, idempotent. With
   * `finalDeletion` false it is a dry run that only records the mode and counts what is due.
   * Optional: only the real adapter has it (the fakes of the create/enable suites do not).
   */
  finalizeDue?(opts: { finalDeletion: boolean; deadlineMs: number }): Promise<import('@gremion/tenant-store/lifecycle').FinalizeResult>
  /** Module keys with an `enabled` plt.module_enablement row for the customer. */
  enabled(c: CustomerRef): Promise<string[]>
  /**
   * The compose service of the module's own database server, read from the catalogue's declaration
   * (`runtime.database.postgresService`), or null when the module declares no database. The one switch
   * for every step that only exists for a module with a database of its own. Optional: a fake that has
   * no such module leaves it out, which reads as "declares none".
   */
  databaseService?(moduleId: string): string | null
  /**
   * Throws (a ProvisioningError PRECONDITION) unless that server answers a bounded `SELECT 1` as its
   * admin. The create flow asks it BEFORE anything is written, so a create that cannot finish is refused
   * instead of started. Optional like `databaseService`; the create flow refuses (fails closed) when a
   * module declares a database and this is missing.
   */
  assertServerAnswers?(service: string): Promise<void>
}

/**
 * Where a customer's board lives, written by the create flow once the board's own database exists
 * (BoardLocationPort is the only writer on that path; `board-move` and the lifecycle guard write it
 * elsewhere). One call, one customer, idempotent, and it never changes anything but an empty board.
 */
export interface BoardLocationPort {
  /**
   * Sets the location of the customer's board to `module`. `changed` is false when it already was.
   * Refuses (throws) when the kernel board tables hold rows, or a move is running: the move is the only
   * way to carry rows, and flagging `module` over them would hide them.
   */
  setModule(c: CustomerRef): Promise<{ changed: boolean }>
}

/**
 * What moving a customer's roster to the kernel model answered (user management). It is an operation of its own and never a ledger step of `create`:
 * the provisioner does not run the kernel-api chain, so while the model is absent from the customer's database (the usual case in a new customer's
 * phase B) the answer is `pending`, with the command to run once the chain has run. For a new customer the host runs the chain and this operation
 * right after phase B (infra/host/lib/customer-ops.sh). `pending`, `refused` and `failed` leave the customer in app mode, fully working, except
 * a `failed` with `onKernel`: a repeat on a customer that is on the kernel roster already.
 */
export type RosterAdoption =
  /** `projection`: a repeat of the verb on a customer that is there already projects the administrators again */
  | { status: 'already_kernel'; projection?: { projected: number; failed: number; totpRequired: number } }
  | { status: 'adopted'; runId: string; admins: Record<string, number>; projection: { projected: number; failed: number; totpRequired: number } | null }
  | { status: 'pending'; code: 'idt_missing' | 'catalogue_not_synced' | 'kinds_missing'; next: string }
  | { status: 'refused'; code: string; quarantined: number }
  | { status: 'failed'; code: string; onKernel?: true }

/**
 * What phase B reports in the same `roster` field when it did NOT ask for the move: the customer was already active when phase B began. Switching an
 * existing customer is a decision of its own (it runs the cutover for people who are already working in the system), so phase B never makes it; the
 * explicit `adopt-kernel-roster <slug>` verb does. Stable: the code and the command are the contract of the report. Nothing was called (no app-reader
 * grant, no Keycloak read, no write).
 */
export interface RosterNotAsked {
  status: 'not_asked'
  code: 'customer_active'
  next: string
}

export interface RosterPort {
  /** Idempotent. Never throws for a condition of the customer; an unexpected failure is `failed` with a token. */
  adoptKernelRoster(c: CustomerRef): Promise<RosterAdoption>
}

/** TASK-044 (lane note D2): one module's DPIA-applicability decision as a create or enable request carries it. */
export interface DpiaSpec {
  requiresDpia: import('@gremion/tenant-store/lifecycle').RequiresDpia
  /** 1-20 snake_case codes. */
  reasonCodes: readonly string[]
  /** The TOM-annex entry the written decision lives in; required for every value (brief Q3). */
  documentRef: string
}

/**
 * TASK-044: the level-1 enable gate and its records over gremion_platform
 * (lifecycle/enable-gate). Every refusal is an EnableRefused {code, reason}.
 */
export interface GatePort {
  /** The release tip the gate compares with (null: unset, every enable refuses NO_RELEASE_TIP). */
  readonly releaseTipSha: string | null
  /** The gate enableModule calls (createEnableGate). */
  enableGate: import('@gremion/tenant-store/lifecycle').EnableGate
  /** The customer-independent half, before any write: the tip and a current-tip pass per module. */
  assertIsolationProven(moduleKeys: readonly string[], customerId: string | null): Promise<void>
  /** A written DPIA decision is recorded for (customer, module). */
  hasDpiaDecision(customerId: string, moduleKey: string): Promise<boolean>
  /** Records the operator's dated decision; an identical latest one is reused. */
  recordDpia(customerId: string, moduleKey: string, decision: DpiaSpec, operatorId: string, actorKind?: ActorKind): Promise<{ dpiaDecisionId: string; created: boolean }>
  /** Enabled modules not proven on this release (Q8), for one customer or all. */
  unproven(customerId?: string): Promise<import('@gremion/tenant-store/lifecycle').UnprovenEnablement[]>
}

/**
 * PLAN-mail-transport M2: what the host's mail step stamped on a customer
 * realm, by deploy-time mail transport. Handed in by the host (`--sender-json`);
 * the container reads no mail.env. Absent = stalwart: the realm's own
 * kc-<token>@ principal. The relay carries NO password (the host holds it).
 */
export type MailStampExpectation =
  | { mode: 'stalwart' }
  | { mode: 'relay'; host: string; port: number; fromAddress: string; user: string }

export interface ProvisioningDeps {
  platformDomain: string
  /** True for a host that may never be a customer's: the platform's reserved names and the control panel's own host. Absent: not checked. */
  isReservedHost?: (host: string) => boolean
  /** The sender the host stamped (default stalwart). */
  mailSender?: MailStampExpectation
  ledger: LedgerPort
  control: ControlPort
  config: ConfigPort
  realm: RealmPort
  kernel: KernelDbPort
  governance: GovernanceDbPort
  domain: DomainPort
  storage: StoragePort
  firstBody: FirstBodyPort
  broker: BrokerPort
  modules: ModulesPort
  gate: GatePort
  /** The board's location flag in the customer's kernel database (create path only). Required when the catalogue's board entry declares a database. */
  boardLocation?: BoardLocationPort
  /** The move of the customer's roster to the kernel model (user management). Optional: a port set without it reports nothing and moves nothing. */
  roster?: RosterPort
  log?: (line: string) => void
  hooks?: { afterStep?(kind: import('./steps.ts').StepKind): void | Promise<void> }
}
