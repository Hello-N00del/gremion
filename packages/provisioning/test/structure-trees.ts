// The good and bad trees of the structure rules (src/structure-rules.ts), as data: every place that carries the rules
// runs this one set. `problems` is the exact answer, in order; an empty list is an accepted tree. Made-up names only.
import type { StructureContext, StructureProblem } from '../src/structure-rules.ts'

export interface TreeCase {
  name: string
  tree: unknown
  /** the modules of the customer; both on unless said otherwise */
  modules?: Partial<Pick<StructureContext, 'messaging' | 'files'>>
  problems: StructureProblem[]
}

type Fields = Record<string, unknown>

const top = (over: Fields = {}): Fields => ({ name: 'Assembly', kind: 'council', parent: null, ...over })
const unit = (name: unknown, over: Fields = {}): Fields => ({ name, kind: 'committee', parent: 0, ...over })
const office = (over: Fields = {}): Fields => ({ unit: 0, title: 'Chair', by: 'election', ...over })
const tree = (units: unknown[] = [top()], offices: unknown[] = [], over: Fields = {}): Fields => ({ start: null, units, offices, ...over })

export const GOOD_TREES: TreeCase[] = [
  { name: 'one body and nothing else', tree: tree(), problems: [] },
  {
    name: 'three levels, every setting, offices of both sorts, one name and one title twice in different places',
    tree: tree(
      [
        top({ childTerm: 'Boards', room: true, folder: true, visibility: 'all_members', authority: 'deciding' }),
        unit('Finance', { visibility: 'committee_only', authority: 'advisory', kindLabel: 'Panel', childTerm: 'Teams', room: true, folder: true }),
        unit('Events'),
        unit('Audit', { parent: 1 }),
        unit('Audit', { parent: 2 }),
        unit('Choir', { kind: 'group', parent: 1 }),
      ],
      [office(), office({ unit: 1, title: 'Chair' }), office({ unit: 1, title: 'Deputy', by: 'appointment' })],
      { start: 'stura' },
    ),
    problems: [],
  },
  {
    name: 'a top name of 80 characters and another name and title of 120',
    tree: tree([top({ name: 'a'.repeat(80) }), unit('b'.repeat(120))], [office({ title: 'c'.repeat(120) })]),
    problems: [],
  },
  {
    name: 'extra spaces count as one, and a slash or a percent sign is fine where there is no folder',
    tree: tree([top(), unit('  Sport /   Culture 100%  ')]),
    problems: [],
  },
  { name: 'no room and no folder with both modules off', tree: tree(), modules: { messaging: false, files: false }, problems: [] },
]

export const BAD_TREES: TreeCase[] = [
  { name: 'nothing', tree: null, problems: [{ code: 'shape' }] },
  { name: 'a list instead of an object', tree: [], problems: [{ code: 'shape' }] },
  { name: 'a field nobody knows', tree: tree(undefined, [], { extra: 1 }), problems: [{ code: 'shape' }] },
  { name: 'units that are no list', tree: tree(undefined, [], { units: 'Assembly' }), problems: [{ code: 'shape' }] },
  { name: 'offices that are missing', tree: { start: null, units: [top()] }, problems: [{ code: 'shape' }] },
  { name: 'no starting point field', tree: { units: [top()], offices: [] }, problems: [{ code: 'start' }] },
  { name: 'a starting point that is no id', tree: tree(undefined, [], { start: '../stura' }), problems: [{ code: 'start' }] },
  { name: 'no unit at all', tree: tree([]), problems: [{ code: 'unit_count' }] },

  { name: 'a unit that is no object', tree: tree([top(), 'Finance']), problems: [{ code: 'shape', unit: 1 }] },
  { name: 'a unit with a field nobody knows', tree: tree([top(), unit('Finance', { description: 'x' })]), problems: [{ code: 'shape', unit: 1 }] },
  { name: 'a room that is no yes or no', tree: tree([top({ room: 'yes' })]), problems: [{ code: 'shape', unit: 0 }] },
  { name: 'an unknown visibility', tree: tree([top(), unit('Finance', { visibility: 'public' })]), problems: [{ code: 'shape', unit: 1 }] },
  { name: 'an unknown authority', tree: tree([top(), unit('Finance', { authority: 'final' })]), problems: [{ code: 'shape', unit: 1 }] },
  { name: 'a label that is no text', tree: tree([top(), unit('Finance', { kindLabel: 3 })]), problems: [{ code: 'shape', unit: 1 }] },
  { name: 'a name that is no text', tree: tree([top(), unit(7)]), problems: [{ code: 'shape', unit: 1 }] },

  { name: 'a top unit with a parent', tree: tree([top({ parent: 0 })]), problems: [{ code: 'top_unit', unit: 0 }] },
  { name: 'a top unit that is no council', tree: tree([top({ kind: 'group' })]), problems: [{ code: 'top_unit', unit: 0 }] },
  { name: 'a top unit only its own members see', tree: tree([top({ visibility: 'committee_only' })]), problems: [{ code: 'top_unit', unit: 0 }] },
  { name: 'a top unit with an own label', tree: tree([top({ kindLabel: 'Panel' })]), problems: [{ code: 'top_unit', unit: 0 }] },
  { name: 'a top unit that only advises', tree: tree([top({ authority: 'advisory' })]), problems: [{ code: 'top_unit', unit: 0 }] },

  { name: 'a second top unit', tree: tree([top(), unit('Board', { parent: null })]), problems: [{ code: 'parent', unit: 1 }] },
  { name: 'a parent that comes later', tree: tree([top(), unit('Finance', { parent: 2 }), unit('Events')]), problems: [{ code: 'parent', unit: 1 }] },
  { name: 'a unit that is its own parent', tree: tree([top(), unit('Finance', { parent: 1 })]), problems: [{ code: 'parent', unit: 1 }] },
  { name: 'a parent that is no position', tree: tree([top(), unit('Finance', { parent: 0.5 })]), problems: [{ code: 'parent', unit: 1 }] },

  { name: 'a blank name', tree: tree([top(), unit('   ')]), problems: [{ code: 'name_empty', unit: 1 }] },
  { name: 'a top name of 81 characters', tree: tree([top({ name: 'a'.repeat(81) })]), problems: [{ code: 'name_long', unit: 0 }] },
  { name: 'a name of 121 characters', tree: tree([top(), unit('b'.repeat(121))]), problems: [{ code: 'name_long', unit: 1 }] },
  { name: 'a control character in a name', tree: tree([top(), unit('Fin\u0007ance')]), problems: [{ code: 'name_chars', unit: 1 }] },
  { name: 'a direction override in a name', tree: tree([top(), unit('Fin\u202eance')]), problems: [{ code: 'name_chars', unit: 1 }] },
  { name: 'a name that begins with a dash', tree: tree([top({ name: '--x' })]), problems: [{ code: 'name_dash', unit: 0 }] },
  { name: 'a name that begins with a dash after spaces', tree: tree([top(), unit('  -Finance')]), problems: [{ code: 'name_dash', unit: 1 }] },
  { name: 'a slash in a name with a folder', tree: tree([top(), unit('a/b', { folder: true })]), problems: [{ code: 'name_folder', unit: 1 }] },
  { name: 'a backslash in a name with a folder', tree: tree([top(), unit('a\\b', { folder: true })]), problems: [{ code: 'name_folder', unit: 1 }] },
  { name: 'a percent sign in a name with a folder', tree: tree([top({ name: '100% Assembly', folder: true })]), problems: [{ code: 'name_folder', unit: 0 }] },
  { name: 'two siblings of one name', tree: tree([top(), unit('Finance  Board'), unit('finance board')]), problems: [{ code: 'name_twice', unit: 2 }] },
  { name: 'one name written composed and decomposed', tree: tree([top(), unit('B\u00fcro'), unit('Bu\u0308ro')]), problems: [{ code: 'name_twice', unit: 2 }] },

  { name: 'a kind nobody knows', tree: tree([top(), unit('Finance', { kind: 'office' }), unit('Audit', { parent: 1 })]), problems: [{ code: 'kind_unknown', unit: 1 }] },
  { name: 'a committee below a group', tree: tree([top(), unit('Choir', { kind: 'group' }), unit('Finance', { parent: 1 })]), problems: [{ code: 'kind_place', unit: 2 }] },
  { name: 'a council below the council', tree: tree([top(), unit('Second', { kind: 'council' })]), problems: [{ code: 'kind_place', unit: 1 }] },

  { name: 'a room without chat', tree: tree([top({ room: true })]), modules: { messaging: false }, problems: [{ code: 'room_without_chat', unit: 0 }] },
  { name: 'a folder without files', tree: tree([top({ folder: true })]), modules: { files: false }, problems: [{ code: 'folder_without_files', unit: 0 }] },

  { name: 'a label of 121 characters', tree: tree([top({ childTerm: 'x'.repeat(121) })]), problems: [{ code: 'label_long', unit: 0 }] },
  { name: 'a control character in a label', tree: tree([top(), unit('Finance', { kindLabel: 'Pa\u0000nel' })]), problems: [{ code: 'label_chars', unit: 1 }] },

  { name: 'an office that is no object', tree: tree(undefined, [null]), problems: [{ code: 'shape', office: 0 }] },
  { name: 'an office with a field nobody knows', tree: tree(undefined, [office({ holder: 'x' })]), problems: [{ code: 'shape', office: 0 }] },
  { name: 'an office that is neither elected nor appointed', tree: tree(undefined, [office({ by: 'lot' })]), problems: [{ code: 'shape', office: 0 }] },
  { name: 'an office of a unit that is not there', tree: tree(undefined, [office({ unit: 1 })]), problems: [{ code: 'office_unit', office: 0 }] },
  { name: 'a blank title', tree: tree(undefined, [office({ title: ' ' })]), problems: [{ code: 'title_empty', office: 0 }] },
  { name: 'a title of 121 characters', tree: tree(undefined, [office({ title: 'c'.repeat(121) })]), problems: [{ code: 'title_long', office: 0 }] },
  { name: 'a control character in a title', tree: tree(undefined, [office({ title: 'Ch\u009fair' })]), problems: [{ code: 'title_chars', office: 0 }] },
  { name: 'a title that begins with a dash', tree: tree(undefined, [office({ title: '-Chair' })]), problems: [{ code: 'title_dash', office: 0 }] },
  { name: 'two offices of one title', tree: tree(undefined, [office(), office({ title: ' CHAIR ', by: 'appointment' })]), problems: [{ code: 'title_twice', office: 1 }] },
  { name: 'an office of a group', tree: tree([top(), unit('Choir', { kind: 'group' })], [office({ unit: 1 })]), problems: [{ code: 'office_on_group', office: 0 }] },

  {
    name: 'every mistake is reported, not only the first',
    tree: tree([top(), unit('-a'), unit('b', { kind: 'office' })], [office({ unit: 9 })]),
    problems: [
      { code: 'name_dash', unit: 1 },
      { code: 'kind_unknown', unit: 2 },
      { code: 'office_unit', office: 0 },
    ],
  },
]
