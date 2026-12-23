// @gremion/tenant-store/lifecycle — create or drop the database of one
// (tenant, module) (D13, TRD-424), and the TRD-089 inspection. A subpath of
// its own: the package root exports no create/drop helper (index.test.ts).
export { blockModuleDatabase, disableModule, dropTenantModuleDatabase } from './disable.js'
export { enableModule, ensureModuleRoles, lockDownDatabase, unblockModuleDatabase } from './enable.js'
// CD stage 1 (module step): the pending files of every enabled gate database, applied by the release.
export { connectionLevelCode, ModuleDatabaseFailure, ModuleUpgradeError, upgradeModuleDatabase, upgradeModuleDatabases } from './upgrade.js'
export type { UpgradeCounts, UpgradeDeps, UpgradeFailure, UpgradeFailureKind, UpgradeOneResult, UpgradeRow, UpgradeSummary } from './upgrade.js'
// Module Karenz (2026-10-30): the 30-day clock, the deletion switch and the day-30 job.
export { assertKarenzExportPath, finalDeletionEnabled, finalizeDueKarenz, KARENZ_DAYS } from './karenz.js'
export type { ExportHoldContext, FinalizeDeps, FinalizeResult, FinalizeStep, KarenzState } from './karenz.js'
// TASK-044: the level-1 enable gate, its records and the enabled-module checks (CAP-ISOLATION).
export * from './enable-gate/index.js'
export { exportDatabase, exportStamp, pgDumpExporter } from './export.js'
export type { ExportStorageFactory } from './export-remove.js'
export type { PgDumpExporterOptions, VerifiedExport } from './export.js'
export {
  assertTenantModuleTarget,
  LifecycleError,
  moduleRoles,
  NEVER_OPENED,
  RESERVED_MODULE_IDS,
  TENANT_MODULE_DB,
} from './guards.js'
export type { LifecycleErrorCode } from './guards.js'
export { inspectTenantDatabases } from './inspect.js'
export type { InspectionReport, InspectRegistry, InspectServer, ServerReport } from './inspect.js'
// TASK-043 G1: the customer's kernel database (never migrated here, Q3) and the platform bootstrap (Q15).
export { dropKernelDatabase, ensureKernelDatabase, ensureKernelRoles, KERNEL_MODULE, kernelDbName, kernelRoles } from './kernel.js'
export type { EnsureKernelResult, KernelRoles } from './kernel.js'
// TASK-084-a: the customer's governance database on the governance server (names and roles).
export {
  bindGovernanceDatabase,
  dropGovernanceDatabase,
  ensureGovernanceDatabase,
  GOVERNANCE_GROUP_ROLES,
  GOVERNANCE_LEDGER,
  GOVERNANCE_MODULE,
  governanceDbName,
  governancePostCondition,
  governanceRoles,
  migrateGovernanceDatabase,
} from './governance.js'
export type { EnsureGovernanceResult, GovernanceDbState, GovernanceRoles, MigrateGovernanceOptions } from './governance.js'
// TASK-077 (C13): the kernel API's SELECT-only role on control + gremion_platform.
export { ensureKernelApiReader, KERNEL_API_READS, KernelApiReaderError, kernelApiReaderPrivilegeProblems } from './kernel-api-reader.js'
export type { KernelApiReaderDeps, KernelApiReaderErrorCode } from './kernel-api-reader.js'
// TASK-044-b: gremion-ui's read-only enablement role (five columns of gremion_platform).
export { ENABLEMENT_READER_ROLE, ENABLEMENT_READS, ensureEnablementReader } from './enablement-reader.js'
export {
  assertPlatform,
  ensurePlatformDatabase,
  lookupModuleVersion,
  migratePlatform,
  PLATFORM_DATABASE,
  PLATFORM_MIGRATIONS_DIR,
} from './platform.js'
export type { EnsurePlatformResult } from './platform.js'
// TASK-033-a: audit_log is a governance record, append-only for the app (REVOKE through the hardened admin path).
export { APPEND_ONLY_TABLES, ensureKernelAuditAppendOnly, kernelAuditAppendOnlyProblems } from './audit-append-only.js'
export type { AppendOnlyTable } from './audit-append-only.js'
// User management (U3): the app role's explicit access to the kernel model (idt.*), asserted from its direct grants.
export {
  ensureKernelAppReader,
  ensureKernelAppReaderFor,
  KERNEL_APP_INSERT_UPDATE,
  KERNEL_APP_SELECT,
  kernelAppReaderPrivilegeProblems,
  kernelAppReaderProblemsFor,
} from './kernel-app-reader.js'
export type { AppPassword } from './kernel-app-reader.js'
// Kernel issue #89: the purger's CONNECT on the customer's kernel database, re-ensured by reconcile.
export { ensureKernelPurgerAccess, ensureKernelPurgerConnect, kernelPurgerAccessProblems, kernelPurgerConnectProblems } from './purger-connect.js'
// TRD-144/145: the scheduled purge run and the rule table it executes (retention-catalogue.md).
export {
  deleteBatchSql,
  ensureKernelPurgeGrants,
  openPurgerSession,
  PURGE_DEADLINE_MS,
  PURGE_RESIDUAL,
  PURGE_RULES,
  purgeCutoff,
  refusalOf,
  runPurge,
} from './purge.js'
export type { PurgeBatchLimit, PurgeDeps, PurgeError, PurgeResult, PurgeRule, PurgeServer, PurgeSkip, PurgeTableShape } from './purge.js'
export { scramSha256Verifier } from './scram.js'
// CD stage 1 (U6g): the enable path's dump of one blocked database. Exported HERE and not from ./dump: the tenant-create
// image carries no root scripts/ directory, and the ./dump entry loads cli.ts, which imports one (import-graph test).
export { catchupDump, localPgDumpMajor, pgDumpMajorOf } from '../dump/catchup.js'
export type { CatchupDump, CatchupDumpOptions } from '../dump/catchup.js'
export type {
  Actor,
  DisableResult,
  DumpRetirer,
  EnableGate,
  EnableResult,
  Exporter,
  ExportTarget,
  GateResult,
  LifecycleDeps,
  LifecycleModule,
  LifecycleStep,
  ModuleServer,
  UpgradeHooks,
} from './types.js'
