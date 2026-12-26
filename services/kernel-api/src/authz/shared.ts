// services/kernel-api/src/authz/shared.ts -- the helpers the grant service (grants.ts), the role domain (roles.ts) and the roster
// operations (src/bodies) share. One copy of each, so the rules cannot drift apart:
//  - personBySub        the active person a verified token subject belongs to;
//  - requireStepUp      the fresh second-factor check (RFC 9470, stepup.ts) on already verified claims;
//  - dbRefusal*         a refusal of the database's own guards (check_violation, the stable token first in the message) as the
//                       typed error, never a 500;
//  - holdsRoleOpen      does a person hold a role through ANY open grant (active or scheduled, not expired) or through a tenure that
//                       confers it: the question the self-grant fence asks;
//  - holdsCapabilityAnywhere  does a person hold a right in some committee or body (tells unit_scope from forbidden).
import { GrantError, type GrantErrorCode } from './errors.ts'
import { checkRecentSignIn, checkStepUp } from './stepup.ts'
import type { Sql } from './tx.ts'

/** The sources whose grants the database writes from a roster row (migration 0008); they follow that row and emit no grant events. */
export const DERIVED_SOURCES: ReadonlySet<string> = new Set(['membership_default', 'seat_tenure'])

export const nowSecondsOf = (deps: { nowSeconds?: () => number } | undefined): number => (deps?.nowSeconds ?? (() => Math.floor(Date.now() / 1000)))()

/** The active person of this customer the verified token subject belongs to. */
export async function personBySub(tx: Sql, claims: Record<string, unknown>): Promise<string> {
  const sub = claims.sub
  if (typeof sub !== 'string' || !sub) throw new GrantError('forbidden', 'the token carries no subject')
  const rows = await tx<{ person_id: string }[]>`SELECT person_id::text FROM idt.person WHERE idp_subject = ${sub} AND account_state = 'active'`
  const p = rows[0]
  if (!p) throw new GrantError('forbidden', 'the token subject is not an active person of this customer')
  return p.person_id
}

/** TRD-090: a fresh second factor in the claims, or insufficient_user_authentication (401). */
export function requireStepUp(claims: Record<string, unknown>, nowSeconds: number): void {
  const v = checkStepUp(claims, nowSeconds)
  if (!v.ok) throw new GrantError('insufficient_user_authentication', `a fresh step-up is required (${v.reason})`)
}

/** A recent sign-in in the claims (a fresh level-2 step-up counts too), or sign_in_again (403). */
export function requireRecentSignIn(claims: Record<string, unknown>, nowSeconds: number): void {
  if (!checkRecentSignIn(claims, nowSeconds).ok) throw new GrantError('sign_in_again', 'sign in again before this is carried out')
}

/** The tokens the database guards raise (check_violation, token first in the message) and the typed error each one is. */
const DB_TOKENS: readonly (readonly [token: string, code: GrantErrorCode])[] = [
  ['statute_bound_refused', 'statute_bound_refused'],
  ['role_owner_scope', 'role_owner_scope'],
  ['seat_bundle_invalid', 'seat_bundle_invalid'],
  ['unit_member_role_invalid', 'unit_member_role_invalid'],
  ['last_council_admin', 'last_council_admin'],
  ['derived_grant_manual_revoke', 'derived_grant'],
]

/** The typed error of a database guard's refusal, or null when `e` is not one. */
export function dbRefusalToken(e: unknown): GrantError | null {
  const x = e as { code?: unknown; message?: unknown }
  if (x?.code !== '23514' || typeof x.message !== 'string') return null
  for (const [token, code] of DB_TOKENS) {
    if (new RegExp(`\\b${token}\\b`).test(x.message)) return new GrantError(code, x.message)
  }
  return null
}

/** A refusal of the database's own guards becomes the typed error (an unrecognised check violation: `constraint`); anything else passes through. */
export function dbRefusal(e: unknown): unknown {
  const token = dbRefusalToken(e)
  if (token) return token
  const x = e as { code?: unknown; message?: unknown }
  return x?.code === '23514' && typeof x.message === 'string' ? new GrantError('constraint', x.message) : e
}

/**
 * Does the person hold the role through ANY open grant (state active or scheduled, not expired: a grant that starts tomorrow counts) or
 * through a tenure that confers it (a seat whose bundle it is, the tenure not ended, however far in the future it starts)? Not a
 * question of "live right now": a person must not shape the bundle of an office or role they are about to take up.
 */
export async function holdsRoleOpen(tx: Sql, personId: string, roleKey: string): Promise<boolean> {
  const rows = await tx<{ held: boolean }[]>`
    SELECT (
      EXISTS (SELECT 1 FROM idt.authz_grant g
               WHERE g.subject_person_id = ${personId}::uuid AND g.grant_kind = 'role' AND g.role_key = ${roleKey}
                 AND g.state IN ('active', 'scheduled') AND (g.valid_until IS NULL OR g.valid_until > now()))
      OR EXISTS (SELECT 1 FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id
                  WHERE t.person_id = ${personId}::uuid AND s.conferred_role_key = ${roleKey}
                    AND (t.ended_on IS NULL OR t.ended_on >= current_date) AND (t.ended_at IS NULL OR t.ended_at > now()))
    ) AS held`
  return rows[0]?.held === true
}

/** Does the person hold the right through any live grant anywhere (a committee admin of another committee, a body admin of another body)? */
export async function holdsCapabilityAnywhere(tx: Sql, personId: string, capability: string): Promise<boolean> {
  const rows = await tx<{ n: number }[]>`
    SELECT count(*)::int AS n
      FROM idt.authz_grant g
      LEFT JOIN idt.role r ON r.role_key = g.role_key AND r.state = 'active'
     WHERE g.subject_person_id = ${personId}::uuid AND g.state IN ('active', 'scheduled') AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())
       AND ((g.grant_kind = 'capability' AND g.capability_key = ${capability})
         OR (g.grant_kind = 'role' AND r.role_key IS NOT NULL AND ${capability}::text = ANY (r.capability_keys)))`
  return (rows[0]?.n ?? 0) > 0
}
