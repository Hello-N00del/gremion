import type { PageServerLoad } from './$types'
import { listOrgUnits } from '$lib/server/governance/org-units-db'
import { MAX_RESENDS, type PendingList } from '$lib/server/members-admin/invite'
import { inviteText } from '$lib/server/members-admin/invite-errors'
import { INVITE_LIFESPAN_SECONDS } from '$lib/server/members-admin/invite-store'
import { readApi } from '../roles/rights-load.server'
import { inviteGate } from '../invite/invite-gate.server'

// The open invitations the person may manage, read through the invite API. Names come from the directory at the time of the
// request; the committee name and the text of what failed are added here.
export const load: PageServerLoad = async ({ locals, fetch }) => {
  await inviteGate(locals, 'page:members/pending')
  const base = { maxResends: MAX_RESENDS, lifespanSeconds: INVITE_LIFESPAN_SECONDS }
  const list = await readApi<PendingList>(fetch, '/api/members/invite/pending')
  if (!list.ok) return { ...base, invites: [], directoryUnavailable: false, truncated: false, error: { message: list.message } }
  const units = new Map((await listOrgUnits()).map((u) => [u.id, u.name]))
  const invites = list.data.invites.map((i) => ({
    ...i,
    unitName: i.unitId === null ? null : (units.get(i.unitId) ?? null),
    errorText: i.lastErrorCode === null ? null : inviteText(i.lastErrorCode),
  }))
  return { ...base, invites, directoryUnavailable: list.data.directoryUnavailable, truncated: list.data.truncated, error: null }
}
