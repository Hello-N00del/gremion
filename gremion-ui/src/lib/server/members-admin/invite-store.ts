// The rows of `member_invite` (user management, U20a; migration 0070). Every change of hands is ONE statement with its condition in it, so two runs
// that race for the same invitation cannot both win: the insert competes for the partial unique index on the open states, a reclaim, a resend and a
// revoke compare the state they may take (a resend also the count it saw). THE CLAIM is `claimed_at`: whoever takes a row sets it and keeps the value
// (`claim`), and what a run notes on the row afterwards is written only while that value still stands, so a run that lost its row stops before its next
// write or mail.
//
// A REVOKE holds its row as `pending` with the mark `revoking` (the state it took the row from). Only another revoke takes a row with that mark, so a
// revoke that was cut off is completed, never resumed as an invitation; a refused one gives the row back as it was.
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
  /** when the link of the last confirmed mail stops working, counted from before the mail call */
  linkEndsAt?: string
  /** the same for a mail that may have gone: noted before the call, taken back by a refusal, replaced by `linkEndsAt` when the call succeeds */
  linkMayEndAt?: string
  /** the account was switched off by the revoke */
  disabled?: boolean
  /** a revoke holds the row: the state it took it from */
  revoking?: InviteState
  /** when the latest revoke took the row (database time): what was written later is not the invitation's */
  revokedAt?: string
  /** a revoke took a role away and the sessions of the person are still to be ended */
  logoutOwed?: boolean
  /** the account was found with a credential: the invitation is accepted and no longer pending */
  accepted?: boolean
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
  /** `claimed_at` as read: the token of whoever took the row */
  claim: string
  placed: Placed
}

/** The row as its holder knows it: what a write of the holder is checked against. */
export type Held = Pick<InviteRow, 'id' | 'claim'>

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
  claim: string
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
  claim: r.claim,
  placed: r.placed ?? {},
})

// the columns of every read, with the freshness of the claim judged by the database's own clock
const columns = () => getDb()`
  id::text, kc_user_id, language, unit_id::text, standing, basis, seat_id::text, role_keys, admin, invited_by::text, invited_at, expires_at, state,
  applied_at, resend_count, last_error_code, placed, claimed_at::text AS claim,
  claimed_at > now() - make_interval(secs => ${STALE_CLAIM_SECONDS}) AS claim_fresh`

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
     WHERE id = ${id}::uuid AND (state = 'failed' OR (state = 'pending' AND claimed_at <= now() - make_interval(secs => ${STALE_CLAIM_SECONDS}))) AND NOT placed ? 'revoking'
    RETURNING ${columns()}`) as unknown as RowSql[]
  return rows[0] ? rowOf(rows[0]) : null
}

/** One resend: the count the caller saw must still be the count. The mail mark goes, because this send is asked for; so does the mark of acceptance. */
export async function claimResend(id: string, seenCount: number): Promise<InviteRow | null> {
  const rows = (await getDb()`
    UPDATE member_invite
       SET state = 'pending', claimed_at = now(), last_error_code = NULL, resend_count = resend_count + 1, placed = placed - 'mail' - 'accepted',
           expires_at = now() + make_interval(secs => ${INVITE_LIFESPAN_SECONDS})
     WHERE id = ${id}::uuid AND resend_count = ${seenCount}
       AND (state IN ('applied', 'failed') OR (state = 'pending' AND claimed_at <= now() - make_interval(secs => ${STALE_CLAIM_SECONDS})))
       AND NOT placed ? 'revoking'
    RETURNING ${columns()}`) as unknown as RowSql[]
  return rows[0] ? rowOf(rows[0]) : null
}

/** Takes the row for a revoke, or null while another run holds it. A row that is expired keeps its state: nothing resumes it. */
export async function claimRevoke(id: string): Promise<InviteRow | null> {
  const rows = (await getDb()`
    UPDATE member_invite
       SET state = CASE WHEN state = 'expired' THEN state ELSE 'pending' END, claimed_at = now(),
           placed = placed || jsonb_build_object('revoking', coalesce(placed->>'revoking', state), 'revokedAt', now()::text)
     WHERE id = ${id}::uuid
       AND (state IN ('applied', 'failed', 'expired') OR (state = 'pending' AND claimed_at <= now() - make_interval(secs => ${STALE_CLAIM_SECONDS})))
    RETURNING ${columns()}`) as unknown as RowSql[]
  return rows[0] ? rowOf(rows[0]) : null
}

/** A revoke that did not go through: the row is what it was before, and free for the next run. */
export async function releaseRevoke(held: Held): Promise<void> {
  await getDb()`
    UPDATE member_invite
       SET state = placed->>'revoking', claimed_at = now() - make_interval(secs => ${STALE_CLAIM_SECONDS}), placed = placed - 'revoking' - 'revokedAt'
     WHERE id = ${held.id}::uuid AND claimed_at = ${held.claim}::text::timestamptz AND placed ? 'revoking'`
}

/** False when the row was taken by another run since: nothing was noted. */
export async function savePlaced(held: Held, placed: Placed): Promise<boolean> {
  const rows = (await getDb()`
    UPDATE member_invite SET placed = ${getDb().json(placed as never)}
     WHERE id = ${held.id}::uuid AND claimed_at = ${held.claim}::text::timestamptz RETURNING id`) as unknown as unknown[]
  return rows.length > 0
}

/** The mail went: the invitation is applied and its expiry counts from now. */
export async function markApplied(held: Held): Promise<void> {
  await getDb()`
    UPDATE member_invite SET state = 'applied', applied_at = now(), last_error_code = NULL, expires_at = now() + make_interval(secs => ${INVITE_LIFESPAN_SECONDS})
     WHERE id = ${held.id}::uuid AND claimed_at = ${held.claim}::text::timestamptz AND state = 'pending'`
}

export async function markFailed(held: Held, code: string): Promise<void> {
  await getDb()`
    UPDATE member_invite SET state = 'failed', last_error_code = ${code}
     WHERE id = ${held.id}::uuid AND claimed_at = ${held.claim}::text::timestamptz AND state = 'pending'`
}

/** True when this call revoked it: only the revoke that holds the row, from a state a revoke may leave. */
export async function markRevoked(held: Held): Promise<boolean> {
  const rows = (await getDb()`
    UPDATE member_invite SET state = 'revoked', placed = placed - 'revoking'
     WHERE id = ${held.id}::uuid AND claimed_at = ${held.claim}::text::timestamptz AND placed ? 'revoking' AND state IN ('pending', 'expired')
    RETURNING id`) as unknown as unknown[]
  return rows.length > 0
}

/** The account was found with a credential: the invitation stays `applied` and is no longer listed. */
export async function markAccepted(id: string): Promise<void> {
  await getDb()`UPDATE member_invite SET placed = placed || '{"accepted": true}'::jsonb WHERE id = ${id}::uuid AND state = 'applied'`
}

/** Is the latest invitation of the account one whose revoke switched the account off? */
export async function switchedOffByRevoke(kcUserId: string): Promise<boolean> {
  const rows = (await getDb()`
    SELECT state = 'revoked' AND coalesce(placed->>'disabled', '') = 'true' AS off FROM member_invite
     WHERE kc_user_id = ${kcUserId} ORDER BY invited_at DESC, id DESC LIMIT 1`) as unknown as { off: boolean }[]
  return rows[0]?.off === true
}

/**
 * The open invitations that are not known to be accepted; `units` null = every committee and the unplaced ones. Those that were not sent come first,
 * then those that were, each newest first.
 */
export async function listOpenInvites(units: readonly string[] | null, limit: number): Promise<InviteRow[]> {
  const rows = (await getDb()`
    SELECT ${columns()} FROM member_invite
     WHERE state = ANY(${[...OPEN_STATES]}::text[]) AND NOT placed ? 'accepted' AND (${units === null} OR unit_id = ANY(${[...(units ?? [])]}::uuid[]))
     ORDER BY (state = 'applied'), invited_at DESC, id LIMIT ${limit}`) as unknown as RowSql[]
  return rows.map(rowOf)
}
