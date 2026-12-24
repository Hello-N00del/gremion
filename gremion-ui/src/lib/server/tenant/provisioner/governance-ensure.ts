// The tenant-create `governance-ensure` verb: a customer's governance database,
// created or checked from the operator command line. Order, post-condition and
// ledger step are @gremion/provisioning's (governanceEnsure); this file reads
// the arguments, prints one line per customer and sets the exit code.
//
//   governance-ensure <slug>|--all --operator <uuid> [--check]
//       Every `active` or `suspended` customer named gets what is missing of its
//       governance database, and the step governance_database_created is
//       recorded. Idempotent. With --check the database is only read and
//       nothing is written. Customers in any other status are skipped.
//       STDOUT: one line per customer, by customer id:
//         governance-ensure: customer <id> pass | skipped (...) | fail: ...
//       With --all a failure names the error code only (a message may contain a
//       slug); run the verb for that customer to read the message.
//       EXIT 0; 1 when a customer failed, or when --all examined none; 2 usage.
import { assertUuid, governanceEnsure, type ControlRow, type ProvisioningDeps } from '@gremion/provisioning'

export const GOVERNANCE_ENSURE_VERBS: ReadonlySet<string> = new Set(['governance-ensure'])

export const GOVERNANCE_ENSURE_USAGE = `  governance-ensure <slug>|--all --operator <uuid> [--check]   (creates what is missing of the governance database of each active or suspended customer and records the step; --check only reads and reports pass or fail; one line per customer)`

export interface GovernanceEnsureVerbContext {
  /** process.argv after the verb */
  args: readonly string[]
  /** The slugs of every registered customer, whatever its status. */
  listSlugs(): Promise<readonly string[]>
  /** The live ports, with the governance server required. */
  withDeps<T>(fn: (deps: Pick<ProvisioningDeps, 'control' | 'governance' | 'ledger'>) => Promise<T>): Promise<T>
  usage(message: string): Error
  log(line: string): void
}

interface Args {
  /** null: --all */
  slug: string | null
  operatorId: string
  check: boolean
}

function parseArgs(ctx: GovernanceEnsureVerbContext): Args {
  const slugs: string[] = []
  let all = false
  let check = false
  let operatorId: string | undefined
  for (let i = 0; i < ctx.args.length; i++) {
    const a = ctx.args[i]!
    if (a === '--all') all = true
    else if (a === '--check') check = true
    else if (a === '--operator') operatorId = ctx.args[++i]
    else if (a.startsWith('-')) throw ctx.usage(`governance-ensure: unknown flag ${a}`)
    else slugs.push(a)
  }
  if (slugs.length + (all ? 1 : 0) !== 1) throw ctx.usage('governance-ensure takes exactly one of <slug> and --all')
  try {
    assertUuid(operatorId, 'operator id')
  } catch {
    throw ctx.usage("governance-ensure requires --operator <uuid>, the operator's ops-realm user id")
  }
  return { slug: all ? null : slugs[0]!, operatorId, check }
}

/** The class or code of an error and no more: letters, digits and underscores only. */
function errorCode(err: unknown): string {
  const shaped = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(v) ? v : null)
  return shaped((err as { code?: unknown } | null)?.code) ?? (err instanceof Error ? shaped(err.name) : null) ?? 'error'
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/\s*[\r\n]+\s*/g, ' ')

export async function governanceEnsureVerb(_verb: string, ctx: GovernanceEnsureVerbContext): Promise<void> {
  const { slug, operatorId, check } = parseArgs(ctx)
  const slugs = slug === null ? await ctx.listSlugs() : [slug]
  const results = await ctx.withDeps(async (deps) => {
    const rows: ControlRow[] = []
    for (const s of slugs) {
      const row = await deps.control.getBySlug(s)
      if (row) rows.push(row)
      else if (slug !== null) throw ctx.usage(`unknown customer ${JSON.stringify(slug)}`)
    }
    return governanceEnsure(rows, { operatorId, check }, deps)
  })

  const count = { pass: 0, fail: 0, skipped: 0 }
  for (const r of results) {
    count[r.outcome] += 1
    let outcome: string = r.outcome
    if (r.outcome === 'skipped') outcome = `skipped (status ${r.status})`
    else if (r.outcome === 'fail') {
      outcome = slug === null ? `fail (${errorCode(r.error)}); run governance-ensure for this customer alone, with --check, for the message` : `fail: ${message(r.error)}`
    }
    process.stdout.write(`governance-ensure: customer ${r.customerId} ${outcome}\n`)
  }
  ctx.log(`governance-ensure${check ? ' --check' : ''} by operator ${operatorId}: ${count.pass} passed, ${count.fail} failed, ${count.skipped} skipped`)

  // --all that examined no customer at all is not a pass
  const nothing = slug === null && count.pass + count.fail === 0
  if (nothing) ctx.log('governance-ensure --all: no active or suspended customer was examined')
  if (count.fail > 0 || nothing) process.exitCode = 1
}
