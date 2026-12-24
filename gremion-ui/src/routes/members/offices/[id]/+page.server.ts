import { error, redirect } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import { can } from '$lib/rights/can'
import { ACT_RIGHTS } from '$lib/server/members-admin/act-rights'
import type { AssignableRight } from '$lib/server/members-admin/assignable'
import type { OfficeOut } from '$lib/server/members-admin/offices'
import { readApi, signedIn } from '../../roles/rights-load.server'
import { withHolders } from '../holders.server'

// One office, found in the list the API answers for its committee (`?unit=<id>`). An id that is not in that list is not found.
export const load: PageServerLoad = async ({ locals, url, params, fetch }) => {
  const user = await signedIn(locals)
  const selected = url.searchParams.get('unit')
  if (!selected) throw redirect(303, '/members/offices')
  const query = `?unitId=${encodeURIComponent(selected)}`
  const [offices, rights] = await Promise.all([
    readApi<OfficeOut[]>(fetch, `/api/rights/offices${query}`),
    readApi<AssignableRight[]>(fetch, `/api/rights/assignable${query}`),
  ])
  if (!offices.ok || !rights.ok) {
    return { selected, office: null, rights: [] as AssignableRight[], warnings: [], error: { message: !offices.ok ? offices.message : !rights.ok ? rights.message : null } }
  }
  const found = offices.data.find((o) => o.id === params.id)
  if (!found) throw error(404, 'Not found')
  const [held, mayEditBasics, mayEditRights] = await Promise.all([
    withHolders(fetch, selected, [found]),
    can(user, ACT_RIGHTS.officeEdit, { unit: found.unitId }),
    can(user, ACT_RIGHTS.officeBundle, { unit: found.unitId }),
  ])
  // what the person may not change here; an absent key: offered
  const limits: { mayEditBasics?: false; mayEditRights?: false } = { ...(mayEditBasics ? {} : { mayEditBasics: false }), ...(mayEditRights ? {} : { mayEditRights: false }) }
  return { selected, office: held.offices[0]!, rights: rights.data, warnings: held.warnings, error: null, ...limits }
}
