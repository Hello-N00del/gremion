import type { PageServerLoad } from './$types'
import type { AssignableRight } from '$lib/server/members-admin/assignable'
import type { RoleOut } from '$lib/server/members-admin/roles'
import { managedUnits, readApi, signedIn } from './rights-load.server'

// The roles of one committee (`?unit=<id>`), or of the whole organisation (`?unit=customer`), read through the rights API.
export const load: PageServerLoad = async ({ locals, url, fetch }) => {
  const user = await signedIn(locals)
  const { customerWide, units } = await managedUnits(user, 'idt.role.manage')
  const selected = url.searchParams.get('unit') ?? units[0]?.id ?? (customerWide ? 'customer' : null)
  const base = { units, customerWide, selected, roles: [] as RoleOut[], rights: [] as AssignableRight[], error: null as { message: string | null } | null, warnings: [] as { code: string; error?: string }[] }
  if (selected === null) return base

  const query = selected === 'customer' ? '' : `?unitId=${encodeURIComponent(selected)}`
  const [roles, rights] = await Promise.all([
    readApi<RoleOut[]>(fetch, `/api/rights/roles${query}`),
    readApi<AssignableRight[]>(fetch, `/api/rights/assignable${query}`),
  ])
  if (!roles.ok || !rights.ok) return { ...base, error: { message: !roles.ok ? roles.message : !rights.ok ? rights.message : null } }
  // without a committee the API answers the whole catalogue: the organisation's view holds the roles that belong to none
  const shown = selected === 'customer' ? roles.data.filter((r) => r.unitId === null) : roles.data
  return { ...base, roles: shown, rights: rights.data, warnings: roles.warnings }
}
