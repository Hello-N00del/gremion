// The realm-role projection as the provisioner's jobs run it (the member import and the roster adoption): the roster projection, followed up once when
// only the second logout failed (`sessions_not_ended`). The role is removed by then, so a later plain run would see nothing to do and end no session:
// the follow-up has to be made now, with `endSessions` (roster/realm-projection.ts).
import { ProjectionError, projectRealmRoles, type ProjectionDeps, type ProjectionResult } from '$lib/server/roster/realm-projection'

export async function projectWithFollowUp(personId: string, deps: ProjectionDeps): Promise<ProjectionResult> {
  try {
    return await projectRealmRoles(personId, deps)
  } catch (err) {
    if (!(err instanceof ProjectionError) || err.code !== 'sessions_not_ended') throw err
    return projectRealmRoles(personId, { ...deps, endSessions: true })
  }
}
