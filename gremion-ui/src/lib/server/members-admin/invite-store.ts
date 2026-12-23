// The rows of `member_invite` (user management, U20a; migration 0070). Every change of hands is ONE statement with its condition in it, so two runs
// that race for the same invitation cannot both win: the insert competes for the partial unique index on the open states, a reclaim and a resend
// compare the state (and the count) they saw.
import { getDb } from '$lib/server/db'

export type InviteState = 'pending' | 'applied' | 'revoked' | 'expired' | 'failed'
export type Standing = 'elected' | 'voting' | 'non_voting'
type Basis = { kind: 'election' | 'decision' | 'paper'; ref?: string; note?: string }

/** The states of an invitation that is open: at most one per account. */
const OPEN_STATES = ['pending', 'applied', 'failed'] as const

/** A claim older than this belongs to a run that died: the next run takes it over. Longer than a run with every call at its time limit. */
const STALE_CLAIM_SECONDS = 300

/** How long one mail is good for. */
export const INVITE_LIFESPAN_SECONDS = 259_200

export interface Selections {
  language: 'de' | 'en'
  unitId: string | null
  standing: Standing | null
  basis: Basis | null
  seatId: string | null
  roleKeys: string[]
  admin: boolean
}

/** What this invitation created, so that a repeat does not write twice and a revoke ends exactly that. */
export interface Placed {
  membershipId?: string
  tenureId?: string
  /** role key -> grant id */
  grants?: Record<string, string>
  /** writes that were about to be made: one without an id above is a write whose answer was lost, which the next run or a revoke looks up */
  intent?: string[]
  /** `sending` from before the mail call until its answer: a run that finds it does not send again by itself */
  mail?: 'sending' | 'sent'
  /** the account was switched off by the revoke */
  disabled?: boolean
}

export interface InviteRow extends Selections {
  id: string
  kcUserId: string
  invitedBy: string
  invitedAt: Date
  expiresAt: Date
  state: InviteState
  appliedAt: Date | null
  resendCount: number
  lastErrorCode: string | null
  /** the claim is younger than the stale window: a run is working on the row */
  claimFresh: boolean
  placed: Placed
}

interface RowSql {
  id: string
  kc_user_id: string
  language: 'de' | 'en'
  unit_id: string | null
  standing: Standing | null
  basis: Basis | null
  seat_id: string | null
  role_keys: string[]
  admin: boolean
  invited_by: string
  invited_at: Date
  expires_at: Date
  state: InviteState
  applied_at: Date | null
  resend_count: number
  last_error_code: string | null
  claim_fresh: boolean
  placed: Placed
}

const rowOf = (r: RowSql): InviteRow => ({
  id: r.id,
  kcUserId: r.kc_user_id,
  language: r.language,
  unitId: r.unit_id,
  standing: r.standing,
  basis: r.basis,
  seatId: r.seat_id,
  roleKeys: r.role_keys,
  admin: r.admin,
  invitedBy: r.invited_by,
  invitedAt: new Date(r.invited_at),
  expiresAt: new Date(r.expires_at),
  state: r.state,
  appliedAt: r.applied_at === null ? null : new Date(r.applied_at),
  resendCount: Number(r.resend_count),
  lastErrorCode: r.last_error_code,
  claimFresh: r.claim_fresh,
  placed: r.placed ?? {},
})

// the columns of every read, with the freshness of the claim judged by the database's own clock
const columns = () => getDb()`
  id::text, kc_user_id, language, unit_id::text, standing, basis, seat_id::text, role_keys, admin, invited_by::text, invited_at, expires_at, state,
  applied_at, resend_count, last_error_code, placed, claimed_at > now() - make_interval(secs => ${STALE_CLAIM_SECONDS}) AS claim_fresh`

const json = (v: unknown) => (v === null ? null : getDb().json(v as never))

export async function inviteById(id: string): Promise<InviteRow | null> {
  const rows = (await getDb()`SELECT ${columns()} FROM member_invite WHERE id = ${id}::uuid`) as unknown as RowSql[]
  return rows[0] ? rowOf(rows[0]) : null
}

export async function openInviteOf(kcUserId: string): Promise<InviteRow | null> {
  const rows = (await getDb()`SELECT ${columns()} FROM member_invite WHERE kc_user_id = ${kcUserId} AND state = ANY(${[...OPEN_STATES]}::text[])`) as unknown as RowSql[]
  return rows[0] ? rowOf(rows[0]) : null
}

/** A new claim for an account, or null when the account has an open invitation already. */
export async function claimNewInvite(kcUserId: string, invitedBy: string, s: Selections): Promise<InviteRow | null> {
  const rows = (await getDb()`
    INSERT INTO member_invite (kc_user_id, language, unit_id, standing, basis, seat_id, role_keys, admin, invited_by, expires_at, state)
    VALUES (${kcUserId}, ${s.language}, ${s.unitId}, ${s.standing}, ${json(s.basis)}, ${s.seatId}, ${s.roleKeys}::text[], ${s.admin}, ${invitedBy}::uuid,
            now() + make_interval(secs => ${INVITE_LIFESPAN_SECONDS}), 'pending')
    ON CONFLICT (kc_user_id) WHERE state IN ('pending', 'applied', 'failed') DO NOTHING
    RETURNING ${columns()}`) as unknown as RowSql[]
  return rows[0] ? rowOf(rows[0]) : null
}

/** Takes over a failed row, or a pending one whose run died, with the choices of this call. What was placed stays recorded. */
export async function reclaimInvite(id: string, s: Selections): Promise<InviteRow | null> {
  const rows = (await getDb()`
    UPDATE member_invite
       SET state = 'pending', claimed_at = now(), last_error_code = NULL, language = ${s.language}, unit_id = ${s.unitId}, standing = ${s.standing},
           basis = ${json(s.basis)}, seat_id = ${s.seatId}, role_keys = ${s.roleKeys}::text[], admin = ${s.admin}, expires_at = now() + make_interval(secs => ${INVITE_LIFESPAN_SECONDS})
     WHERE id = ${id}::uuid AND (state = 'failed' OR (state = 'pending' AND claimed_at <= now() - make_interval(secs => ${STALE_CLAIM_SECONDS})))
    RETURNING ${columns()}`) as unknown as RowSql[]
  return rows[0] ? rowOf(rows[0]) : null
}

/** One resend: the count the caller saw must still be the count. The mail mark goes, because this send is asked for. */
export async function claimResend(id: string, seenCount: number): Promise<InviteRow | null> {
  const rows = (await getDb()`
    UPDATE member_invite
       SET state = 'pending', claimed_at = now(), last_error_code = NULL, resend_count = resend_count + 1, placed = placed - 'mail',
           expires_at = now() + make_interval(secs => ${INVITE_LIFESPAN_SECONDS})
     WHERE id = ${id}::uuid AND resend_count = ${seenCount}
       AND (state IN ('applied', 'failed') OR (state = 'pending' AND claimed_at <= now() - make_interval(secs => ${STALE_CLAIM_SECONDS})))
    RETURNING ${columns()}`) as unknown as RowSql[]
  return rows[0] ? rowOf(rows[0]) : null
}

export async function savePlaced(id: string, placed: Placed): Promise<void> {
  await getDb()`UPDATE member_invite SET placed = ${getDb().json(placed as never)} WHERE id = ${id}::uuid`
}

/** The mail went: the invitation is applied and its expiry counts from now. */
export async function markApplied(id: string): Promise<void> {
  await getDb()`
    UPDATE member_invite SET state = 'applied', applied_at = now(), last_error_code = NULL, expires_at = now() + make_interval(secs => ${INVITE_LIFESPAN_SECONDS})
     WHERE id = ${id}::uuid AND state <> 'revoked'`
}

export async function markFailed(id: string, code: string): Promise<void> {
  await getDb()`UPDATE member_invite SET state = 'failed', last_error_code = ${code} WHERE id = ${id}::uuid AND state = 'pending'`
}

/** True when this call was the one that revoked it. */
export async function markRevoked(id: string): Promise<boolean> {
  const rows = (await getDb()`UPDATE member_invite SET state = 'revoked' WHERE id = ${id}::uuid AND state <> 'revoked' RETURNING id`) as unknown as unknown[]
  return rows.length > 0
}

/** Is the latest invitation of the account one whose revoke switched the account off? */
export async function switchedOffByRevoke(kcUserId: string): Promise<boolean> {
  const rows = (await getDb()`
    SELECT state = 'revoked' AND coalesce(placed->>'disabled', '') = 'true' AS off FROM member_invite
     WHERE kc_user_id = ${kcUserId} ORDER BY invited_at DESC, id DESC LIMIT 1`) as unknown as { off: boolean }[]
  return rows[0]?.off === true
}

/** The open invitations, newest first; `units` null = every committee and the unplaced ones. */
export async function listOpenInvites(units: readonly string[] | null, limit: number): Promise<InviteRow[]> {
  const rows = (await getDb()`
    SELECT ${columns()} FROM member_invite
     WHERE state = ANY(${[...OPEN_STATES]}::text[]) AND (${units === null} OR unit_id = ANY(${[...(units ?? [])]}::uuid[]))
     ORDER BY invited_at DESC, id LIMIT ${limit}`) as unknown as RowSql[]
  return rows.map(rowOf)
}
