// Moving a NEW customer's roster to the kernel model (user management, U14). This is its OWN idempotent operation, not a step that has to succeed
// inside `create`: when tenant creation ends, the kernel model (`idt.*`) does NOT exist in the customer's database yet. The kernel-api chain (the schema,
// then the unit kinds and the role rows its catalogue sync writes) is applied later by the kernel-api-migrate one-shot and the boot sync, which only
// the deploy and the CD data step run; the provisioner never runs that chain. So adoption answers with a stable PENDING code until the model is
// ready, leaves the customer in app mode (fully working) and says which command comes next.
//
// WHAT IT DOES once the model is ready: exactly the cutover of an existing customer, run by the system. The backfill (roster/backfill.ts) copies the
// anchors, members and offices the customer has into the kernel model, makes the persons and the customer-scoped grants of every holder of an admin
// realm role (the two first administrators the provisioner always creates hold `council-admin` and `it-admin` directly: `ensureAdmins`), checks both sides
// and the council-admin condition, and sets `roster.source = kernel` LAST, all in one transaction under the exclusive roster lock (roster/cutover.ts
// flipCutover). A failure before that last step leaves the flag unset; a repeat completes it. Where it differs from the plan text: a unit the backfill
// makes keeps its anchor id as `app_unit_id` (its own `org_unit_id` is a new id); the plan's adapter would have made both equal. Nothing reads one as the
// other: every reader goes through app_unit_id.
//
// THE ACTOR of the audit entries is the service principal `provisioner-service` (audit_log accepts `<token>-service`, migration 0061): a run started by
// the provisioner has no person, and no Keycloak id is invented for it.
//
// THE KEYCLOAK CLIENT is the tenant context's own admin client (the customer realm's `gremion-admin` service account, a full KeycloakAdminClient), the
// one the first-body step already uses. It offers every call the backfill and the realm projection make (getUser, listRealmRoleMembers, the group reads,
// the role mappings). KcProvisionApi (kc-admin-api.ts) does not: it has no user or role-member reads.
import { getDb } from '$lib/server/db'
import { getRolloutFresh } from '$lib/server/rollout'
import { flipCutover, type CutoverDeps, type CutoverOutcome } from '$lib/server/roster/cutover'
import { diagnose, failureToken } from '$lib/server/roster/diagnostics'
import { rosterRead } from '$lib/server/roster/ids'
import { assertCatalogueReady, RosterPreconditionError, type KernelWriteOptions } from '$lib/server/roster/system-writer'
import { KernelRosterUnavailableError } from '$lib/server/roster/types'
import type { PgTransaction } from '$lib/server/db/tx'

/** The audit actor of a run the provisioner starts: a service principal, never a person and never a made-up Keycloak id. */
export const PROVISIONER_ACTOR = 'provisioner-service'

export type PendingCode = 'idt_missing' | 'catalogue_not_synced' | 'kinds_missing'

export type RosterAdoption =
  | { status: 'already_kernel' }
  | { status: 'adopted'; runId: string; admins: Record<string, number>; projection: { projected: number; failed: number; totpRequired: number } | null }
  /** the kernel model is not ready: the customer stays in app mode, fully working; `next` names the command to run once it is */
  | { status: 'pending'; code: PendingCode; next: string }
  /** the cutover refused or blocked (e.g. `no_council_admin`, `blocked`): nothing was changed, the customer stays in app mode */
  | { status: 'refused'; code: string; quarantined: number }
  /** an unexpected failure (Keycloak, the database): the code is a token, never a message */
  | { status: 'failed'; code: string }

export interface AdoptDeps {
  /** the Keycloak client of this customer's realm (read: users, role members, groups; write: the realm role mappings of the projection) */
  kc: CutoverDeps['kc'] & NonNullable<CutoverDeps['projectionKc']>
  /** grants the app role its access to idt (tenant-store ensureKernelAppReaderFor); the system writer needs it. Idempotent. Absent tables are not an error. */
  ensureAppReader?: () => Promise<void>
  /** how the next command is worded (`<slug>` is known to the caller) */
  nextCommand: string
  log?: (line: string) => void
  /** test seams */
  kernel?: KernelWriteOptions
  flip?: (deps: CutoverDeps) => Promise<CutoverOutcome>
}

const PENDING: ReadonlySet<string> = new Set<PendingCode>(['catalogue_not_synced', 'kinds_missing'])

/**
 * Switches the customer of the CURRENT tenant context to the kernel roster. Idempotent: a customer that is on the kernel roster is left alone and says
 * so. Never throws for a condition of the customer (pending, refused, blocked); an unexpected failure is reported as `failed` with a token.
 */
export async function adoptKernelRoster(deps: AdoptDeps): Promise<RosterAdoption> {
  const log = deps.log ?? (() => {})
  try {
    // 1. the source, read fresh; a customer that is on the kernel roster needs nothing (and must not leave a refused run in the audit trail)
    if ((await getRolloutFresh('roster.source', getDb() as unknown as PgTransaction)) === 'kernel') {
      log('roster: this customer already reads its roster from the kernel model; nothing to do')
      return { status: 'already_kernel' }
    }
    // 2. the app role's access to idt, then the question whether the model is there at all (a raw "no such schema" must not become a failed run)
    await deps.ensureAppReader?.()
    const pending = await probe(deps.kernel)
    if (pending !== null) return pend(pending, deps)
    // 3. the cutover, as the system
    // (a realm without the finance module has no `finance` and `auditor` role: gatherKeycloak reads the 404 for them as no holder, for every caller)
    const out = await (deps.flip ?? flipCutover)({ kc: deps.kc, projectionKc: deps.kc, actorId: PROVISIONER_ACTOR, kernel: deps.kernel, log })
    return outcomeOf(out, deps)
  } catch (err) {
    const d = diagnose(err)
    console.error('[kernel-adoption] the roster could not be moved to the kernel model:', JSON.stringify(d))
    log(`roster: adoption failed (${failureToken(d)}); the customer stays in app mode, run ${deps.nextCommand} again`)
    return { status: 'failed', code: failureToken(d) }
  }
}

/** null = ready; else why not. */
async function probe(kernel: KernelWriteOptions | undefined): Promise<PendingCode | null> {
  try {
    await rosterRead({ ...(kernel?.db ? { db: kernel.db } : {}), ...(kernel?.customerId ? { customerId: kernel.customerId } : {}) }, (tx) => assertCatalogueReady(tx))
    return null
  } catch (err) {
    if (err instanceof KernelRosterUnavailableError) return 'idt_missing'
    if (err instanceof RosterPreconditionError) return err.code
    throw err
  }
}

function pend(code: PendingCode, deps: AdoptDeps): RosterAdoption {
  deps.log?.(`roster: the kernel model is not ready for this customer yet (${code}): it stays in app mode and works as before; once the kernel-api chain and its catalogue sync have run, run ${deps.nextCommand}`)
  return { status: 'pending', code, next: deps.nextCommand }
}

function outcomeOf(out: CutoverOutcome, deps: AdoptDeps): RosterAdoption {
  if (out.result === 'ok') {
    return { status: 'adopted', runId: out.runId, admins: out.report?.admins ?? {}, projection: out.projection ?? null }
  }
  // a refusal that is only the model not being ready (a race with the probe above)
  if (out.code !== undefined && PENDING.has(out.code)) return pend(out.code as PendingCode, deps)
  if (out.code === 'already_flipped') return { status: 'already_kernel' }
  const code = out.code ?? out.result
  const quarantined = out.report?.quarantined.length ?? 0
  deps.log?.(`roster: the cutover did not run through (${code}${quarantined > 0 ? `, ${quarantined} row(s) quarantined` : ''}): nothing was changed, the customer stays in app mode`)
  return { status: 'refused', code, quarantined }
}
