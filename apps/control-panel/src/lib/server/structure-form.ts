// The section "Struktur" of the form for a new customer: the starting point, the indented list and one row of settings
// for each committee. The page holds no state of its own, so everything it draws is worked out here from what the form
// posts. "Liste übernehmen" creates nothing: it reads the list and draws the rows. The create sends the rows, and only
// those of the list as it was last taken over. What the request may hold is checked with the host's own rules
// (../structure-rules), so that a refusal is seen here before the request exists; the host checks again.
import { readList, withoutBullet, writeList, type ListProblem, type ListUnit } from '../structure-list'
import {
  checkStructure,
  DEFAULT_STRUCTURE_KINDS,
  MAX_STRUCTURE_OFFICES,
  MAX_STRUCTURE_UNITS,
  normalizeStructureName,
  structureNameKey,
  type Structure,
  type StructureKind,
  type StructureOffice,
  type StructureProblem,
  type StructureProblemCode,
  type StructureUnit,
} from '../structure-rules'
import { STARTING_POINTS } from './verticals'

/** No structure: the request is that of a customer with one body and nothing else. */
export const SINGLE = 'single'
const EMPTY = 'empty'
const LIKE = 'like:'

/** Who sees a committee that nobody has set yet. */
const NEW_COMMITTEE_VISIBILITY: StructureUnit['visibility'] = 'committee_only'

/** The top committee is always visible to all: the host takes nothing else. */
const newVisibility = (parent: number | null): StructureUnit['visibility'] => (parent === null ? 'all_members' : NEW_COMMITTEE_VISIBILITY)

export interface Modules {
  chat: boolean
  files: boolean
}

/** The tree of an earlier creation request, as that request carries it. */
export interface Prior {
  slug: string
  structure: unknown
}

/** The trees of earlier creation requests; null: they could not be read just now. */
export type Priors = readonly Prior[] | null

interface Row {
  name: string
  parent: number | null
  kind: string
  visibility: StructureUnit['visibility']
  room: boolean
  folder: boolean
  /** one office title a line */
  elected: string
  appointed: string
  advisory: boolean
  kindLabel: string
  childTerm: string
}

export interface StructureForm {
  start: string
  /** the text of the list field, as typed */
  list: string
  /** the list as a starting point last filled it in: only such a list, unchanged, is replaced by another one */
  template: string
  /** what the rows were taken with; null: nothing was taken over. `vertical`: whose kinds they were drawn with */
  taken: { start: string; chat: boolean; files: boolean; vertical?: string | null } | null
  rows: Row[]
}

/** A fault, at the field of the page it is mended in. */
export interface Issue {
  field: string
  text: string
}

/** What a starting point brings. */
interface Source {
  /** the vertical whose kinds apply; null for the default kinds */
  vertical: string | null
  kinds: ReadonlyArray<StructureKind>
  units: StructureUnit[]
  offices: StructureOffice[]
}

const kindsOf = (vertical: string | null): ReadonlyArray<StructureKind> | undefined =>
  vertical === null ? DEFAULT_STRUCTURE_KINDS : STARTING_POINTS.find((p) => p.id === vertical)?.kinds

/** The earlier tree as a source, or null where today's rules or verticals no longer take it. */
function priorSource(prior: Prior): Source | null {
  const vertical = (prior.structure as { start?: unknown } | null)?.start
  if (vertical !== null && typeof vertical !== 'string') return null
  const kinds = kindsOf(vertical)
  if (!kinds) return null
  const checked = checkStructure(prior.structure, { kinds, messaging: true, files: true })
  return checked.ok ? { vertical, kinds, units: checked.structure.units, offices: checked.structure.offices } : null
}

/** The customers whose tree can be a starting point. */
export const usablePriors = (priors: readonly Prior[]): string[] => priors.filter((p) => priorSource(p) !== null).map((p) => p.slug)

function sourceOf(start: string, priors: Priors): Source | null {
  if (start === SINGLE || start === EMPTY) return { vertical: null, kinds: DEFAULT_STRUCTURE_KINDS, units: [], offices: [] }
  if (start.startsWith(LIKE)) {
    const prior = priors?.find((p) => p.slug === start.slice(LIKE.length))
    return prior ? priorSource(prior) : null
  }
  const point = STARTING_POINTS.find((p) => p.id === start)
  if (!point) return null
  // who sees a committee is not taken from a vertical's file: it starts as every new committee does
  const units = point.units.map((u) => ({ ...u, visibility: newVisibility(u.parent) }))
  return { vertical: point.id, kinds: point.kinds, units, offices: point.offices }
}

const UNKNOWN_START: Issue = { field: 'structure-start', text: 'Diesen Ausgangspunkt gibt es nicht (mehr): bitte einen anderen wählen.' }
const UNREAD_START: Issue = {
  field: 'structure-start',
  text: 'Die früheren Anfragen können gerade nicht gelesen werden: bitte noch einmal versuchen (Details im Panel-Log). Die Eingaben stehen noch da.',
}

/** Whether what `start` brings cannot be told just now: an earlier customer's tree while those are unread. */
export const startUnread = (start: string, priors: Priors): boolean => priors === null && start.startsWith(LIKE)

/** Why `start` has no source. */
const startFault = (start: string, priors: Priors): Issue => (startUnread(start, priors) ? UNREAD_START : UNKNOWN_START)

// ── the posted form ───────────────────────────────────────────────────────

const str = (form: FormData, key: string): string => {
  const v = form.get(key)
  return typeof v === 'string' ? v : ''
}

/** The hidden field with the tree the rows were drawn from: names and places, not settings. */
function readTaken(json: string): { taken: NonNullable<StructureForm['taken']>; units: [string, number | null][] } | null {
  let v: { start?: unknown; chat?: unknown; files?: unknown; vertical?: unknown; units?: unknown } | null
  try {
    v = JSON.parse(json)
  } catch {
    return null
  }
  if (!v || typeof v.start !== 'string' || typeof v.chat !== 'boolean' || typeof v.files !== 'boolean') return null
  const vertical = typeof v.vertical === 'string' ? v.vertical : null
  if (!Array.isArray(v.units) || v.units.length > MAX_STRUCTURE_UNITS) return null
  const fits = v.units.every(
    (u, i) => Array.isArray(u) && typeof u[0] === 'string' && (i === 0 ? u[1] === null : Number.isInteger(u[1]) && u[1] >= 0 && u[1] < i),
  )
  return fits ? { taken: { start: v.start, chat: v.chat, files: v.files, vertical }, units: v.units as [string, number | null][] } : null
}

function takenField(form: StructureForm): string {
  return form.taken ? JSON.stringify({ ...form.taken, units: form.rows.map((r) => [r.name, r.parent]) }) : ''
}

export function readStructureForm(form: FormData): StructureForm {
  const taken = readTaken(str(form, 'taken'))
  const rows = (taken?.units ?? []).map(([name, parent], i): Row => {
    const field = (key: string): string => str(form, `u${i}_${key}`)
    const seen = field('visibility')
    return {
      name,
      parent,
      kind: i === 0 ? 'council' : field('kind'),
      visibility: i > 0 && (seen === 'all_members' || seen === 'committee_only') ? seen : newVisibility(parent),
      room: field('room') !== '',
      folder: field('folder') !== '',
      elected: field('elected'),
      appointed: field('appointed'),
      advisory: i > 0 && field('advisory') !== '',
      kindLabel: i > 0 ? field('kindLabel') : '',
      childTerm: field('childTerm'),
    }
  })
  // blank lines above the first name go: a browser drops a line break that begins a textarea, so the list would come back
  // shorter than the one whose lines were counted
  const list = str(form, 'list').replace(/^\s*[\r\n]/, '')
  return { start: str(form, 'start') || SINGLE, list, template: str(form, 'template'), taken: taken?.taken ?? null, rows }
}

// ── the kinds of a row ────────────────────────────────────────────────────

/** The kinds that may stand below `parentKind`, in the order of the catalogue. */
const below = (kinds: ReadonlyArray<StructureKind>, parentKind: string): StructureKind[] =>
  kinds.filter((k) => k.allowedParentKinds.includes(parentKind)).sort((a, b) => a.sortOrder - b.sortOrder)

/** The kind a row gets: the one it had if that still fits, else a committee, else the first that fits. */
function kindFor(kinds: ReadonlyArray<StructureKind>, parentKind: string, had: string | undefined): string {
  const allowed = below(kinds, parentKind).map((k) => k.key)
  if (had !== undefined && allowed.includes(had)) return had
  return allowed.includes('committee') ? 'committee' : (allowed[0] ?? 'committee')
}

/** The choices of the type field of row `i`. */
export function kindOptions(form: StructureForm, i: number, priors: Priors): { key: string; label: string }[] {
  // without its source (gone, or unread) the rows keep the kinds they were drawn with
  const kinds = sourceOf(form.start, priors)?.kinds ?? kindsOf(form.taken?.vertical ?? null) ?? DEFAULT_STRUCTURE_KINDS
  const row = form.rows[i]!
  if (row.parent === null) return [{ key: 'council', label: kinds.find((k) => k.key === 'council')?.label ?? 'council' }]
  const options = below(kinds, form.rows[row.parent]!.kind).map((k) => ({ key: k.key, label: k.label }))
  // the chosen one stays visible when it no longer fits, so that the field does not change on its own
  if (!options.some((o) => o.key === row.kind)) options.push({ key: row.kind, label: `${kinds.find((k) => k.key === row.kind)?.label ?? row.kind} (passt hier nicht)` })
  return options
}

// ── rows to request ───────────────────────────────────────────────────────

// a title keeps a number in front of it ("1. Vorsitz" is not "Vorsitz"): only a bullet is dropped
const titlesOf = (text: string): string[] => text.split(/\r\n|[\r\n]/).map((t) => withoutBullet(t.trim())).filter((t) => t !== '')

/** The offices of the rows, with the field each one was typed into. */
function officesOf(rows: readonly Row[]): (StructureOffice & { field: string })[] {
  return rows.flatMap((r, unit) => [
    ...titlesOf(r.elected).map((title) => ({ unit, title, by: 'election' as const, field: `u${unit}_elected` })),
    ...titlesOf(r.appointed).map((title) => ({ unit, title, by: 'appointment' as const, field: `u${unit}_appointed` })),
  ])
}

/** The structure as the rows say it, with rooms and folders only for the modules the customer gets. */
function structureOf(rows: readonly Row[], modules: Modules, vertical: string | null) {
  return {
    start: vertical,
    units: rows.map((r, i) => ({
      name: r.name,
      kind: r.kind,
      parent: r.parent,
      visibility: r.visibility,
      room: modules.chat && r.room,
      folder: modules.files && r.folder,
      childTerm: r.childTerm,
      kindLabel: i === 0 ? '' : r.kindLabel,
      authority: r.advisory ? 'advisory' : 'deciding',
    })),
    offices: officesOf(rows).map(({ unit, title, by }) => ({ unit, title, by })),
  }
}

/** Only what differs from what the host fills in: the database caps the size of a request. */
function compact(s: Structure) {
  return {
    start: s.start,
    units: s.units.map((u) => ({
      name: u.name,
      kind: u.kind,
      parent: u.parent,
      ...(u.visibility === 'committee_only' ? { visibility: u.visibility } : {}),
      ...(u.room ? { room: true } : {}),
      ...(u.folder ? { folder: true } : {}),
      ...(u.childTerm === null ? {} : { childTerm: u.childTerm }),
      ...(u.kindLabel === null ? {} : { kindLabel: u.kindLabel }),
      ...(u.authority === 'advisory' ? { authority: u.authority } : {}),
    })),
    offices: s.offices,
  }
}

// ── the messages ──────────────────────────────────────────────────────────

const LIST_FAULT: Record<ListProblem['code'], string> = {
  top_second: 'eine zweite oberste Zeile. Es gibt genau ein oberstes Gremium, alle anderen Zeilen stehen eingerückt darunter.',
  jump: 'zwei Ebenen auf einmal eingerückt. Eine Zeile steht höchstens eine Ebene tiefer als die darüber.',
  indent: 'die Einrückung passt zu keiner Ebene. Bitte überall gleich weit einrücken.',
}

const UNREADABLE = 'Die Zeilen konnten nicht gelesen werden: bitte „Liste übernehmen“ drücken.'

/** What a rule's refusal says; `unit` is the row it concerns, `title` the office. */
const RULE: Record<StructureProblemCode, (at: { rows: readonly Row[]; unit: number; title: string; kinds: ReadonlyArray<StructureKind> }) => string> = {
  shape: () => UNREADABLE,
  start: () => UNKNOWN_START.text,
  parent: () => UNREADABLE,
  top_unit: () => UNREADABLE,
  office_unit: () => UNREADABLE,
  unit_count: ({ rows }) => `Zu viele Gremien: ${rows.length} Gremien, höchstens ${MAX_STRUCTURE_UNITS}. Weitere später in der App anlegen.`,
  office_count: ({ rows }) => `Zu viele Ämter: ${officesOf(rows).length} Ämter, höchstens ${MAX_STRUCTURE_OFFICES}. Weitere später in der App anlegen.`,
  kind_unknown: () => 'diese Art gibt es bei diesem Ausgangspunkt nicht: bitte eine andere wählen.',
  kind_place: ({ rows, unit, kinds }) => {
    const parent = rows[rows[unit]!.parent!]!
    return below(kinds, parent.kind).length === 0
      ? `unter „${parent.name}“ kann bei diesem Ausgangspunkt kein weiteres Gremium stehen.`
      : `diese Art kann nicht unter „${parent.name}“ stehen: bitte eine andere wählen.`
  },
  name_empty: () => 'der Name fehlt.',
  name_long: ({ rows, unit }) => `der Name ist zu lang: ${normalizeStructureName(rows[unit]!.name).length} Zeichen, höchstens ${unit === 0 ? 80 : 120}.`,
  name_chars: () => 'der Name enthält Zeichen, die nicht erlaubt sind (zum Beispiel Steuerzeichen).',
  name_dash: () => 'ein Name darf nicht mit einem Bindestrich beginnen.',
  name_folder: () => 'mit einem Dateiordner darf der Name weder % noch / noch \\ enthalten: umbenennen oder „Dateiordner“ abwählen.',
  name_twice: () => 'der Name steht schon einmal unter demselben Gremium.',
  label_long: () => 'eine Bezeichnung ist zu lang (höchstens 120 Zeichen).',
  label_chars: () => 'eine Bezeichnung enthält Zeichen, die nicht erlaubt sind.',
  room_without_chat: () => 'ein Chat-Raum braucht das Modul Chat.',
  folder_without_files: () => 'ein Dateiordner braucht das Modul Dateien.',
  office_on_group: () => 'eine Gruppe hat keine Ämter: Amt streichen oder eine andere Art wählen.',
  title_empty: () => 'der Titel fehlt.',
  title_long: ({ title }) => `der Titel ist zu lang: ${normalizeStructureName(title).length} Zeichen, höchstens 120.`,
  title_chars: () => 'der Titel enthält Zeichen, die nicht erlaubt sind.',
  title_dash: () => 'ein Titel darf nicht mit einem Bindestrich beginnen.',
  title_twice: () => 'dieses Amt steht bei diesem Gremium zweimal.',
}

const listIssue = (text: string): Issue => ({ field: 'structure-list', text })

/** Whether the rules refuse this text as a label with `code`; their refusal names the committee, not which label. */
function refusedLabel(label: string, code: StructureProblemCode): boolean {
  const alone = { start: null, units: [{ name: 'x', kind: 'council', parent: null, childTerm: label }], offices: [] }
  const checked = checkStructure(alone, { kinds: DEFAULT_STRUCTURE_KINDS, messaging: false, files: false })
  return !checked.ok && checked.problems.some((p) => p.code === code)
}

/** A rule's problem in the operator's words, at the fields it is mended in. `lines`: the line of each row. */
function ruleIssue(p: StructureProblem, rows: readonly Row[], lines: readonly number[], kinds: ReadonlyArray<StructureKind>): Issue[] {
  const office = p.office === undefined ? undefined : officesOf(rows)[p.office]
  const unit = office?.unit ?? p.unit
  const title = office?.title ?? ''
  const text = RULE[p.code]({ rows, unit: unit ?? 0, title, kinds })
  if (unit === undefined) return [listIssue(text)]
  const where = `Zeile ${lines[unit]}${rows[unit]!.name === '' ? '' : ` („${rows[unit]!.name}“)`}${office ? `, Amt „${title}“` : ''}: ${text}`
  if (office) return [{ field: office.field, text: where }]
  if (p.code === 'kind_place' || p.code === 'kind_unknown') return [{ field: `u${unit}_kind`, text: where }]
  if (p.code === 'label_long' || p.code === 'label_chars') {
    const refused = (['childTerm', 'kindLabel'] as const).filter((key) => refusedLabel(rows[unit]![key], p.code))
    // a problem is never left without a message: a refusal nobody sees would not stop the create
    return (refused.length ? refused : (['childTerm'] as const)).map((key) => ({ field: `u${unit}_${key}`, text: where }))
  }
  return [listIssue(where)]
}

function check(rows: readonly Row[], modules: Modules, source: Source, lines: readonly number[]) {
  const checked = checkStructure(structureOf(rows, modules, source.vertical), { kinds: source.kinds, messaging: modules.chat, files: modules.files })
  if (checked.ok) return { structure: checked.structure, issues: [] }
  // two labels refused for one reason are two problems that name the same fields: each message is said once
  const issues = checked.problems.flatMap((p) => ruleIssue(p, rows, lines, source.kinds))
  return { structure: null, issues: [...new Map(issues.map((i) => [`${i.field} ${i.text}`, i])).values()] }
}

/** The faults of the list itself, or its units. */
function read(list: string): { units: ListUnit[]; issues: Issue[] } {
  const { units, problems } = readList(list)
  const issues = problems.slice(0, 10).map((p) => listIssue(`Zeile ${p.line}: ${LIST_FAULT[p.code]}`))
  if (units.length > MAX_STRUCTURE_UNITS) issues.push(listIssue(`Zu viele Gremien: ${units.length} Gremien, höchstens ${MAX_STRUCTURE_UNITS}. Weitere später in der App anlegen.`))
  return { units, issues }
}

// ── "Liste übernehmen" ────────────────────────────────────────────────────

/** Where each committee stands: the names on the way down from the top, which counts as one place under any name. */
function places(units: ReadonlyArray<{ name: string; parent: number | null }>): string[] {
  const out: string[] = []
  const seen = new Map<string, number>()
  for (const u of units) {
    const place = u.parent === null ? '' : `${out[u.parent]}\n${structureNameKey(u.name)}`
    const n = seen.get(place) ?? 0
    seen.set(place, n + 1)
    out.push(n === 0 ? place : `${place}\n#${n}`)
  }
  return out
}

/** The rows a starting point brings. */
const sourceRows = (s: Source): Row[] =>
  s.units.map((u, i) => ({
    name: u.name,
    parent: u.parent,
    kind: u.kind,
    visibility: u.visibility,
    room: u.room,
    folder: u.folder,
    elected: s.offices.filter((o) => o.unit === i && o.by === 'election').map((o) => o.title).join('\n'),
    appointed: s.offices.filter((o) => o.unit === i && o.by === 'appointment').map((o) => o.title).join('\n'),
    advisory: u.authority === 'advisory',
    kindLabel: u.kindLabel ?? '',
    childTerm: u.childTerm ?? '',
  }))

/**
 * One row per unit of the list, with the settings `old` holds for the same name in the same place. `fresh`: the names of
 * those for which `old`, not being empty, holds none.
 */
function rowsFor(units: readonly ListUnit[], old: readonly Row[], kinds: ReadonlyArray<StructureKind>): { rows: Row[]; fresh: string[] } {
  const before = new Map(places(old).map((place, i) => [place, old[i]!]))
  const rows: Row[] = []
  const fresh: string[] = []
  places(units).forEach((place, i) => {
    const u = units[i]!
    // the top committee under another name is another committee; what stands below it has not moved
    const had = i === 0 && old[0] && structureNameKey(old[0].name) !== structureNameKey(u.name) ? undefined : before.get(place)
    if (!had && old.length > 0) fresh.push(u.name)
    rows.push({
      visibility: newVisibility(u.parent),
      room: true,
      folder: true,
      elected: '',
      appointed: '',
      advisory: false,
      kindLabel: '',
      childTerm: '',
      ...had,
      name: u.name,
      parent: u.parent,
      kind: u.parent === null ? 'council' : kindFor(kinds, rows[u.parent]!.kind, had?.kind),
    })
  })
  return { rows, fresh }
}

const sameText = (a: string, b: string): boolean => a.replace(/\r\n?/g, '\n').trim() === b.replace(/\r\n?/g, '\n').trim()

const NOTHING = 'Es wurde nichts angelegt.'

export interface Taken {
  form: StructureForm
  issues: Issue[]
  note: string
}

/**
 * "Liste übernehmen": the list as rows. A starting point fills an empty list, and replaces a list that an earlier one
 * filled and nobody changed; a typed list is never replaced. Where the list cannot be read, the rows stay as they were.
 */
export function takeOver(form: StructureForm, modules: Modules, priors: Priors): Taken {
  let start = form.start
  let source = sourceOf(start, priors)
  if (!source) return { form, issues: [startFault(start, priors)], note: NOTHING }
  const blank = form.list.trim() === ''
  const untouched = blank || (form.template !== '' && sameText(form.list, form.template))
  const another = form.taken?.start !== start
  if (start === SINGLE) {
    if (untouched) return { form: { start, list: '', template: '', taken: null, rows: [] }, issues: [], note: `Bei „Nur ein Gremium“ gibt es keine Liste. ${NOTHING}` }
    // somebody typed a list and took it over: that list is meant
    start = EMPTY
  }

  let { list, template } = form
  let old: readonly Row[] = form.rows
  if (blank || (another && untouched)) {
    list = writeList(source.units)
    template = list
    old = sourceRows(source)
  } else if (another) {
    template = ''
  }

  const parsed = read(list)
  if (parsed.issues.length > 0) return { form: { ...form, start, list, template }, issues: parsed.issues, note: NOTHING }
  const { rows, fresh } = rowsFor(parsed.units, old, source.kinds)
  const next: StructureForm = { start, list, template, taken: { start, ...modules, vertical: source.vertical }, rows }
  if (rows.length === 0) return { form: next, issues: [], note: `Die Liste ist leer: ein Gremium je Zeile eintragen und noch einmal übernehmen. ${NOTHING}` }
  const { issues } = check(rows, modules, source, parsed.units.map((u) => u.line))
  const afresh = fresh.length === 0 ? '' : ` Mit den Voreinstellungen beginnen (neu, umbenannt oder verschoben): ${fresh.map((n) => `„${n}“`).join(', ')}.`
  return { form: next, issues, note: `Liste übernommen: ${rows.length === 1 ? 'ein Gremium' : `${rows.length} Gremien`}.${afresh} ${NOTHING}` }
}

// ── one choice for all committees ─────────────────────────────────────────

/** "Alle Gremien öffentlich machen" and back: every row below the top one. Nothing is created, the list stays. */
export function chooseForAll(form: StructureForm, visibility: StructureUnit['visibility']): Taken {
  const rows = form.rows.map((r) => (r.parent === null ? r : { ...r, visibility }))
  const said =
    visibility === 'all_members'
      ? 'Alle Gremien stehen jetzt auf „Öffentlich“.'
      : 'Alle Gremien unter dem obersten stehen jetzt auf „Nicht öffentlich“; das oberste bleibt öffentlich.'
  return { form: { ...form, rows }, issues: [], note: `${said} ${NOTHING}` }
}

// ── "Mandant anlegen" ─────────────────────────────────────────────────────

const CHANGED =
  'Die Liste, der Ausgangspunkt oder die Auswahl von Chat oder Dateien wurde seit dem letzten Übernehmen geändert. Bitte „Liste übernehmen“ drücken, die Zeilen ansehen und dann anlegen.'

export type Wanted =
  | { ok: true; structure: Record<string, unknown> | null; top: string | null }
  | { ok: false; issues: Issue[] }

const sameName = (a: string, b: string): boolean => normalizeStructureName(a) === normalizeStructureName(b)

/** The `structure` of the create request (null: none), or why the form cannot be sent. */
export function structureForCreate(form: StructureForm, modules: Modules, priors: Priors): Wanted {
  if (form.start === SINGLE) {
    if (form.list.trim() === '') return { ok: true, structure: null, top: null }
    return { ok: false, issues: [listIssue('Oben ist „Nur ein Gremium“ gewählt, die Liste darunter würde nicht angelegt: einen anderen Ausgangspunkt wählen oder die Liste leeren.')] }
  }
  const source = sourceOf(form.start, priors)
  if (!source) return { ok: false, issues: [startFault(form.start, priors)] }
  const parsed = read(form.list)
  if (parsed.issues.length > 0) return { ok: false, issues: parsed.issues }
  const { taken, rows } = form
  const current =
    taken !== null &&
    taken.start === form.start &&
    taken.chat === modules.chat &&
    taken.files === modules.files &&
    rows.length === parsed.units.length &&
    parsed.units.every((u, i) => u.parent === rows[i]!.parent && sameName(u.name, rows[i]!.name))
  if (parsed.units.length === 0) {
    // only the empty list is filled by the operator; every other starting point fills it when it is taken over
    const text = form.start === EMPTY ? 'Die Liste ist leer: mindestens eine Zeile eintragen und übernehmen.' : 'Bitte zuerst „Liste übernehmen“ drücken: der Ausgangspunkt füllt dann die Liste.'
    return { ok: false, issues: [listIssue(text)] }
  }
  if (!current) return { ok: false, issues: [listIssue(CHANGED)] }
  const { structure, issues } = check(rows, modules, source, parsed.units.map((u) => u.line))
  if (!structure) return { ok: false, issues }
  return { ok: true, structure: compact(structure), top: structure.units[0]!.name }
}

// ── what the page draws ───────────────────────────────────────────────────

/** Everything the section "Struktur" shows. `chat` and `files`: which of the two boxes each row offers. */
export function structureView(form: StructureForm, modules: Modules, priors: Priors) {
  const depths: number[] = []
  const rows = form.rows.map((r, i) => {
    depths.push(r.parent === null ? 0 : depths[r.parent]! + 1)
    return { ...r, depth: depths[i]!, parentName: r.parent === null ? null : form.rows[r.parent]!.name, kinds: kindOptions(form, i, priors) }
  })
  return { start: form.start, list: form.list, template: form.template, taken: takenField(form), ...modules, rows }
}
