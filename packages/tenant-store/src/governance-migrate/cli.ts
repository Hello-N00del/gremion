// packages/tenant-store/src/governance-migrate/cli.ts — the governance-migrate
// one-shot (migrate.ts does the work):
//
//   tsx packages/tenant-store/src/governance-migrate/cli.ts
//
// No arguments. Environment (never argv, so no secret reaches `ps`):
//   GOVERNANCE_PG_ADMIN_FILE           a file holding the governance server's
//                                      admin URL (the server itself, no pooler)
//   GOVERNANCE_MIGRATE_CONTROL_DB_URL  the control database
//   GREMION_RELEASE_REF                the release this run ships
//   GREMION_MIGRATION_DUMP_DIR         0700, owned by the running uid
//
// Prints MIGRATE-RESULT, MIGRATE-SKIPPED or (stderr) MIGRATE-FAILED per
// customer, then MIGRATE-SUMMARY.
// Exit: 0 every customer migrated or skipped, 1 a customer or the run failed,
// 2 usage (nothing was connected).
import { readFileSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Sql } from '@gremion/db'
import postgres from 'postgres'
import type { CliIo } from '../dump/cli.js'
import { errorLine, migrateAllGovernance, type MigrateAllGovernanceOptions } from './migrate.js'

export interface CliDeps {
  /** Replaces the control connection (tests). */
  openControl?: (url: string) => Sql
  /** Replaces parts of the run (tests). */
  options?: Partial<MigrateAllGovernanceOptions>
}

class UsageError extends Error {}

const VARIABLES = ['GOVERNANCE_PG_ADMIN_FILE', 'GOVERNANCE_MIGRATE_CONTROL_DB_URL', 'GREMION_RELEASE_REF', 'GREMION_MIGRATION_DUMP_DIR'] as const

/** The admin URL the file holds. No message repeats the content: it holds the password. */
function adminUrlIn(file: string): string {
  let text: string
  try {
    text = readFileSync(file, 'utf8').trim()
  } catch (err) {
    // the reason only: a message names the path, which is the URL itself when somebody set that instead
    throw new UsageError(`GOVERNANCE_PG_ADMIN_FILE cannot be read: ${(err as NodeJS.ErrnoException).code ?? 'unknown reason'}`)
  }
  const url = URL.canParse(text) ? new URL(text) : null
  if (url?.protocol !== 'postgres:' && url?.protocol !== 'postgresql:') {
    throw new UsageError('GOVERNANCE_PG_ADMIN_FILE does not hold a postgres:// URL')
  }
  if (/pgbouncer/i.test(url.hostname) || url.port === '6432') {
    throw new UsageError(`GOVERNANCE_PG_ADMIN_FILE points at the pooler (${url.hostname}:${url.port}); it must be the server itself`)
  }
  return text
}

export async function runCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  io: CliIo = { out: (l) => console.log(l), err: (l) => console.error(l) },
  deps: CliDeps = {},
): Promise<number> {
  try {
    if (argv.length) throw new UsageError('it takes no arguments')
    const missing = VARIABLES.filter((name) => !env[name])
    if (missing.length) throw new UsageError(`not set: ${missing.join(', ')}`)
    const [adminFile, controlUrl, releaseRef, dumpDir] = VARIABLES.map((name) => env[name]!) as [string, string, string, string]
    const adminUrl = adminUrlIn(adminFile)
    // the kernel checkout this file sits in
    const root = fileURLToPath(new URL('../../../../', import.meta.url))
    const control = (deps.openControl ?? ((url) => postgres(url, { max: 1, onnotice: () => {} })))(controlUrl)
    try {
      const result = await migrateAllGovernance({
        control,
        adminUrl,
        dir: join(root, 'services', 'governance', 'migrations'),
        kernelRoot: root,
        releaseRef,
        dumpDir,
        log: (l) => io.out(l),
        audit: (l) => io.out(l),
        ...deps.options,
      })
      for (const c of result.migrated) io.out(`MIGRATE-RESULT customer=${c.customerId} applied=${c.applied.length} already=${c.alreadyApplied}`)
      for (const c of result.skipped) io.out(`MIGRATE-SKIPPED customer=${c.customerId} status=${c.status}`)
      for (const c of result.failed) io.err(`MIGRATE-FAILED customer=${c.customerId} ${c.error}`)
      io.out(`MIGRATE-SUMMARY migrated=${result.migrated.length} skipped=${result.skipped.length} failed=${result.failed.length}`)
      return result.failed.length ? 1 : 0
    } finally {
      await control.end({ timeout: 5 })
    }
  } catch (err) {
    if (err instanceof UsageError) {
      io.err(`usage: cli.ts, no arguments (${err.message})`)
      return 2
    }
    io.err(errorLine(err))
    return 1
  }
}

// Main guard, as dump/cli.ts has it (which this file loads and must not start).
if (process.argv[1] && /^cli\.(ts|js|mjs)$/.test(basename(process.argv[1])) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void runCli(process.argv.slice(2)).then((code) => (process.exitCode = code))
}
