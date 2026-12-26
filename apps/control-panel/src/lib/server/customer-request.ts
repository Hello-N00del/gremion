// The ONE write the panel may make for an existing customer's operate kinds
// (suspend, resume, enable_module, disable_module, record_dpia, reconcile):
// a row through plt.submit_provisioning_request with the operator's signed
// sign-in as evidence. The offer gate (is the action possible in this state)
// is each caller's; the in-flight re-check and the insert are shared here.
import { randomUUID } from 'node:crypto'
import type postgres from 'postgres'
import type { NewestRequest } from '../lifecycle'
import { describeRequest } from '../request-state'
import type { Evidence } from './requests'
import { accessWords } from './access-log'
import { SubmitRefused, submitRefusal } from './requests'

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** The customer's newest request, or null. */
export async function newestRequest(sql: postgres.Sql, slug: string): Promise<NewestRequest | null> {
  const last = await sql<{ kind: string; state: string; outcome: string | null; evidence_verified_at: Date | null }[]>`
    SELECT kind, state, outcome, evidence_verified_at FROM plt.provisioning_request_status
     WHERE customer_slug = ${slug} ORDER BY created_at DESC, request_id DESC LIMIT 1`
  const r = last[0]
  return r ? { kind: r.kind, state: r.state, outcome: r.outcome, evidenceVerifiedAt: r.evidence_verified_at?.toISOString() ?? null } : null
}

/**
 * Queues the request. Throws SubmitRefused 409 when another request of the
 * customer is queued or running. A race between that read and the insert stays
 * possible and is harmless: the executor runs one request per slug at a time,
 * and every operate kind converges when repeated.
 */
export async function queueRequest(sql: postgres.Sql, kind: string, slug: string, args: Record<string, unknown>, operatorId: string, evidence: Evidence): Promise<string> {
  if (!UUID.test(operatorId)) throw new SubmitRefused(403, 'Die Operator-Kennung ist keine UUID.')
  const inflight = await sql<{ one: number }[]>`
    SELECT 1 AS one FROM plt.provisioning_request_status WHERE customer_slug = ${slug} AND state IN ('queued', 'running') LIMIT 1`
  if (inflight.length > 0) throw new SubmitRefused(409, 'Für diesen Mandanten läuft bereits eine Anfrage oder wartet in der Warteschlange.')
  try {
    // TRD-092: the vendor-access record in the SAME statement; a request whose record cannot be written is refused.
    const w = accessWords(kind, slug, false)
    const rows = await sql<{ id: string }[]>`
      SELECT plt.submit_provisioning_request(
               ${kind}, ${slug}, ${sql.json(args as never)}, ${randomUUID()}::uuid, ${operatorId}::uuid,
               ${evidence.acr}, ${evidence.authTime}::timestamptz, ${evidence.sessionAt}::timestamptz, ${evidence.token},
               NULL, NULL)::text AS id
        FROM (SELECT oac.record_access(${slug}, ${w.action}, ${w.what}, ${w.why}, ${operatorId}, NULL)) AS access_record`
    return rows[0]!.id
  } catch (err) {
    throw submitRefusal(err)
  }
}

/**
 * The committees of each customer's newest create request that carried some, a refused one included: the starting
 * points "Wie bei Mandant X" of the form for a new customer.
 */
export async function priorStructures(sql: postgres.Sql): Promise<{ slug: string; structure: unknown }[]> {
  const rows = await sql<{ slug: string; structure: unknown }[]>`
    SELECT DISTINCT ON (customer_slug) customer_slug AS slug, args -> 'structure' AS structure
      FROM plt.provisioning_request_status
     WHERE kind = 'create' AND args -> 'structure' IS NOT NULL
     ORDER BY customer_slug, created_at DESC, request_id DESC`
  return [...rows]
}

/**
 * The steps of a create that all come before its committees are written: customer_create in
 * infra/host/lib/customer-ops.sh, under the names the executor gives them. A step not named here counts as after.
 */
const STEPS_BEFORE_STRUCTURE = new Set(['create', 'phase-a', 'mail', 'record-step', 'phase-b', 'kernel-migrate', 'catalogue-sync', 'roster'])

interface CreateEnd {
  state: string
  attempt: number
  outcome: string | null
}

/**
 * Only where it is certain. A request that was claimed again may have got further on an earlier attempt than its end
 * tells, so only a first attempt can be.
 */
function wroteNoCommittees({ state, attempt, outcome }: CreateEnd): boolean {
  if (attempt !== 0) return false
  if (state === 'expired' || state === 'refused') return true
  if (state !== 'failed') return false
  const end = describeRequest({ kind: 'create', state, outcome, evidenceVerifiedAt: null, lastStep: null })
  return end.code === 'verify_failed' || STEPS_BEFORE_STRUCTURE.has(end.step ?? '')
}

/** Whether a create request with committees of its own may have written them for the customer. */
export async function createdWithStructure(sql: postgres.Sql, slug: string): Promise<boolean> {
  const rows = await sql<CreateEnd[]>`
    SELECT state, attempt, outcome FROM plt.provisioning_request_status
     WHERE customer_slug = ${slug} AND kind = 'create' AND args -> 'structure' IS NOT NULL`
  return rows.some((r) => !wroteNoCommittees(r))
}
