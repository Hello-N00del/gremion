// The realm-role projection as the provisioner's jobs run it (the member import and the roster adoption): the roster projection, followed up once when
// only the second logout failed (`sessions_not_ended`). The role is removed by then, so a later plain run would see nothing to do and end no session:
// the follow-up has to be made now, with `endSessions` (roster/realm-projection.ts). When the follow-up fails too, the logout is noted as owed in the
// audit trail, and the next run of the command ends the sessions of that person.
import { writeAuditEntry } from '$lib/server/audit-db'
import { getDb } from '$lib/server/db'
import { readAdministrationBodyId } from '$lib/rights/load'
import { NIL_UUID } from '$lib/server/roster/cutover'
import { kernelRead, type KernelReadOptions } from '$lib/server/roster/kernel-read'
import { ProjectionError, projectRealmRoles, type ProjectionDeps, type ProjectionResult } from '$lib/server/roster/realm-projection'

/** The audit actor of a run the provisioner starts: a service principal, never a person and never a made-up Keycloak id. */
export const PROVISIONER_ACTOR = 'provisioner-service'

const FIELD = 'realm.sessions'
const OWED = 'sessions_not_ended'

/** Overridable in tests: where an owed logout is noted and read back. */
export const sessionTrail: {
  /** the value of the latest entry about the sessions of this person, or null */
  latest(personId: string): Promise<string | null>
  record(personId: string, result: string, read?: KernelReadOptions): Promise<void>
} = {
  async latest(personId) {
    // the roster cutover notes a logout it could not carry out in the entry of its failed projection (roster/cutover.ts)
    const rows = await getDb()<{ new_value: string }[]>`
      SELECT new_value FROM audit_log
       WHERE (field = ${FIELD} AND new_value LIKE ${`%:${personId}:%`})
          OR (field = 'admin.grant' AND new_value LIKE ${`%:${personId}:projection_failed:${OWED}`})
       ORDER BY id DESC LIMIT 1`
    return rows[0]?.new_value ?? null
  },
  async record(personId, result, read) {
    const scope = (await kernelRead((tx) => readAdministrationBodyId(tx), read)) ?? NIL_UUID
    await writeAuditEntry({ userId: PROVISIONER_ACTOR, field: FIELD, oldValue: null, newValue: `${scope}:${personId}:${result}` })
  },
}

/** A trail that cannot be read is answered "owed": ending the sessions once too often costs a sign-in. */
async function logoutOwed(personId: string): Promise<boolean> {
  try {
    return (await sessionTrail.latest(personId))?.endsWith(`:${OWED}`) === true
  } catch {
    console.error('[projection] the audit trail could not be read (code audit_unreadable); the sessions are ended')
    return true
  }
}

async function note(personId: string, result: string, read: KernelReadOptions | undefined): Promise<void> {
  try {
    await sessionTrail.record(personId, result, read)
  } catch {
    console.error(`[projection] the audit entry ${FIELD} could not be written (code audit_failed, result ${result})`)
  }
}

export async function projectWithFollowUp(personId: string, deps: ProjectionDeps): Promise<ProjectionResult> {
  const owed = await logoutOwed(personId)
  let result: ProjectionResult
  try {
    result = await projectRealmRoles(personId, owed ? { ...deps, endSessions: true } : deps)
  } catch (err) {
    if (!(err instanceof ProjectionError) || err.code !== OWED) throw err
    try {
      result = await projectRealmRoles(personId, { ...deps, endSessions: true })
    } catch (again) {
      await note(personId, OWED, deps.read)
      throw again
    }
  }
  if (owed) await note(personId, 'sessions_ended', deps.read)
  return result
}
