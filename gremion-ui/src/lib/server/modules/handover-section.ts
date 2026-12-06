// The shared half of every handover section provider: the same order and the same cap for all of them.
// Pure; no module internals.
import {
  HANDOVER_SECTION_ITEM_CAP,
  type HandoverSectionItem,
  type HandoverSectionResult,
} from './runtime-registry'

/** The section a module answers with when it has nothing for the given org units. */
export function emptyHandoverSection(
  moduleId: HandoverSectionResult['moduleId'],
  sectionType: string,
): HandoverSectionResult {
  return { moduleId, sectionType, items: [], totalCount: 0, truncated: false, link: null }
}

function compareItems(a: HandoverSectionItem, b: HandoverSectionItem): number {
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate === null) return 1
    if (b.dueDate === null) return -1
    return a.dueDate < b.dueDate ? -1 : 1
  }
  const byTitle = a.title.localeCompare(b.title, 'de')
  if (byTitle !== 0) return byTitle
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** A section from all of its items: ordered by due date (none last), then title, cut to the cap, the real count kept. */
export function capHandoverSection(
  moduleId: HandoverSectionResult['moduleId'],
  sectionType: string,
  all: readonly HandoverSectionItem[],
  link: string | null = null,
): HandoverSectionResult {
  const sorted = [...all].sort(compareItems)
  return {
    moduleId,
    sectionType,
    items: sorted.slice(0, HANDOVER_SECTION_ITEM_CAP),
    totalCount: sorted.length,
    truncated: sorted.length > HANDOVER_SECTION_ITEM_CAP,
    link,
  }
}
