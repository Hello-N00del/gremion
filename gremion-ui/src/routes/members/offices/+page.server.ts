import type { PageServerLoad } from './$types'
import { can } from '$lib/rights/can'
import { ACT_RIGHTS } from '$lib/server/members-admin/act-rights'
import type { AssignableRight } from '$lib/server/members-admin/assignable'
import type { OfficeOut } from '$lib/server/members-admin/offices'
import { managedUnits, readApi, signedIn, type ManagedUnit } from '../roles/rights-load.server'
import { withHolders, type OfficeWithHolders } from './holders.server'

interface OfficesData {
  units: ManagedUnit[]
  selected: string | null
  offices: OfficeWithHolders[]
  rights: AssignableRight[]
  error: { message: string | null } | null
  warnings: { code: string; error?: string }[]
  /** what the person may not do in the chosen committee; an absent key: offered */
  mayCreate?: false
  mayPickRights?: false
}

// The offices of one committee (`?unit=<id>`) with their holders, read through the rights API.
export const load: PageServerLoad = async ({ locals, url, fetch }) => {
  const user = await signedIn(locals)
  const { units } = await managedUnits(user, 'idt.role.manage')
  const selected = url.searchParams.get('unit') ?? units[0]?.id ?? null
  const base: OfficesData = { units, selected, offices: [], rights: [], error: null, warnings: [] }
  if (selected === null) return base

  const query = `?unitId=${encodeURIComponent(selected)}`
  const [offices, rights, mayCreate, mayPickRights] = await Promise.all([
    readApi<OfficeOut[]>(fetch, `/api/rights/offices${query}`),
    readApi<AssignableRight[]>(fetch, `/api/rights/assignable${query}`),
    can(user, ACT_RIGHTS.officeCreate, { unit: selected }),
    can(user, ACT_RIGHTS.officeBundle, { unit: selected }),
  ])
  if (!offices.ok || !rights.ok) return { ...base, error: { message: !offices.ok ? offices.message : !rights.ok ? rights.message : null } }
  const limits: Pick<OfficesData, 'mayCreate' | 'mayPickRights'> = { ...(mayCreate ? {} : { mayCreate: false }), ...(mayPickRights ? {} : { mayPickRights: false }) }
  const held = await withHolders(fetch, selected, offices.data)
  return { ...base, ...limits, offices: held.offices, rights: rights.data, warnings: [...offices.warnings, ...held.warnings] }
}
