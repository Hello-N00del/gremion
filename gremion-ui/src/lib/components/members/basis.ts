// What a change of a vote or an office is based on: an election, a decision or a paper record, with an optional reference and note. The kind is chosen on
// purpose (no default). A note holds no e-mail address: it is kept with the record of the change.
type BasisKind = 'election' | 'decision' | 'paper'

export interface BasisInput {
  kind: '' | BasisKind
  ref: string
  note: string
}

export const NOTE_MAX = 500
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ADDRESS = /[^\s@]+@[^\s@]+\.[^\s@]+/

export const emptyBasis = (): BasisInput => ({ kind: '', ref: '', note: '' })

export interface BasisRules {
  /** a kind has to be chosen */
  kind?: boolean
  /** a written reason has to be there */
  note?: boolean
}

export type BasisProblem = 'kind' | 'note' | 'long' | 'address' | 'ref'

/** Why the fields cannot be sent yet, or null. */
export function basisProblem(b: BasisInput, rules: BasisRules = {}): BasisProblem | null {
  const note = b.note.trim()
  if (note.length > NOTE_MAX) return 'long'
  if (ADDRESS.test(note)) return 'address'
  if (b.ref.trim() !== '' && !UUID.test(b.ref.trim())) return 'ref'
  if (rules.kind && b.kind === '') return 'kind'
  if (rules.note && note === '') return 'note'
  return null
}

export interface BasisBody {
  kind: BasisKind
  ref?: string
  note?: string
}

/** The `basis` of a request body, or null while no kind is chosen. */
export function basisBody(b: BasisInput): BasisBody | null {
  if (b.kind === '') return null
  const ref = b.ref.trim()
  const note = b.note.trim()
  return { kind: b.kind, ...(ref ? { ref } : {}), ...(note ? { note } : {}) }
}
