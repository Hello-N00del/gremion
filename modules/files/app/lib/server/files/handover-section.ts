// 'files:handover-section': what the files module contributes to a handover. One item per unit of the handover
// that has a folder: the folder's ADDRESS in the files browser (/files/<unit id>), never a file and never its
// mount point. The mount point carries the customer's key and is not what a member sees or an address contains
// (unit-folders.ts), so only the address and the unit's plain name leave this file. Who may open the folder is
// decided where it always is, by Nextcloud, when the member follows the link.
//
// The folders are found the way the files module finds them (by the folder id the provisioning ledger stores),
// for the units in the request and no others. The shape for several units: one item each, each item's `detail`
// is its own address, and `link` is set only when exactly one folder was found. A ledger or Nextcloud that
// cannot answer rejects: the caller records the section as unavailable and never reads "no folder".
import type { HandoverSectionItem, HandoverSectionRequest, HandoverSectionResult } from '$lib/server/modules/runtime-registry'
import { capHandoverSection, emptyHandoverSection } from '$lib/server/modules/handover-section'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import { listUnitFolders } from './unit-folders'

/** Where a unit's folder opens in the files browser. */
const addressOf = (unitId: string): string => `/files/${unitId}`

export async function filesHandoverSection(req: HandoverSectionRequest): Promise<HandoverSectionResult[]> {
  const unitIds = [...new Set(req.orgUnitIds)]
  if (unitIds.length === 0) return [emptyHandoverSection('files', 'unit_folder')]

  // only a unit that keeps a Nextcloud folder has one (the same set the files sidebar lists)
  const units = (await Promise.all(unitIds.map((id) => getOrgUnit(id)))).filter(
    (u): u is NonNullable<typeof u> => u !== null && u.wants_nextcloud_folder,
  )
  const wanted = new Set(unitIds)
  const folders = (await listUnitFolders(units)).filter((f) => wanted.has(f.unitId))

  const items: HandoverSectionItem[] = folders.map((f) => ({
    id: f.unitId,
    title: f.name,
    detail: addressOf(f.unitId),
    dueDate: null,
    assignee: null,
  }))
  return [capHandoverSection('files', 'unit_folder', items, items.length === 1 ? addressOf(items[0]!.id) : null)]
}
