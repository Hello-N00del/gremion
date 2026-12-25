// Whether a committee can be given its files folder, asked by the committee page (is the button there?) and by the route behind it
// (POST /members/committees/[id]/folder), so that both answer by one rule.
import { locateUnit } from '$lib/server/members-admin/scope'
import { moduleStateForCurrentTenant } from '$lib/server/module-gate'
import { errorToken } from '../roster/error-token'
import { rosterIsKernel } from './committee-route'
import { defaultAdapters } from './provisioning/orchestrator'
import { isUsable } from './provisioning/resource-state'
import type { Adapters, ResourceStatus, Subsystem } from './provisioning/types'

export type FilesService =
  | { readonly state: 'on'; readonly adapters: Adapters }
  /** the module is switched off, or nothing in this build talks to a file server */
  | { readonly state: 'off' }
  /** it cannot be told at the moment */
  | { readonly state: 'unreadable' }

export async function filesService(locals: object): Promise<FilesService> {
  const module = await moduleStateForCurrentTenant('files', locals)
  if (!module.served) return { state: module.reason === 'unavailable' ? 'unreadable' : 'off' }
  try {
    const adapters = defaultAdapters()
    return adapters.nextcloud ? { state: 'on', adapters } : { state: 'off' }
  } catch (err) {
    console.error(`[committee-folder] the file service could not be set up (code files_unreadable, ${errorToken(err)})`)
    return { state: 'unreadable' }
  }
}

/** Archived in the kernel roster (its row in the app can outlive that where a delete stopped half way). The app roster knows no archive. */
export async function isArchived(unitId: string): Promise<boolean> {
  return (await rosterIsKernel()) && (await locateUnit(unitId)).row?.state === 'archived'
}

/**
 * What the committee page offers for a committee without a usable folder, to a person who may manage its structure (`mayStructure`): `offer`, or
 * `pending` where a folder was asked for and is not finished (not made yet, or made and its access not complete: the route finishes that one, no
 * second folder). Undefined: nothing to offer. Something that cannot be read hides the button and never fails the page.
 */
export async function folderOffer(
  locals: object,
  unit: { readonly id: string; readonly wants_nextcloud_folder?: boolean },
  resources: ReadonlyArray<{ readonly subsystem: Subsystem; readonly external_id: string | null; readonly status: ResourceStatus; readonly last_error?: string | null }>,
  mayStructure: boolean,
): Promise<'offer' | 'pending' | undefined> {
  const folder = resources.find((r) => r.subsystem === 'nextcloud')
  const made = folder !== undefined && folder.external_id !== null
  if (!mayStructure || (made && isUsable(folder))) return undefined
  try {
    if ((await filesService(locals)).state !== 'on' || (await isArchived(unit.id))) return undefined
    return made || unit.wants_nextcloud_folder ? 'pending' : 'offer'
  } catch (err) {
    console.warn(`[committee-folder] whether a folder can be offered could not be read (code folder_offer_unreadable, ${errorToken(err)})`)
    return undefined
  }
}
