// packages/member-import/src/apply.ts — apply a VALIDATED member list through a
// target port (brief Q1: the legacy org_unit_members adapter first). The library
// owns the order and the idempotency; the port owns Keycloak and SQL.
//
//   1. preflight (read-only): a found membership whose type or voting flag
//      differs from the row's role is `role_changed` -- the whole list is
//      refused BEFORE any account is created;
//   2. one account per distinct e-mail (an invite mail per CREATED user only);
//   3. one membership per row; a present identical membership is `unchanged`;
//   4. the touched bodies are re-armed for the projection worker.
// A rerun over a completed import therefore creates nothing and mails nothing.
import { redactAddresses, splitName } from './normalize.ts'
import type { Role, RolesDocument } from './roles.ts'
import type { ReportRow, ValidationReport, ValidRow } from './validate.ts'

export interface ExistingMembership {
  membershipType: string
  voting: boolean
}

export interface AccountResult {
  userId: string
  created: boolean
  /** An invite mail was sent by this call. */
  invited: boolean
}

/**
 * What `addMembership` may answer. A target that answers nothing (the legacy tables) is read as `added`. `present` is a membership that was there
 * already (never changed); `skipped_<reason>` is a row the target refused to place and left exactly as it found it (a disabled person is never
 * reactivated, an account that is switched off is never placed): the row is reported by its code and counts as neither created nor unchanged.
 */
export type AddOutcome = 'added' | 'present' | `skipped_${string}`

/** A row of the list that was placed (or already was), for `settle`. */
export interface PlacedRow {
  row: number
  userId: string
}

export interface MemberImportTarget {
  /** The account with this normalised e-mail, or null. Read-only. */
  findUserId(email: string): Promise<string | null>
  membership(bodyId: string, userId: string): Promise<ExistingMembership | null>
  /** Idempotent: finds or creates the account; sends the invite for a created one only. */
  ensureAccount(a: { email: string; firstName: string; lastName: string; role: string }): Promise<AccountResult>
  addMembership(m: { bodyId: string; userId: string; role: Role }): Promise<void | AddOutcome>
  /** Re-arm the projection rows of these bodies so the worker reconciles members. */
  rearm(bodyIds: readonly string[]): Promise<void>
  /**
   * Optional, asked for an account that EXISTS before anything is done for it: a code when the person must not be touched at all (a disabled person or
   * a switched-off account: no role mapping, no invite mail, no membership), else null. The row is reported under `skipped` with that code.
   */
  skips?(userId: string): Promise<string | null>
  /**
   * Optional, after every membership of the list is written and committed: the realm roles of EVERY placed person of the list follow the roster (the
   * kernel model's realm projection), the ones that were already placed included, so a projection that failed on an earlier run is repaired by running
   * the import again. Answers the rows it could not project, by code; a failure here never undoes a membership. Never throws for one person.
   */
  settle?(placed: readonly PlacedRow[]): Promise<readonly { row: number; code: string }[]>
}

export interface ImportCounts {
  /** rows that inserted a membership */
  created: number
  /** of those: rows whose account already existed */
  linked_existing: number
  unchanged: number
  rejected: number
  accounts_created: number
  invites_sent: number
}

export interface ImportResult {
  status: 'validated' | 'rejected' | 'applied' | 'failed'
  sha256: string
  counts: ImportCounts
  rows: ReportRow[]
  /** Only when a target placed nothing for a row it refused (a disabled person, a switched-off account): row number and code, never a name or an address. */
  skipped?: { row: number; code: string }[]
  /** Only when the target settles after the commit: the rows whose realm roles could not be projected (the membership stands; run the import again). */
  projection?: { projected: number; failed: { row: number; code: string }[] }
}

export class ImportRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImportRefused'
  }
}

export type ApplyFailureCode = 'account_lookup_failed' | 'account_failed' | 'membership_failed' | 'roster_source_changed'

/**
 * A port call failed while applying. Carries the row and a reason code ONLY: a
 * Keycloak / SQL error names the address it was asked about (the request path
 * carries `?email=`), and this message lands in the append-only request events
 * and the audit log. The original error is dropped on purpose (no `cause`).
 */
export class ImportApplyError extends Error {
  constructor(
    readonly row: number,
    readonly code: ApplyFailureCode,
    status?: number,
  ) {
    super(`row ${row}: ${code}${status ? ` (http ${status})` : ''}`)
    this.name = 'ImportApplyError'
  }
}

/** The HTTP status a Keycloak Admin API error names ("error: 409 on POST ..."), nothing else of it. */
function statusOf(err: unknown): number | undefined {
  const m = /\b([1-5]\d\d) on (?:GET|POST|PUT|DELETE|PATCH)\b/.exec(redactAddresses(err instanceof Error ? err.message : String(err)))
  return m ? Number(m[1]) : undefined
}

async function atRow<T>(row: number, code: ApplyFailureCode, call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (err) {
    // the one failure with a meaning of its own for the operator (it carries no address): the roster moved away under the run
    throw new ImportApplyError(row, err instanceof Error && err.name === 'RosterSourceChanged' ? 'roster_source_changed' : code, statusOf(err))
  }
}

export interface ApplyOptions {
  /**
   * Called at least every `PROGRESS_EVERY` rows of the preflight and of the
   * write loop. The host executor's lease is LEASE_SECONDS long and a 2000-row
   * list takes a Keycloak round trip or three per row: the caller renews its
   * lease from here.
   */
  onProgress?: () => void
}

export const PROGRESS_EVERY = 200

const zero = (): ImportCounts => ({ created: 0, linked_existing: 0, unchanged: 0, rejected: 0, accounts_created: 0, invites_sent: 0 })

export function validationResult(report: ValidationReport): ImportResult {
  return {
    status: report.status,
    sha256: report.sha256,
    counts: { ...zero(), rejected: report.rejected.length },
    rows: report.rejected,
  }
}

function roleOf(doc: RolesDocument, key: string): Role {
  const r = doc.roles.find((x) => x.key === key)
  if (!r) throw new ImportRefused(`role ${key} is not in the vertical's role table`)
  return r
}

/**
 * Applies `report` (which must be `validated` and carry `expectSha256`).
 * Returns `rejected` (nothing written) when the preflight finds a role change.
 */
export async function applyImport(
  report: ValidationReport,
  roles: RolesDocument,
  target: MemberImportTarget,
  expectSha256: string,
  options: ApplyOptions = {},
): Promise<ImportResult> {
  if (report.status !== 'validated') throw new ImportRefused('apply is refused: the list does not validate')
  if (report.sha256 !== expectSha256) {
    throw new ImportRefused('apply is refused: the list is not the one that was validated (sha256 differs)')
  }
  // 1. preflight, read-only
  const known = new Map<string, string | null>()
  const lookup = async (email: string, row: number) => {
    if (!known.has(email)) known.set(email, await atRow(row, 'account_lookup_failed', () => target.findUserId(email)))
    return known.get(email)!
  }
  const beat = (i: number) => {
    if (options.onProgress && (i + 1) % PROGRESS_EVERY === 0) options.onProgress()
  }
  const rejected: ReportRow[] = []
  for (const [i, row] of report.valid.entries()) {
    beat(i)
    const userId = await lookup(row.email, row.row)
    if (userId === null) continue
    const role = roleOf(roles, row.role)
    const have = await atRow(row.row, 'account_lookup_failed', () => target.membership(row.bodyId, userId))
    if (have && (have.membershipType !== role.membership_type || have.voting !== role.voting)) {
      rejected.push({ row: row.row, name: row.name, reason: 'role_changed' })
    }
  }
  if (rejected.length) {
    return { status: 'rejected', sha256: report.sha256, counts: { ...zero(), rejected: rejected.length }, rows: rejected }
  }
  // 2 + 3. accounts, then memberships
  const counts = zero()
  const accounts = new Map<string, AccountResult>()
  const touched = new Set<string>()
  const skipped: { row: number; code: string }[] = []
  const placed: PlacedRow[] = []
  const account = async (row: ValidRow): Promise<{ acc: AccountResult; existed: boolean }> => {
    const prior = accounts.get(row.email)
    if (prior) return { acc: prior, existed: !prior.created }
    const wasKnown = (await lookup(row.email, row.row)) !== null
    const { firstName, lastName } = splitName(row.name)
    const acc = await atRow(row.row, 'account_failed', () => target.ensureAccount({ email: row.email, firstName, lastName, role: row.role }))
    accounts.set(row.email, acc)
    if (acc.created) counts.accounts_created++
    if (acc.invited) counts.invites_sent++
    return { acc, existed: wasKnown }
  }
  for (const [i, row] of report.valid.entries()) {
    beat(i)
    if (target.skips && !accounts.has(row.email)) {
      const known = await lookup(row.email, row.row)
      const code = known === null ? null : await atRow(row.row, 'account_lookup_failed', () => target.skips!(known))
      if (code !== null) {
        skipped.push({ row: row.row, code })
        continue
      }
    }
    const { acc, existed } = await account(row)
    const role = roleOf(roles, row.role)
    const have = await atRow(row.row, 'membership_failed', () => target.membership(row.bodyId, acc.userId))
    if (have) {
      counts.unchanged++
      placed.push({ row: row.row, userId: acc.userId })
      continue
    }
    const outcome = await atRow(row.row, 'membership_failed', () => target.addMembership({ bodyId: row.bodyId, userId: acc.userId, role }))
    if (outcome === 'present') {
      // appeared between the read and the write: left as it is, as an unchanged row
      counts.unchanged++
      placed.push({ row: row.row, userId: acc.userId })
      continue
    }
    if (typeof outcome === 'string' && outcome.startsWith('skipped_')) {
      skipped.push({ row: row.row, code: outcome.slice('skipped_'.length) })
      continue
    }
    counts.created++
    if (existed) counts.linked_existing++
    touched.add(row.bodyId)
    placed.push({ row: row.row, userId: acc.userId })
  }
  // 4. the projection
  if (touched.size) await target.rearm([...touched])
  // 5. the realm roles of everybody who is placed, after the commit of every membership (kernel mode); a failure is reported per row and repaired by a rerun
  const projected = target.settle ? await target.settle(placed) : null
  return {
    status: 'applied',
    sha256: report.sha256,
    counts,
    rows: [],
    ...(skipped.length > 0 ? { skipped } : {}),
    ...(projected ? { projection: { projected: placed.length - projected.length, failed: [...projected] } } : {}),
  }
}

/** True when a result is a clean no-op rerun: nothing created, nobody mailed. */
export function isNoopRerun(r: ImportResult): boolean {
  return r.status === 'applied' && r.counts.created === 0 && r.counts.accounts_created === 0 && r.counts.invites_sent === 0 && r.counts.rejected === 0
}
