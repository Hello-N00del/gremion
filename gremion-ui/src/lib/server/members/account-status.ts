// Enable and disable a member's account when the roster lives in the kernel model (user management, U15a). Server-only.
//
// THE ORDER IS THE POINT. What decides access is the kernel model (idt.person.account_state: floor rights only for anything but
// `active`) AND the account in Keycloak (a session, a token). Two stores cannot change in one transaction, so the steps run in an
// order in which every failure leaves the person WITHOUT access, never with more of it:
//
//   disable   1. setPersonState('disabled')   the very next can() of the person is the floor; direct grants are revoked
//             2. Keycloak: disable the account
//             3. Keycloak: end the sessions
//             4. projectRealmRoles           takes the realm roles of the grants away
//             Steps 2 to 4 are all tried even when one failed (a failed disable must not also skip the logout); the first failure is
//             reported by name. Step 1 is the only one that can be refused for a rule (the last council admin): then nothing else ran.
//   enable    1. setPersonState('active')    refuses an erased or unknown person (person_not_enableable)
//             2. projectRealmRoles           takes a STALE admin realm role away (an account that was disabled when the roster moved
//                                            still carries its admin role in Keycloak, and its admin grant is gone)
//             3. Keycloak: enable the account  only now, so a failed projection leaves the account disabled
//   ENABLE DOES NOT RESTORE GRANTS: setPersonState('disabled') revoked the direct grants (admin roles included) and 'active' does
//   not bring them back; rights from memberships and offices return, a re-enabled admin must be made admin again (named residual).
//
// Every step is repeatable: a second call of the same change runs the same steps again. No Keycloak id is returned to the caller.
import { RosterWriteError } from '$lib/server/roster/system-writer'
import { ADMIN_REALM_ROLES } from '$lib/server/roster/mapping'
import type { ProjectionResult } from '$lib/server/roster/realm-projection'
import { ProjectionError } from '$lib/server/roster/realm-projection'

type StatusStep = 'person_state' | 'keycloak' | 'logout' | 'projection'

export interface StatusKc {
  updateUser(id: string, data: { enabled: boolean }): Promise<void>
  logoutUser(id: string): Promise<void>
}

export interface StatusDeps {
  kc: StatusKc
  /** Writes idt.person.account_state in one transaction. Throws what the database throws, a RosterWriteError included. */
  setPersonState(personId: string, state: 'active' | 'disabled'): Promise<void>
  /** projectRealmRoles of the person (the realm of the current tenant). */
  project(personId: string, opts?: { endSessions?: boolean }): Promise<ProjectionResult>
  /** One line to the log per failed step: the step and the error class only, never a message (it may quote an address). */
  report?(line: string): void
}

export type StatusOutcome =
  | { ok: true }
  /** `partial`: an enable that stopped AFTER the person was made active in the roster: the account in Keycloak is still off */
  | { ok: false; status: 409 | 500 | 502; code: string; step: StatusStep; partial?: true }

const isLastCouncilAdmin = (err: unknown): boolean => err instanceof Error && err.message.includes('last_council_admin')

const ADMIN_REALM_NAMES: ReadonlySet<string> = new Set(ADMIN_REALM_ROLES.map((r) => r.realmRole))

const classOf = (err: unknown): string => (err instanceof Error ? err.name : 'error')

/** projectRealmRoles; a logout that did not finish (`sessions_not_ended`) is called once more with `endSessions: true`, and that code is reported when it still fails. */
async function projectOnce(deps: StatusDeps, personId: string): Promise<ProjectionResult> {
  try {
    return await deps.project(personId)
  } catch (err) {
    if (!(err instanceof ProjectionError) || err.code !== 'sessions_not_ended') throw err
    return deps.project(personId, { endSessions: true })
  }
}

const projectionCode = (err: unknown): string => (err instanceof ProjectionError ? err.code : 'projection_failed')

/**
 * An account the kernel model does not know (never placed, never an admin): it holds the floor only, so only the account changes. Two guards
 * stay, because nothing here can take a role away: an ENABLE is refused while the account still carries an admin realm role (the old checks
 * read the token, and the role would come back live), and a DISABLE reports a logout that failed like the main path does.
 */
export async function changeWithoutPerson(subject: string, enabled: boolean, kc: StatusKc & { listUserRoles(id: string): Promise<readonly { name: string }[]> }, report: (line: string) => void = (l) => console.error(l)): Promise<StatusOutcome> {
  if (enabled) {
    let held: readonly { name: string }[]
    try {
      held = await kc.listUserRoles(subject)
    } catch (err) {
      report(`[account-status] keycloak failed (${classOf(err)})`)
      return { ok: false, status: 502, code: 'keycloak_failed', step: 'keycloak' }
    }
    if (held.some((r) => ADMIN_REALM_NAMES.has(r.name))) return { ok: false, status: 409, code: 'admin_role_inherited', step: 'projection' }
    try {
      await kc.updateUser(subject, { enabled: true })
    } catch (err) {
      report(`[account-status] keycloak failed (${classOf(err)})`)
      return { ok: false, status: 502, code: 'keycloak_failed', step: 'keycloak' }
    }
    return { ok: true }
  }
  let failed: { code: string; step: StatusStep } | null = null
  try {
    await kc.updateUser(subject, { enabled: false })
  } catch (err) {
    report(`[account-status] keycloak failed (${classOf(err)})`)
    failed = { code: 'keycloak_failed', step: 'keycloak' }
  }
  try {
    await kc.logoutUser(subject)
  } catch (err) {
    report(`[account-status] logout failed (${classOf(err)})`)
    failed ??= { code: 'logout_failed', step: 'logout' }
  }
  const f = failed as { code: string; step: StatusStep } | null
  return f === null ? { ok: true } : { ok: false, status: 502, code: f.code, step: f.step }
}

export async function disableInKernel(personId: string, subject: string, deps: StatusDeps): Promise<StatusOutcome> {
  const report = (line: string): void => (deps.report ? deps.report(line) : console.error(line))
  try {
    await deps.setPersonState(personId, 'disabled')
  } catch (err) {
    // the guard of the database: nothing else happens, the answer is stable
    if (isLastCouncilAdmin(err)) return { ok: false, status: 409, code: 'last_council_admin', step: 'person_state' }
    report(`[account-status] setPersonState failed (${classOf(err)})`)
    return { ok: false, status: 500, code: 'person_state_failed', step: 'person_state' }
  }
  const failed: { code: string; step: StatusStep }[] = []
  const note = (code: string, step: StatusStep, err: unknown): void => {
    report(`[account-status] ${step} failed (${classOf(err)})`)
    failed.push({ code, step })
  }
  try {
    await deps.kc.updateUser(subject, { enabled: false })
  } catch (err) {
    note('keycloak_failed', 'keycloak', err)
  }
  try {
    await deps.kc.logoutUser(subject)
  } catch (err) {
    note('logout_failed', 'logout', err)
  }
  try {
    await projectOnce(deps, personId)
  } catch (err) {
    note(projectionCode(err), 'projection', err)
  }
  const first = failed[0]
  return first === undefined ? { ok: true } : { ok: false, status: 502, code: first.code, step: first.step }
}

export async function enableInKernel(personId: string, subject: string, deps: StatusDeps): Promise<StatusOutcome> {
  const report = (line: string): void => (deps.report ? deps.report(line) : console.error(line))
  try {
    await deps.setPersonState(personId, 'active')
  } catch (err) {
    if (err instanceof RosterWriteError && err.code === 'person_not_enableable') return { ok: false, status: 409, code: 'person_not_enableable', step: 'person_state' }
    report(`[account-status] setPersonState failed (${classOf(err)})`)
    return { ok: false, status: 500, code: 'person_state_failed', step: 'person_state' }
  }
  let projected: ProjectionResult
  try {
    projected = await projectOnce(deps, personId)
  } catch (err) {
    // the account stays disabled in Keycloak, and the answer says where it stopped
    report(`[account-status] projection failed (${classOf(err)})`)
    return { ok: false, status: 502, code: projectionCode(err), step: 'projection', partial: true }
  }
  // an admin role the person holds through a group or a composite role is not the projection's to take away: enabling would hand it back
  if (projected.inheritedKept.some((r) => ADMIN_REALM_NAMES.has(r))) return { ok: false, status: 409, code: 'admin_role_inherited', step: 'projection', partial: true }
  try {
    await deps.kc.updateUser(subject, { enabled: true })
  } catch (err) {
    report(`[account-status] keycloak failed (${classOf(err)})`)
    return { ok: false, status: 502, code: 'keycloak_failed', step: 'keycloak', partial: true }
  }
  return { ok: true }
}
