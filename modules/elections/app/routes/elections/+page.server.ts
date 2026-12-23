import { error } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import { Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights'
import { HeliosClient, deriveLifecycle, type ElectionLifecycle } from '$lib/server/elections/helios-client'
import { ElectionDb, type CommitteeElection } from '$lib/server/elections/election-db'
import { retainedViewsForPage } from '$lib/server/module-karenz/retained/views'

export interface ElectionListRow {
  uuid: string
  name: string
  description: string
  votingStartsAt: string | null
  votingEndsAt: string | null
  numCastVotes: number
  lifecycle: ElectionLifecycle
  committeeId: string
  calendarLinked: boolean
}

export const load: PageServerLoad = async (event) => {
  const { locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || !(await checkRight(event, user, { right: 'elections.view', scope: 'customer', legacy: Role.Member, site: 'modules/elections/app/routes/elections/+page.server.ts#load:load:1', module: 'elections' }))) {
    error(403, 'Forbidden')
  }

  // the list of every committee's elections and the button for a new one: the right for the whole customer
  const isAdmin = await checkRight(event, user, { right: 'elections.manage', scope: 'customer', legacy: [Role.CouncilAdmin, Role.ITAdmin], site: 'modules/elections/app/routes/elections/+page.server.ts#load:load:2', module: 'elections' })

  // Module Karenz (Task 19): the sealed result copies of an earlier period, read-only, for the roles that may read
  // retained records. They survive the final deletion of the module's data, so a module switched on afresh shows them.
  // Started here so it runs beside the Helios reads; it never rejects (a failed read gives an empty list and a log line).
  const retainedRecords = retainedViewsForPage(locals.tenant, user.roles, 'elections')

  // Admins see all tracked elections; members see elections for org-units they belong to.
  // Membership (org_unit_members) is the source of truth — keycloak_group_id was dropped.
  let rows: readonly CommitteeElection[] = []
  try {
    rows = isAdmin
      ? await ElectionDb.findAll()
      : await ElectionDb.findVisibleToUser(user.id)
  } catch {
    // DB unavailable — render empty list
    rows = []
  }

  // Fetch Helios data for each tracked election in parallel; skip any that fail.
  const results = await Promise.allSettled(
    rows.map((row) => HeliosClient.getElection(row.helios_uuid)),
  )

  const elections: ElectionListRow[] = []
  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    if (r.status === 'fulfilled') {
      const e = r.value
      elections.push({
        uuid: e.uuid,
        name: e.name,
        description: e.description,
        votingStartsAt: e.voting_starts_at,
        votingEndsAt: e.voting_ends_at,
        numCastVotes: e.num_cast_votes,
        lifecycle: deriveLifecycle(e),
        committeeId: rows[i].org_unit_id,
        calendarLinked: rows[i].calendar_linked,
      })
    }
  }

  return { elections, isAdmin, retainedRecords: await retainedRecords }
}
