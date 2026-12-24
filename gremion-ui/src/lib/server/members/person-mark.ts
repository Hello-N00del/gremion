// Two people with the same name, told apart in the lists and pickers of the user management. When one answer holds two different accounts with the
// same name, both get a short mark: "Name (#K7QD)". The mark is made from the opaque account id alone, never from the user name or the address,
// so it says nothing about the person and is the same in every list.
//
// Call this AFTER the answer has been narrowed to what the viewer may see: a mark must not tell of a namesake who is not in it.
import { createHash } from 'node:crypto'

// no 0, 1, I, L or O: a mark is read out and typed by people
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'

export function personMark(subject: string, length = 4): string {
  const digest = createHash('sha256').update(`person-mark:${subject}`).digest()
  return `#${Array.from(digest.subarray(0, length), (b) => ALPHABET[b % ALPHABET.length]).join('')}`
}

export interface Named {
  /** the account id of the person; it goes into the mark and never into an answer */
  subject: string
  name: string
}

/** The same name to the eye: letters composed one way, one space between words, no difference of case. */
const sameName = (name: string): string => name.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()

/** subject -> mark, for the subjects whose name another subject of this list shares. */
export function namesakeMarks(entries: readonly Named[]): Map<string, string> {
  const byName = new Map<string, Set<string>>()
  for (const e of entries) {
    const name = sameName(e.name)
    if (name === '') continue
    byName.set(name, (byName.get(name) ?? new Set()).add(e.subject))
  }
  const marks = new Map<string, string>()
  for (const subjects of byName.values()) {
    if (subjects.size < 2) continue
    // two accounts of one name with one short mark: the group gets longer ones
    const length = new Set([...subjects].map((s) => personMark(s))).size === subjects.size ? 4 : 8
    for (const s of subjects) marks.set(s, personMark(s, length))
  }
  return marks
}

/** subject -> "Name (#MARK)", for the same subjects as namesakeMarks. */
export function markNamesakes(entries: readonly Named[]): Map<string, string> {
  const marks = namesakeMarks(entries)
  const out = new Map<string, string>()
  for (const e of entries) {
    const mark = marks.get(e.subject)
    if (mark !== undefined && !out.has(e.subject)) out.set(e.subject, `${e.name} (${mark})`)
  }
  return out
}
