import { error, redirect } from '@sveltejs/kit'
import type { Actions, PageServerLoad } from './$types'
import { Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights'
import {
  HeliosClient,
  deriveLifecycle,
  type HeliosElection,
  type HeliosVoter,
} from '$lib/server/elections/helios-client'
import { ElectionDb } from '$lib/server/elections/election-db'
import { m } from '$lib/i18n/paraglide/messages.js'

export const load: PageServerLoad = async (event) => {
  const { params, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) error(403, m['elections.onlyCouncilAdminsMay']())

  const uuid = params.id
  // the row names the committee the right is asked in; a refused caller gets the 403 whether or not there is a row
  const row = await ElectionDb.findByHeliosUuid(uuid)
  if (!(await checkRight(event, user, { right: 'elections.manage', scope: { unit: row?.org_unit_id ?? '' }, legacy: [Role.CouncilAdmin, Role.ITAdmin], site: 'modules/elections/app/routes/elections/[id]/manage/+page.server.ts#load:load:1', module: 'elections' }))) {
    error(403, m['elections.onlyCouncilAdminsMay']())
  }
  if (!row) error(404, m['elections.electionNotFound']())

  let election: HeliosElection
  try {
    election = await HeliosClient.getElection(uuid)
  } catch {
    error(502, m['elections.heliosNotReachable']())
  }

  const lifecycle = deriveLifecycle(election)
  if (lifecycle !== 'draft') {
    redirect(302, `/elections/${uuid}`)
  }

  let voters: readonly HeliosVoter[] = []
  try {
    voters = await HeliosClient.listVoters(uuid)
  } catch {
    voters = []
  }

  return {
    election: {
      uuid: election.uuid,
      name: election.name,
      shortName: election.short_name,
      description: election.description,
      votingStartsAt: election.voting_starts_at,
      votingEndsAt: election.voting_ends_at,
    },
    voters,
    committeeId: row.org_unit_id,
  }
}

export const actions: Actions = {
  freeze: async (event) => {
    const { params, locals } = event
    const session = await locals.auth()
    const user = session?.user as SessionUser | undefined
    if (!user) error(403, 'Forbidden')

    const uuid = params.id
    // Only an election tracked for this customer (committee_elections) may be frozen, as the page loads check
    const row = await ElectionDb.findByHeliosUuid(uuid)
    if (!(await checkRight(event, user, { right: 'elections.manage', scope: { unit: row?.org_unit_id ?? '' }, legacy: [Role.CouncilAdmin, Role.ITAdmin], site: 'modules/elections/app/routes/elections/[id]/manage/+page.server.ts#action:freeze:1', module: 'elections' }))) {
      error(403, 'Forbidden')
    }
    if (!row) error(404, m['elections.electionNotFound']())

    try {
      await HeliosClient.freeze(uuid)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.includes('409')) {
        return { success: false, error: m['elections.electionHasAlreadyBeen']() }
      }
      return { success: false, error: m['elections.freezingFailedHeliosNot']() }
    }

    redirect(302, `/elections/${uuid}`)
  },
}
