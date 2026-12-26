// What /beschluesse shows of the register: what each resolution reads as, the search, the filters and the pages. Pure.
// The caller passes ONLY the rows the viewer may see (governance/visibility.ts): every count and every filter list here is
// made from them.
import { isUntalliedResolution } from '$lib/governance/resolution-vote-state'
import type { BeschlussRow } from './protocols-db'

/** 'untallied': nobody voted on it, so the stored result is not a decision. */
type ResolutionOutcome = BeschlussRow['result'] | 'untallied'

type ResolutionEntry = BeschlussRow & {
  /** The published number, else one made from the meeting year and the position in the minutes. */
  nr: string
  outcome: ResolutionOutcome
}

interface ResolutionFilters {
  q: string
  committee: string
  result: string
  year: string
  /** 'open': only resolutions with an open objection. Administrators only. */
  objections: '' | 'open'
}

const RESOLUTIONS_PER_PAGE = 50

function toEntry(row: BeschlussRow): ResolutionEntry {
  const untallied = isUntalliedResolution({
    result: row.result,
    required_majority: row.requiredMajority,
    adoption_mode: row.adoptionMode,
    votes_yes: row.votesYes,
    votes_no: row.votesNo,
    votes_abstain: row.votesAbstain,
  })
  return {
    ...row,
    nr: row.globalNr || `B-${row.meetingDate.slice(0, 4)}-${String(row.sequenceNr).padStart(3, '0')}`,
    outcome: untallied ? 'untallied' : row.result,
  }
}

// One form for both sides of a comparison: composed umlauts, no case.
const fold = (text: string): string => text.normalize('NFC').toLocaleLowerCase('de')

/** Every word of the search stands somewhere in the text, the number, the title of the minutes or the committee name. */
function matcher(q: string): (entry: ResolutionEntry) => boolean {
  const words = fold(q).split(/\s+/).filter(Boolean)
  return (entry) => {
    const text = fold([entry.text, entry.nr, entry.protocolTitle, entry.committeeName].join('\n'))
    return words.every((word) => text.includes(word))
  }
}

/** Open objections as the page shows them: on passed resolutions only. */
const openObjections = (e: ResolutionEntry): number => (e.result === 'passed' ? e.openChallengeCount : 0)

export function selectResolutions(rows: readonly BeschlussRow[], params: URLSearchParams, isAdmin: boolean) {
  const filters: ResolutionFilters = {
    q: (params.get('q') ?? '').trim(),
    committee: params.get('committee') ?? '',
    result: params.get('result') ?? '',
    year: params.get('year') ?? '',
    objections: isAdmin && params.get('objections') === 'open' ? 'open' : '',
  }
  const all = rows.map(toEntry)
  const matches = matcher(filters.q)
  const hits = all.filter(
    (e) =>
      (!filters.committee || e.committeeId === filters.committee) &&
      (!filters.result || e.outcome === filters.result) &&
      (!filters.year || e.meetingDate.startsWith(`${filters.year}-`)) &&
      (!filters.objections || openObjections(e) > 0) &&
      matches(e),
  )
  const pages = Math.max(1, Math.ceil(hits.length / RESOLUTIONS_PER_PAGE))
  const page = Math.min(pages, Math.max(1, Number.parseInt(params.get('page') ?? '', 10) || 1))
  const committees = [...new Map(all.map((e) => [e.committeeId, e.committeeName]))]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'))
  return {
    beschluesse: hits.slice((page - 1) * RESOLUTIONS_PER_PAGE, page * RESOLUTIONS_PER_PAGE),
    found: hits.length,
    available: all.length,
    page,
    pages,
    filters,
    // An objection can stand on a later page, so page 1 of several tells an administrator how many are open. 0: no
    // such line.
    objectionsNotice:
      isAdmin && !filters.objections && pages > 1 && page === 1 ? all.reduce((sum, e) => sum + openObjections(e), 0) : 0,
    committees,
    years: [...new Set(all.map((e) => e.meetingDate.slice(0, 4)))].sort().reverse(),
    hasUntallied: all.some((e) => e.outcome === 'untallied'),
  }
}
