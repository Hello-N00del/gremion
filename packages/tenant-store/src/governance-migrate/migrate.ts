// packages/tenant-store/src/governance-migrate/migrate.ts
//
// The governance chain applied to the existing governance database of every
// customer, with a dump first. Per customer of the control registry:
//   1. active, suspended and provisioning are migrated, every other status is
//      skipped;
//   2. without a governance database an active customer fails, the others are
//      skipped;
//   3. migrateGovernanceDatabase, with TASK-029's chain check and the
//      pre-migration dump as its preApply (nothing pending, no dump);
//   4. the post-condition, read back from the database.
// A failing customer is reported and the others go on. Log lines name a
// customer by id only.
//
// Nothing calls this yet. It loads dump/cli.ts, which imports the root
// scripts/ directory, and the tenant-create image carries none: nothing that
// image bundles may import this file.
import type { Sql } from '@gremion/db'
import postgres from 'postgres'
import { chainFileNames } from '../../../../scripts/migrations/pre-apply.mjs'
import { dumpTools, migratePreApply } from '../dump/cli.js'
import type { DumpFs } from '../dump/take.js'
import {
  GOVERNANCE_MODULE,
  governanceDbName,
  governancePostCondition,
  migrateGovernanceDatabase,
  type GovernanceDbState,
} from '../lifecycle/governance.js'
import type { Exporter, ModuleServer } from '../lifecycle/types.js'
import { readVerifiedUnion } from '../manifest.js'

const MIGRATED_STATUSES: ReadonlySet<string> = new Set(['active', 'suspended', 'provisioning'])
/** The compose service of the governance server: the dump's ledger line names it, and a restore goes there. */
const POSTGRES_SERVICE = 'governance-postgres'

export interface MigrateAllGovernanceOptions {
  /** A connection to the control database (public.tenant). The caller ends it. */
  control: Sql
  /** The governance server's POSTGRES_USER, directly (never a pooler). */
  adminUrl: string
  /** The governance migrations this release ships, holding manifest.json. */
  dir: string
  /** The kernel checkout: the migration register, for the chain check. */
  kernelRoot: string
  releaseRef: string
  /** 0700 and owned by the running uid; checked when a dump is taken. */
  dumpDir: string
  log: (line: string) => void
  /** One line per dump ledger event. */
  audit: (line: string) => void
  // The rest replaces what is otherwise the real thing (tests).
  openServer?: (adminUrl: string) => ModuleServer
  tools?: { exporter: Exporter; pgDumpMajor(): Promise<number> }
  dumpFs?: DumpFs
  migrate?: typeof migrateGovernanceDatabase
  postCondition?: typeof governancePostCondition
}

export interface GovernanceMigrationResult {
  migrated: { customerId: string; applied: string[]; alreadyApplied: number }[]
  skipped: { customerId: string; status: string }[]
  failed: { customerId: string; error: string }[]
}

/** The error and what it keeps in `cause` (the runner keeps a refused dump's reason there), on one line. */
export function errorLine(err: unknown): string {
  let text = err instanceof Error ? err.message : String(err)
  for (let cause = err instanceof Error ? err.cause : undefined; cause instanceof Error; cause = cause.cause) {
    if (!text.includes(cause.message)) text += `: ${cause.message}`
  }
  // refused on every address of a host: Node gives an AggregateError with a code and no message
  if (!text.trim() && err instanceof Error) text = (err as NodeJS.ErrnoException).code ?? err.name
  return text.replace(/\s+/g, ' ').trim()
}

/** The admin pool, and a pool per open() that its caller ends. */
function openGovernanceServer(adminUrl: string): ModuleServer {
  return {
    admin: postgres(adminUrl, { max: 2, onnotice: () => {} }),
    open(database, options) {
      const url = new URL(adminUrl)
      url.pathname = `/${database}`
      return postgres(url.toString(), {
        max: 2,
        onnotice: () => {},
        connection: options?.role ? { options: `-c role=${options.role}` } : { search_path: 'pg_catalog' },
      })
    },
  }
}

/** Throws unless the database itself shows exactly the shipped files, forced row security, and is the one asked for. */
function assertMigrated(state: GovernanceDbState, shipped: readonly { file: string; sha256: string }[], dbName: string): void {
  if (state.currentDatabase !== dbName) {
    throw new Error(`the post-condition was read from database ${JSON.stringify(state.currentDatabase)}, not ${dbName}`)
  }
  const have = new Map(state.ledger.map((r) => [r.filename, r.sha256]))
  const differing = shipped.filter((m) => have.get(m.file) !== m.sha256).map((m) => m.file)
  if (differing.length || have.size !== shipped.length) {
    throw new Error(
      `the governance ledger lists [${[...have.keys()].join(', ')}], the shipped migrations are [${shipped.map((m) => m.file).join(', ')}]` +
        (differing.length ? `; missing or with another sha256: ${differing.join(', ')}` : ''),
    )
  }
  if (state.unforcedRlsTables.length) throw new Error(`row level security is not forced on gov.${state.unforcedRlsTables.join(', gov.')}`)
}

export async function migrateAllGovernance(o: MigrateAllGovernanceOptions): Promise<GovernanceMigrationResult> {
  const migrate = o.migrate ?? migrateGovernanceDatabase
  const postCondition = o.postCondition ?? governancePostCondition
  const url = new URL(o.adminUrl)
  const tools = o.tools ?? dumpTools(url, undefined)
  // a broken migrations directory or register stops the run before any connection is used
  const shipped = readVerifiedUnion([o.dir])
  const chainFiles = chainFileNames(GOVERNANCE_MODULE, { root: o.kernelRoot })
  const rows = await o.control<{ id: string; status: string }[]>`SELECT id, status FROM public.tenant ORDER BY id`
  const result: GovernanceMigrationResult = { migrated: [], skipped: [], failed: [] }
  const server = (o.openServer ?? openGovernanceServer)(o.adminUrl)

  async function one(customerId: string, status: string): Promise<void> {
    const skip = (why: string): void => {
      result.skipped.push({ customerId, status })
      o.log(`skipped customer=${customerId} status=${status}: ${why}`)
    }
    if (!MIGRATED_STATUSES.has(status)) return skip('this status is not migrated')
    const dbName = governanceDbName(customerId)
    const [found] = await server.admin`SELECT 1 AS present FROM pg_catalog.pg_database WHERE datname = ${dbName}`
    if (!found) {
      if (status === 'active') throw new Error('an active customer without a governance database')
      return skip('no governance database')
    }
    // the runner's own lines (a lock it waits for, a file it applied) name no database
    const log = (line: string): void => o.log(`customer=${customerId} ${line}`)
    const preApply = migratePreApply({
      chainFiles,
      log,
      dump: {
        dir: o.dumpDir,
        release: o.releaseRef,
        exporter: tools.exporter,
        pgDumpMajor: () => tools.pgDumpMajor(),
        service: POSTGRES_SERVICE,
        pgUser: decodeURIComponent(url.username),
        audit: o.audit,
        ...(o.dumpFs ? { fs: o.dumpFs } : {}),
      },
    })
    const r = await migrate(server, customerId, { dir: o.dir, releaseRef: o.releaseRef, log, preApply })
    assertMigrated(await postCondition(server, customerId), shipped, dbName)
    result.migrated.push({ customerId, applied: r.applied, alreadyApplied: r.alreadyApplied })
  }

  try {
    // one at a time: a dump and a migration lock per database, and a full disk or a slow server is met once
    for (const { id, status } of rows) {
      try {
        await one(id, status)
      } catch (err) {
        const error = errorLine(err)
        result.failed.push({ customerId: id, error })
        // at once: a run that is stopped later still leaves this line
        o.log(`failed customer=${id}: ${error}`)
      }
    }
  } finally {
    await server.admin.end({ timeout: 5 })
  }
  return result
}
