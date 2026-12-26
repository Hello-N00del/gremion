// The committees of a new customer as an indented text list: one name per line, indentation means "below". The list is
// typed or pasted from a mail, so tabs and spaces may be mixed, the indentation may have any constant width, and lines
// may carry the bullets or numbers of the list they were copied from. What a name may be is not judged here
// (structure-rules.ts does that).

export interface ListUnit {
  name: string
  /** position of the parent in `units`; null for the top unit, which is the first */
  parent: number | null
  /** the line in the text, counted from 1 with the empty ones */
  line: number
}

export interface ListProblem {
  code: 'top_second' | 'jump' | 'indent'
  line: number
}

const LINE_END = /\r\n|[\r\n\v\f\u2028\u2029]/
// zero-width characters, the byte order mark and the soft hyphen: a pasted text may carry them unseen
const INVISIBLE = /[\u00ad\u200b-\u200d\u2060\ufeff]/g
// a bullet: a typographic one, or one of a symbol font (word processors and PDFs bring those from the private use area);
// a lone "o" before white space; "Ø" or "ü" before a tab, as which two bullets of a word processor arrive; and any one
// punctuation mark or symbol before white space (-, *, +, #, § or ➢ ✓ ⁃ and the like), unless it is a quotation mark, an
// accent, a diaeresis, a circumflex, a prime or a bracket, which may begin a name
const BULLETS = String.raw`[•‣◦▪▫■□●○·–—\ue000-\uf8ff]|o(?=\s|$)|[Øü](?=\t)|(?![\p{Ps}\p{Pe}\p{Pi}\p{Pf}"'\x60\xb4\uff02\uff07\xa8^\u2032\u2033])[\p{P}\p{S}]\p{M}*(?=\s|$)`
// in a list, a number, a letter or a small roman number with "." or ")" and an outline number such as 1.2 are markers too
const NUMBERS = String.raw`\(?(?:\d{1,3}(?:\.\d{1,3})*|[a-zA-Z]|[ivxIVX]{2,6})[.)](?=\s|$)|\d{1,3}(?:\.\d{1,3})+(?=\s|$)`

const BULLET = new RegExp(`^(?:${BULLETS})\\s*`, 'u')
const MARKER = new RegExp(`^(?:${BULLETS}|${NUMBERS})\\s*`, 'u')

/** An office title: without unseen characters and without a bullet; a number or a letter in front of it stays. */
export const withoutBullet = (line: string): string => line.replace(INVISIBLE, '').trim().replace(BULLET, '').trim()

/** A line without the bullet or number it was copied with. */
const withoutMarker = (rest: string): string => rest.replace(MARKER, '').trim()

export function readList(text: string): { units: ListUnit[]; problems: ListProblem[] } {
  const lines = text.split(LINE_END).flatMap((raw, i) => {
    const s = raw.replace(INVISIBLE, '')
    const lead = /^\s*/.exec(s)![0]
    if (lead.length === s.length) return []
    const tabs = lead.split('\t').length - 1
    return [{ line: i + 1, tabs, spaces: lead.length - tabs, name: withoutMarker(s.slice(lead.length).trimEnd()) }]
  })
  const units: ListUnit[] = []
  const problems: ListProblem[] = []
  const top = lines[0]
  if (!top) return { units, problems }

  // one level is as wide as the narrowest indentation of spaces; a tab is one level
  const narrowest = (from: typeof lines): number => Math.min(...from.map((l) => l.spaces - top.spaces).filter((n) => n > 0))
  const pure = narrowest(lines.filter((l) => l.tabs === 0))
  const mixed = narrowest(lines)
  const step = Number.isFinite(pure) ? pure : Number.isFinite(mixed) ? mixed : 1
  const width = (l: (typeof lines)[number]): number => l.tabs * step + l.spaces

  const path: number[] = [] // the position of the latest unit of each level
  for (const l of lines) {
    let depth = 0
    if (units.length > 0) {
      const levels = (width(l) - width(top)) / step
      const deepest = path.length
      if (levels <= 0) problems.push({ code: 'top_second', line: l.line })
      else if (!Number.isInteger(levels)) problems.push({ code: 'indent', line: l.line })
      else if (levels > deepest) problems.push({ code: 'jump', line: l.line })
      depth = Math.min(Math.max(Math.floor(levels), 1), deepest)
    }
    path.length = depth
    units.push({ name: l.name, parent: depth === 0 ? null : path[depth - 1]!, line: l.line })
    path.push(units.length - 1)
  }
  return { units, problems }
}

/** The list of a tree, two spaces a level, each unit under its parent. */
export function writeList(units: ReadonlyArray<{ name: string; parent: number | null }>): string {
  const out: string[] = []
  const below = (parent: number | null, depth: number): void => {
    units.forEach((u, i) => {
      if (u.parent !== parent) return
      // a name that would be read as a marker gets a bullet of its own in front
      out.push(`${'  '.repeat(depth)}${withoutMarker(u.name) === u.name ? u.name : `- ${u.name}`}`)
      below(i, depth + 1)
    })
  }
  below(null, 0)
  return out.join('\n')
}
