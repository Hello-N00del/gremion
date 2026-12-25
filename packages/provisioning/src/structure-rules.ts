// packages/provisioning/src/structure-rules.ts -- the rules the structure of a new customer (its units and offices) must
// meet before anything is created from it. No dependencies: apps/control-panel is to carry an identical copy.
// The trees in test/structure-trees.ts say what is accepted and what is refused.
//
// The caller passes the kinds of the starting point the tree begins with (DEFAULT_STRUCTURE_KINDS where it brings none)
// and which of chat and files the customer has.

export const MAX_STRUCTURE_UNITS = 60
export const MAX_STRUCTURE_OFFICES = 60
/** The top unit's name is also the name of the customer's first body. */
const MAX_TOP_NAME = 80
/** Any other name, a title of an office, a label. */
const MAX_TEXT = 120

export interface StructureKind {
  key: string
  label: string
  childTerm: string | null
  allowedParentKinds: string[]
  canBeRoot: boolean
  rootMin: number
  rootMax: number | null
  sortOrder: number
}

/** The kinds every customer database starts with (its org_unit_kind catalogue); a test holds the two together. */
export const DEFAULT_STRUCTURE_KINDS: StructureKind[] = [
  { key: 'council', label: 'Gremium', childTerm: 'Referate', allowedParentKinds: [], canBeRoot: true, rootMin: 1, rootMax: 1, sortOrder: 0 },
  { key: 'committee', label: 'Referat', childTerm: 'Arbeitsgruppen', allowedParentKinds: ['council', 'committee'], canBeRoot: false, rootMin: 0, rootMax: 0, sortOrder: 1 },
  { key: 'group', label: 'Gruppe', childTerm: null, allowedParentKinds: ['council', 'committee', 'group'], canBeRoot: true, rootMin: 0, rootMax: null, sortOrder: 2 },
]

export interface StructureUnit {
  name: string
  kind: string
  /** position of the parent in `units`; null for the top unit, which is the first */
  parent: number | null
  visibility: 'all_members' | 'committee_only'
  room: boolean
  folder: boolean
  childTerm: string | null
  kindLabel: string | null
  authority: 'advisory' | 'deciding'
}

export interface StructureOffice {
  /** position of its unit in `units` */
  unit: number
  title: string
  by: 'election' | 'appointment'
}

export interface Structure {
  /** the vertical whose starting point the tree began with; null for none */
  start: string | null
  units: StructureUnit[]
  offices: StructureOffice[]
}

export interface StructureContext {
  kinds: ReadonlyArray<Pick<StructureKind, 'key' | 'allowedParentKinds'>>
  messaging: boolean
  files: boolean
}

export type StructureProblemCode =
  | 'shape' | 'start' | 'unit_count' | 'office_count'
  | 'top_unit' | 'parent' | 'kind_unknown' | 'kind_place'
  | 'name_empty' | 'name_long' | 'name_chars' | 'name_dash' | 'name_folder' | 'name_twice'
  | 'label_long' | 'label_chars' | 'room_without_chat' | 'folder_without_files'
  | 'office_unit' | 'office_on_group' | 'title_empty' | 'title_long' | 'title_chars' | 'title_dash' | 'title_twice'

/** `unit` / `office` are positions in the request. A problem never quotes a name. */
export interface StructureProblem {
  code: StructureProblemCode
  unit?: number
  office?: number
}

export type StructureCheck = { ok: true; structure: Structure } | { ok: false; problems: StructureProblem[] }

/** NFC, trimmed, inner whitespace collapsed: the form a name is kept in. */
export function normalizeStructureName(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, ' ').trim()
}

/** What makes two names the same: the form above, without regard to case. */
export function structureNameKey(raw: string): string {
  return normalizeStructureName(raw).toLowerCase()
}

// no C0/C1 control, DEL, line or paragraph separator, direction control or lone surrogate (printable-text.ts)
// oxlint-disable-next-line no-control-regex -- the pattern exists to REFUSE control characters
const PRINTABLE = /^(?:[^\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ud800-\udfff]|[\ud800-\udbff][\udc00-\udfff])+$/

/** The first thing wrong with a normalised name or title, or null. */
function textFault(text: string, max: number): 'empty' | 'long' | 'chars' | 'dash' | null {
  if (text === '') return 'empty'
  if (text.length > max) return 'long'
  if (!PRINTABLE.test(text)) return 'chars'
  return text.startsWith('-') ? 'dash' : null
}

function isRecord(v: unknown, keys: readonly string[]): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k))
}

const UNIT_KEYS = ['name', 'kind', 'parent', 'visibility', 'room', 'folder', 'childTerm', 'kindLabel', 'authority']
const OFFICE_KEYS = ['unit', 'title', 'by']

const optionalText = (v: unknown): v is string | null | undefined => v === undefined || v === null || typeof v === 'string'
const optionalFlag = (v: unknown): v is boolean | undefined => v === undefined || typeof v === 'boolean'

/** The unit with every setting filled in and every text normalised; null when a field has the wrong type. */
function readUnit(v: unknown): StructureUnit | null {
  if (!isRecord(v, UNIT_KEYS)) return null
  const { name, kind, parent, visibility = 'all_members', room, folder, childTerm, kindLabel, authority = 'deciding' } = v
  if (typeof name !== 'string' || typeof kind !== 'string' || !(parent === null || typeof parent === 'number')) return null
  if (visibility !== 'all_members' && visibility !== 'committee_only') return null
  if (authority !== 'advisory' && authority !== 'deciding') return null
  if (!optionalFlag(room) || !optionalFlag(folder) || !optionalText(childTerm) || !optionalText(kindLabel)) return null
  const label = (t: string | null | undefined): string | null => (t ? normalizeStructureName(t) || null : null)
  return {
    name: normalizeStructureName(name),
    kind,
    parent,
    visibility,
    room: room ?? false,
    folder: folder ?? false,
    childTerm: label(childTerm),
    kindLabel: label(kindLabel),
    authority,
  }
}

function readOffice(v: unknown): StructureOffice | null {
  if (!isRecord(v, OFFICE_KEYS)) return null
  const { unit, title, by } = v
  if (typeof unit !== 'number' || typeof title !== 'string' || (by !== 'election' && by !== 'appointment')) return null
  return { unit, title: normalizeStructureName(title), by }
}

const isPosition = (n: number, below: number): boolean => Number.isInteger(n) && n >= 0 && n < below

/** Every problem of a structure as a request carries it, or the structure in its normal form. */
export function checkStructure(value: unknown, context: StructureContext): StructureCheck {
  if (!isRecord(value, ['start', 'units', 'offices']) || !Array.isArray(value.units) || !Array.isArray(value.offices)) {
    return { ok: false, problems: [{ code: 'shape' }] }
  }
  const problems: StructureProblem[] = []
  const { start } = value
  if (start !== null && !(typeof start === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(start))) problems.push({ code: 'start' })
  if (value.units.length < 1 || value.units.length > MAX_STRUCTURE_UNITS) problems.push({ code: 'unit_count' })
  if (value.offices.length > MAX_STRUCTURE_OFFICES) problems.push({ code: 'office_count' })
  if (problems.some((p) => p.code !== 'start')) return { ok: false, problems }

  const kindOf = new Map(context.kinds.map((k) => [k.key, k]))
  const units = value.units.map(readUnit)
  const siblings = new Set<string>()
  units.forEach((u, i) => {
    const bad = (code: StructureProblemCode) => problems.push({ code, unit: i })
    if (!u) return bad('shape')
    const isTop = i === 0
    if (isTop) {
      // the seed fills in a room, a folder and the label for the units below; the rest of the top unit is fixed
      if (u.parent !== null || u.kind !== 'council' || u.visibility !== 'all_members' || u.kindLabel !== null || u.authority !== 'deciding') bad('top_unit')
    } else if (u.parent === null || !isPosition(u.parent, i)) {
      bad('parent')
    }
    const parent = isTop || u.parent === null || !isPosition(u.parent, i) ? null : units[u.parent]

    const kind = kindOf.get(u.kind)
    if (!kind) bad('kind_unknown')
    else if (parent && kindOf.has(parent.kind) && !kind.allowedParentKinds.includes(parent.kind)) bad('kind_place')

    const fault = textFault(u.name, isTop ? MAX_TOP_NAME : MAX_TEXT)
    if (fault) bad(`name_${fault}`)
    else if (u.folder && /[%/\\]/.test(u.name)) bad('name_folder')
    else if (parent) {
      const sibling = `${u.parent}/${structureNameKey(u.name)}`
      if (siblings.has(sibling)) bad('name_twice')
      siblings.add(sibling)
    }

    for (const label of [u.childTerm, u.kindLabel]) {
      if (label === null) continue
      if (label.length > MAX_TEXT) bad('label_long')
      else if (!PRINTABLE.test(label)) bad('label_chars')
    }
    if (u.room && !context.messaging) bad('room_without_chat')
    if (u.folder && !context.files) bad('folder_without_files')
  })

  const offices = value.offices.map(readOffice)
  const titles = new Set<string>()
  offices.forEach((o, i) => {
    const bad = (code: StructureProblemCode) => problems.push({ code, office: i })
    if (!o) return bad('shape')
    if (!isPosition(o.unit, units.length)) return bad('office_unit')
    const fault = textFault(o.title, MAX_TEXT)
    if (fault) return bad(`title_${fault}`)
    // a unit of the kind `group` holds no offices
    if (units[o.unit]?.kind === 'group') bad('office_on_group')
    const title = `${o.unit}/${structureNameKey(o.title)}`
    if (titles.has(title)) bad('title_twice')
    titles.add(title)
  })

  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, structure: { start: start as string | null, units: units as StructureUnit[], offices: offices as StructureOffice[] } }
}
