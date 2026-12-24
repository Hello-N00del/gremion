import type { PageServerLoad } from './$types'
import { can } from '$lib/rights/can'
import { ACT_RIGHTS } from '$lib/server/members-admin/act-rights'
import type { AssignableRight } from '$lib/server/members-admin/assignable'
import type { OfficeOut } from '$lib/server/members-admin/offices'
import { managedUnits, readApi, signedIn } from '../roles/rights-load.server'
import { withHolders, type OfficeWithHolders } from './holders.server'

// The offices of one committee (`?unit=<id>`) with their holders, read through the rights API.
export const load: PageServerLoad = async ({ locals, url, fetch }) => {
  const user = await signedIn(locals)
  const { units } = await managedUnits(user, 'idt.role.manage')
  const selected = url.searchParams.get('unit') ?? units[0]?.id ?? null
  const base = { units, selected, offices: [] as OfficeWithHolders[], rights: [] as AssignableRight[], error: null as { message: string | null } | null, warnings: [] as { code: string; error?: string }[], ...({} as { mayCreate?: false; mayPickRights?: false }) }
  if (selected === null) return base

  const query = `?unitId=${encodeURIComponent(selected)}`
  const [offices, rights, mayCreate, mayPickRights] = await Promise.all([
    readApi<OfficeOut[]>(fetch, `/api/rights/offices${query}`),
    readApi<AssignableRight[]>(fetch, `/api/rights/assignable${query}`),
    can(user, ACT_RIGHTS.officeCreate, { unit: selected }),
    can(user, ACT_RIGHTS.officeBundle, { unit: selected }),
  ])
  if (!offices.ok || !rights.ok) return { ...base, error: { message: !offices.ok ? offices.message : !rights.ok ? rights.message : null } }
  // what the person may not do in this committee; an absent key: offered
  const limits: { mayCreate?: false; mayPickRights?: false } = { ...(mayCreate ? {} : { mayCreate: false }), ...(mayPickRights ? {} : { mayPickRights: false }) }
  const held = await withHolders(fetch, selected, offices.data)
  return { ...base, ...limits, offices: held.offices, rights: rights.data, warnings: [...offices.warnings, ...held.warnings] }
}
