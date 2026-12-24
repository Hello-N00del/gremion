// Moving a NEW customer's roster to the kernel model (user management, U14). This is its OWN idempotent operation, not a step that has to succeed
// inside `create`: in phase B the kernel model (`idt.*`) does not exist in a new customer's database yet. The kernel-api chain (the schema, then the
// unit kinds and the role rows its catalogue sync writes) is applied by the kernel-api-migrate one-shot and the sync, and the provisioner never runs
// that chain: for a new customer the HOST runs both after phase B and then this operation again (infra/host/lib/customer-ops.sh
// customer_roster_to_kernel); for existing customers a deploy and CD run it. So adoption answers with a stable PENDING code until the model is
// ready, leaves the customer in app mode (fully working) and says which command comes next.
//
// A REPEAT on a customer that is on the kernel roster moves nothing and projects the realm roles of its administrators again: what failed at the move
// (the projection runs after it and never undoes it) is made up for by running the verb once more, a logout that could not be carried out included
// (project-roles.ts).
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
import { ADMINISTRATION_BODY_KIND, ADMIN_REALM_ROLES } from '$lib/server/roster/mapping'
import { assertCatalogueReady, RosterPreconditionError, type KernelWriteOptions } from '$lib/server/roster/system-writer'
import { KernelRosterUnavailableError } from '$lib/server/roster/types'
import type { PgTransaction } from '$lib/server/db/tx'
import { PROVISIONER_ACTOR, projectWithFollowUp } from './project-roles'

export { PROVISIONER_ACTOR }

type PendingCode = 'idt_missing' | 'catalogue_not_synced' | 'kinds_missing'

/** How the realm-role projection of the persons of a run ended. */
export interface ProjectionCount {
  projected: number
  failed: number
  totpRequired: number
}

/** What to say about a projection that did not reach everybody; '' when there is nothing to say. */
export const projectionNote = (p: ProjectionCount | null | undefined, command: string): string =>
  p && p.failed > 0 ? `the realm roles of ${p.failed} administrator(s) could not be brought in line: run ${command} again` : ''

export type RosterAdoption =
  | { status: 'already_kernel'; projection?: ProjectionCount }
  | { status: 'adopted'; runId: string; admins: Record<string, number>; projection: { projected: number; failed: number; totpRequired: number } | null }
  /** the kernel model is not ready: the customer stays in app mode, fully working; `next` names the command to run once it is */
  | { status: 'pending'; code: PendingCode; next: string }
  /** the cutover refused or blocked (e.g. `no_council_admin`, `blocked`): nothing was changed, the customer stays in app mode */
  | { status: 'refused'; code: string; quarantined: number }
  /** an unexpected failure (Keycloak, the database): the code is a token, never a message; `onKernel`: the customer is on the kernel roster already */
  | { status: 'failed'; code: string; onKernel?: true }

/** The log line of the `adopt-kernel-roster` verb. */
export function adoptionLine(slug: string, r: RosterAdoption): string {
  const note = r.status === 'adopted' || r.status === 'already_kernel' ? projectionNote(r.projection, `adopt-kernel-roster ${slug}`) : ''
  return `adopt-kernel-roster ${slug}: ${r.status}${'code' in r ? ` (${r.code})` : ''}${note ? `; ${note}` : ''}`
}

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
      return await projectAgain(deps)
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

/** A customer that is on the kernel roster: nothing moves; every holder of a customer-wide admin role is projected again. */
async function projectAgain(deps: AdoptDeps): Promise<RosterAdoption> {
  const log = deps.log ?? (() => {})
  log('roster: this customer already reads its roster from the kernel model; nothing to move')
  try {
    await deps.ensureAppReader?.()
    const read = { ...(deps.kernel?.db ? { db: deps.kernel.db } : {}), ...(deps.kernel?.customerId ? { customerId: deps.kernel.customerId } : {}) }
    const admins = await rosterRead(read, async (tx) =>
      (await tx`
        SELECT DISTINCT g.subject_person_id::text AS person_id FROM idt.authz_grant g JOIN idt.body b ON b.body_id = g.body_id AND b.kind_key = ${ADMINISTRATION_BODY_KIND}
         WHERE g.grant_kind = 'role' AND g.resource_id IS NULL AND g.role_key = ANY(${ADMIN_REALM_ROLES.map((r) => r.roleKey)}::text[])
           AND g.state IN ('scheduled', 'active') AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())`) as unknown as { person_id: string }[],
    )
    const count: ProjectionCount = { projected: 0, failed: 0, totpRequired: 0 }
    for (const { person_id } of admins) {
      try {
        const r = await projectWithFollowUp(person_id, { kc: deps.kc, read })
        count.projected += 1
        if (r.totpRequired) count.totpRequired += 1
      } catch {
        count.failed += 1 // counted and named below; a Keycloak message can carry a name
      }
    }
    log(`roster: the realm roles of ${count.projected} of ${admins.length} administrator(s) are in line`)
    const note = projectionNote(count, deps.nextCommand)
    if (note) log(`roster: ${note}`)
    return { status: 'already_kernel', projection: count }
  } catch (err) {
    const d = diagnose(err)
    console.error('[kernel-adoption] the administrators could not be projected again:', JSON.stringify(d))
    log(`roster: the administrators could not be projected again (${failureToken(d)}); the customer stays on the kernel roster, run ${deps.nextCommand} again`)
    return { status: 'failed', code: failureToken(d), onKernel: true }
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
    const note = projectionNote(out.projection, deps.nextCommand)
    if (note) deps.log?.(`roster: ${note}`)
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
