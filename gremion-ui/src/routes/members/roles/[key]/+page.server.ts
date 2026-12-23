import { error, redirect } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import type { AssignableRight } from '$lib/server/members-admin/assignable'
import type { RoleOut } from '$lib/server/members-admin/roles'
import { readApi, signedIn } from '../rights-load.server'

// One role, found in the list the API answers for its committee (`?unit=<id>` or `customer`). A key that is not in that list
// is not found, whether it exists elsewhere or not.
export const load: PageServerLoad = async ({ locals, url, params, fetch }) => {
  await signedIn(locals)
  const selected = url.searchParams.get('unit')
  if (!selected) throw redirect(303, '/members/roles')
  const query = selected === 'customer' ? '' : `?unitId=${encodeURIComponent(selected)}`
  const [roles, rights] = await Promise.all([
    readApi<RoleOut[]>(fetch, `/api/rights/roles${query}`),
    readApi<AssignableRight[]>(fetch, `/api/rights/assignable${query}`),
  ])
  if (!roles.ok || !rights.ok) {
    return { selected, role: null, rights: [] as AssignableRight[], error: { message: !roles.ok ? roles.message : !rights.ok ? rights.message : null } }
  }
  const role = roles.data.find((r) => r.key === params.key)
  if (!role) throw error(404, 'Not found')
  return { selected, role, rights: rights.data, error: null }
}
