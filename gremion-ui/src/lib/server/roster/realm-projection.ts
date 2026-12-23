// The realm-role projection (user management, U7; plan "Keycloak projection"): the Keycloak realm roles of one person are made to follow
// the kernel model, so the old checks (which read the token's roles) keep deciding the same way while the roster lives in idt.
//
//   customer-scoped grants in the administration body   council_admin, it_admin, finance, auditor, vorstand -> the five admin realm roles
//   a live membership                                   -> the `member` realm role (helpers included: the old ladder gave imported advisory members the role)
//
// THE MANAGED SET is pinned in mapping.ts (MANAGED_REALM_ROLES): the projection never adds or removes a realm role outside it.
//
// SHADOW MODE (rights.mode.kernel = 'shadow', the default) ONLY ADDS `member` and never removes it: the legacy code never removed a realm role
// when someone was unplaced, so a removal would change an old-ladder decision the shadow log cannot see. Removal of `member` starts at the flip
// (mode `decide`). The admin roles follow their grants in both modes (a revoked grant removes the role and ends the person's sessions).
//
// An admin role that is projected adds the required action CONFIGURE_TOTP when the person has no second factor yet.
//
// A REMOVAL COMES FIRST, before anything is added or a missing realm role is reported: nothing that is wrong with another role keeps a revoked one in place.
//
// THE SESSIONS ARE ENDED BEFORE AND AFTER THE REMOVAL, each time with a few attempts. A token that still carries the removed role keeps deciding until it
// expires, and once the role is gone a later call sees nothing to remove, so a logout that only came afterwards and failed would never be made up for. With
// the logout first, a logout that keeps failing stops the call while the role is still there: the next call does all of it. The second logout covers a
// sign-in between the two steps; if only that one keeps failing, the error has a code of its own (`sessions_not_ended`) and the caller calls again with
// `endSessions: true`, which ends the sessions although there is nothing left to remove. Giving the role back instead would hand an admin role that was
// taken away to the person again until somebody retries.
//
// A Keycloak failure throws ProjectionError. The grant stays; the caller reports it (audit `admin.grant` result `projection_failed`)
// and the next call retries: the projection is idempotent.
import { getKeycloakAdminClientForCurrentTenant, type KeycloakAdminClient, type KcRole } from '$lib/server/keycloak-admin'
import { getRollout, type RightsMode } from '$lib/server/rollout'
import { kernelRead, type KernelReadOptions } from './kernel-read'
import { ADMINISTRATION_BODY_KIND, ADMIN_REALM_ROLES, MEMBER_REALM_ROLE, MANAGED_REALM_ROLES } from './mapping'

export type ProjectionKc = Pick<KeycloakAdminClient, 'listRealmRoles' | 'listUserRoles' | 'listDirectRealmRoles' | 'assignRoles' | 'removeRealmRoles' | 'addRequiredActions' | 'logoutUser' | 'hasOtpCredential'>

export class ProjectionError extends Error {
  override name = 'ProjectionError'
  constructor(
    /** `sessions_not_ended`: the role is removed and its logout failed for good: call again with `endSessions: true` */
    readonly code: 'keycloak_failed' | 'realm_role_missing' | 'sessions_not_ended',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
  }
}

export interface ProjectionDeps {
  kc?: ProjectionKc
  /** the rights mode of the kernel module; default: read from the rollout flag */
  mode?: RightsMode
  read?: KernelReadOptions
  /** end the person's sessions even when no role is removed: the call after a `sessions_not_ended` */
  endSessions?: boolean
  /** the wait between two attempts of the logout (default 250 ms) */
  retryDelayMs?: number
}

const LOGOUT_ATTEMPTS = 3

/** Ends every session of the person, with a few attempts; the last failure is thrown. */
async function endAllSessions(kc: ProjectionKc, subject: string, delayMs: number): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await kc.logoutUser(subject)
    } catch (err) {
      if (attempt >= LOGOUT_ATTEMPTS) throw err
      await new Promise((r) => setTimeout(r, delayMs))
    }
  }
}

export interface ProjectionResult {
  /** the person has no account to project onto (erased, or never signed in) */
  skipped: 'no_subject' | null
  added: string[]
  removed: string[]
  /** managed roles the person still holds through a group, a composite or a default role: not the projection's to take away */
  inheritedKept: string[]
  totpRequired: boolean
}

interface PersonRow {
  idp_subject: string | null
  account_state: string
  admin_roles: string[]
  placed: boolean
}

export async function projectRealmRoles(personId: string, deps: ProjectionDeps = {}): Promise<ProjectionResult> {
  const person = await kernelRead(async (tx) => {
    const rows = (await tx`
      SELECT p.idp_subject, p.account_state,
             coalesce((SELECT array_agg(DISTINCT g.role_key) FROM idt.authz_grant g JOIN idt.body b ON b.body_id = g.body_id AND b.kind_key = ${ADMINISTRATION_BODY_KIND}
                        WHERE g.subject_person_id = p.person_id AND g.grant_kind = 'role' AND g.resource_id IS NULL AND g.role_key = ANY(${ADMIN_REALM_ROLES.map((r) => r.roleKey)}::text[])
                          AND g.state IN ('scheduled', 'active') AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())), '{}') AS admin_roles,
             EXISTS (SELECT 1 FROM idt.membership m WHERE m.person_id = p.person_id AND idt.is_live(m.valid_from, m.valid_until, m.ended_at)) AS placed
        FROM idt.person p WHERE p.person_id = ${personId}`) as unknown as PersonRow[]
    return rows[0] ?? null
  }, deps.read)
  if (person === null || person.idp_subject === null) return { skipped: 'no_subject', added: [], removed: [], inheritedKept: [], totpRequired: false }

  const active = person.account_state === 'active'
  const wantAdmin = new Set(active ? ADMIN_REALM_ROLES.filter((r) => person.admin_roles.includes(r.roleKey)).map((r) => r.realmRole as string) : [])
  const wantMember = active && person.placed
  const mode = deps.mode ?? (await getRollout('rights.mode.kernel'))
  const kc = deps.kc ?? getKeycloakAdminClientForCurrentTenant()
  const subject = person.idp_subject

  try {
    const realm = new Map((await kc.listRealmRoles()).map((r) => [r.name, r] as const))
    // what the person HAS (direct, composite, group, default roles) decides whether a role is added; what is MAPPED directly decides what can be taken away
    const effective = new Set((await kc.listUserRoles(subject)).map((r) => r.name))
    const direct = new Set((await kc.listDirectRealmRoles(subject)).map((r) => r.name))

    const toAdd = [...wantAdmin, ...(wantMember ? [MEMBER_REALM_ROLE] : [])].filter((n) => !effective.has(n))
    const unwanted = (n: string) => (n === MEMBER_REALM_ROLE ? mode === 'decide' && !wantMember /* shadow never removes `member` */ : !wantAdmin.has(n))
    const toRemove = MANAGED_REALM_ROLES.filter((n) => direct.has(n) && unwanted(n))
    const inheritedKept = MANAGED_REALM_ROLES.filter((n) => effective.has(n) && !direct.has(n) && unwanted(n))

    const delayMs = deps.retryDelayMs ?? 250
    if (toRemove.length > 0) {
      await endAllSessions(kc, subject, delayMs)
      await kc.removeRealmRoles(subject, toRemove.map((n) => realm.get(n)).filter((r): r is KcRole => r !== undefined))
    }
    if (toRemove.length > 0 || deps.endSessions) {
      try {
        await endAllSessions(kc, subject, delayMs)
      } catch (cause) {
        throw new ProjectionError('sessions_not_ended', 'a realm role was removed and the sessions could not be ended', { cause })
      }
    }
    const missing = toAdd.filter((n) => !realm.has(n))
    if (missing.length > 0) throw new ProjectionError('realm_role_missing', `the realm has no role ${missing.join(', ')}`)
    if (toAdd.length > 0) await kc.assignRoles(subject, toAdd.map((n) => realm.get(n) as KcRole))
    let totpRequired = false
    if (wantAdmin.size > 0 && !(await kc.hasOtpCredential(subject))) {
      await kc.addRequiredActions(subject, ['CONFIGURE_TOTP'])
      totpRequired = true
    }
    return { skipped: null, added: toAdd, removed: toRemove, inheritedKept, totpRequired }
  } catch (err) {
    if (err instanceof ProjectionError) throw err
    throw new ProjectionError('keycloak_failed', 'the realm roles could not be projected into Keycloak', { cause: err })
  }
}
