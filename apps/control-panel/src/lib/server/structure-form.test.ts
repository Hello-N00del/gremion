// The committees in the form for a new customer: taking the list over into one row per committee, and what the create
// sends. Made-up names only.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { kindOptions, readStructureForm, structureForCreate, takeOver, type Modules, type Prior, type StructureForm } from './structure-form'
import { STARTING_POINTS } from './verticals'

const ALL: Modules = { chat: true, files: true }
const NONE: Modules = { chat: false, files: false }
const BLANK: StructureForm = { start: 'single', list: '', template: '', taken: null, rows: [] }
const LIST = 'Assembly\n  Board\n    Audit\n  Events'

const take = (form: Partial<StructureForm>, modules: Modules = ALL, priors: Prior[] = []) => takeOver({ ...BLANK, ...form }, modules, priors)
const create = (form: StructureForm, modules: Modules = ALL, priors: Prior[] = []) => structureForCreate(form, modules, priors)
const names = (form: StructureForm) => form.rows.map((r) => [r.name, r.parent])
const texts = (r: { issues: { text: string }[] }) => r.issues.map((i) => i.text)
const sent = (form: StructureForm, modules: Modules = ALL, priors: Prior[] = []) => {
  const r = create(form, modules, priors)
  if (!r.ok) throw new Error(texts(r).join(' | '))
  return r.structure as { start: string | null; units: Record<string, unknown>[]; offices: Record<string, unknown>[] }
}

describe('the plain way: one body and nothing else', () => {
  it('sends no structure', () => {
    expect(create(BLANK)).toEqual({ ok: true, structure: null, top: null })
    expect(create({ ...BLANK, list: ' \r\n ' })).toEqual({ ok: true, structure: null, top: null })
  })
  it('refuses to create while a list lies in the field, so that it is never dropped', () => {
    const r = create({ ...BLANK, list: LIST })
    expect(r.ok).toBe(false)
    expect(r.ok ? [] : r.issues).toEqual([{ field: 'structure-list', text: expect.stringContaining('Nur ein Gremium') }])
  })
  it('taking a typed list over switches to "Leer"', () => {
    const r = take({ list: LIST })
    expect(r.form.start).toBe('empty')
    expect(names(r.form)).toEqual([['Assembly', null], ['Board', 0], ['Audit', 1], ['Events', 0]])
    expect(r.issues).toEqual([])
  })
  it('taking over with nothing typed draws nothing', () => {
    const r = take({})
    expect(r.form).toMatchObject({ start: 'single', list: '', rows: [], taken: null })
    expect(r.note).toContain('nichts angelegt')
  })
})

describe('a starting point', () => {
  it('fills the list and the rows from its vertical, and sends the vertical as start', () => {
    const r = take({ start: 'stura' })
    expect(r.form.list).toBe('Studierendenrat\n  Vorstand')
    expect(r.form.rows[1]).toMatchObject({ name: 'Vorstand', kind: 'committee', room: true, folder: true, elected: 'Vorsitz\nStellvertretung', appointed: '' })
    expect(sent(r.form)).toEqual({
      start: 'stura',
      units: [
        { name: 'Studierendenrat', kind: 'council', parent: null, room: true, folder: true, childTerm: 'Referate, Fachschaften & Initiativen' },
        { name: 'Vorstand', kind: 'committee', parent: 0, visibility: 'committee_only', room: true, folder: true, childTerm: 'Arbeitsgruppen', kindLabel: 'Vorstand' },
      ],
      offices: [
        { unit: 1, title: 'Vorsitz', by: 'election' },
        { unit: 1, title: 'Stellvertretung', by: 'election' },
      ],
    })
  })

  it('every vertical can be taken over and sent as it stands', () => {
    for (const p of STARTING_POINTS) {
      const r = take({ start: p.id })
      expect(r.issues, p.id).toEqual([])
      expect(sent(r.form).units.length, p.id).toBe(p.units.length)
    }
  })

  it('"Leer" gives an empty list, and the create asks for a line', () => {
    const r = take({ start: 'empty' })
    expect(r.form).toMatchObject({ list: '', rows: [] })
    const c = create(r.form)
    expect(c.ok ? [] : texts(c)[0]).toContain('leer')
  })

  it('replaces an untouched starting list by another one, and never a list that was typed in', () => {
    const stura = take({ start: 'stura' }).form
    expect(take({ ...stura, start: 'university' }).form.list).toBe('Senat')
    expect(take({ ...stura, list: stura.list.replace(/\n/g, '\r\n'), start: 'university' }).form.list).toBe('Senat')
    expect(take({ ...stura, start: 'empty' }).form).toMatchObject({ list: '', rows: [] })
    expect(take({ ...stura, start: 'single' }).form).toMatchObject({ list: '', rows: [], taken: null })
    const typed = { ...stura, list: 'Konvent\n  Finanzen' }
    const other = take({ ...typed, start: 'university' }).form
    expect(other.list).toBe('Konvent\n  Finanzen')
    expect(names(other)).toEqual([['Konvent', null], ['Finanzen', 0]])
  })

  it('a starting point nobody knows is refused and nothing changes', () => {
    const r = take({ start: 'like:nobody', list: LIST })
    expect(r.form.list).toBe(LIST)
    expect(r.form.rows).toEqual([])
    expect(texts(r)[0]).toContain('Ausgangspunkt')
  })

  it('takes the tree of an earlier customer with its settings and offices', () => {
    const prior: Prior = {
      slug: 'alt',
      structure: {
        start: 'municipal',
        units: [
          { name: 'Rat', kind: 'council', parent: null },
          { name: 'Bau', kind: 'committee', parent: 0, visibility: 'committee_only', folder: true, authority: 'advisory' },
          { name: 'Jugend', kind: 'committee', parent: 0, room: true },
        ],
        offices: [{ unit: 1, title: 'Leitung', by: 'appointment' }],
      },
    }
    const r = take({ start: 'like:alt' }, ALL, [prior])
    expect(r.form.list).toBe('Rat\n  Bau\n  Jugend')
    expect(r.form.rows[1]).toMatchObject({ visibility: 'committee_only', room: false, folder: true, advisory: true, appointed: 'Leitung' })
    // what the earlier customer had not is not added
    expect(sent(r.form, ALL, [prior])).toStrictEqual({
      start: 'municipal',
      units: [
        { name: 'Rat', kind: 'council', parent: null },
        { name: 'Bau', kind: 'committee', parent: 0, visibility: 'committee_only', folder: true, authority: 'advisory' },
        { name: 'Jugend', kind: 'committee', parent: 0, room: true },
      ],
      offices: [{ unit: 1, title: 'Leitung', by: 'appointment' }],
    })
  })
})

describe('a unit of an earlier tree that is no committee', () => {
  it('keeps its kind', () => {
    const units = [
      { name: 'Assembly', kind: 'council', parent: null },
      { name: 'Choir', kind: 'group', parent: 0 },
    ]
    const prior: Prior = { slug: 'old', structure: { start: null, units, offices: [] } }
    const r = take({ start: 'like:old' }, ALL, [prior])
    expect(sent(r.form, ALL, [prior]).units).toStrictEqual(units)
  })
})

describe('faults of the list, by line', () => {
  const list = (text: string) => take({ start: 'empty', list: text })
  it.each([
    ['a jump of two levels', 'A\n  B\n      C', 'Zeile 3: zwei Ebenen'],
    ['a second top line', 'A\n  B\nC', 'Zeile 3: eine zweite oberste Zeile'],
    ['an empty name', 'A\n  -', 'Zeile 2: der Name fehlt'],
    ['a double name under one parent', 'A\n  B\n\n  b', 'Zeile 4 („b“): der Name steht schon'],
    ['a name that begins with a dash', 'A\n  -B', 'Zeile 2 („-B“): ein Name darf nicht mit einem Bindestrich'],
    ['a top name over 80 characters', 'a'.repeat(81), 'höchstens 80'],
    ['another name over 120 characters', `A\n  ${'b'.repeat(121)}`, '121 Zeichen, höchstens 120'],
  ])('%s', (_name, text, message) => {
    const r = list(text)
    expect(texts(r).join(' | ')).toContain(message)
    expect(r.issues.every((i) => i.field === 'structure-list')).toBe(true)
    expect(r.form.list).toBe(text)
    expect(create(r.form).ok).toBe(false)
  })

  it('a list that cannot be read keeps the rows and their settings', () => {
    const first = list(LIST).form
    first.rows[1]!.elected = 'Chair'
    const broken = take({ ...first, list: 'Assembly\n      Board\n  Events' })
    expect(broken.form.rows).toEqual(first.rows)
    expect(broken.form.taken).toEqual(first.taken)
  })

  it('more than 60 committees are too many, and the message says how many', () => {
    const r = list(['A', ...Array.from({ length: 60 }, (_, i) => `  B${i}`)].join('\n'))
    expect(texts(r)[0]).toContain('61 Gremien, höchstens 60')
  })

  it('more than 60 offices are too many', () => {
    const form = list('A').form
    form.rows[0]!.elected = Array.from({ length: 61 }, (_, i) => `Office ${i}`).join('\n')
    const c = create(form)
    expect(c.ok ? [] : texts(c)[0]).toContain('61 Ämter, höchstens 60')
  })
})

describe('the rows', () => {
  const board = () => take({ start: 'empty', list: LIST }).form

  it('a typed line starts with a room and a folder, not public, deciding, without offices', () => {
    expect(board().rows[1]).toEqual({ name: 'Board', parent: 0, kind: 'committee', visibility: 'committee_only', room: true, folder: true, elected: '', appointed: '', advisory: false, kindLabel: '', childTerm: '' })
  })

  it('keeps the settings of a committee whose name and place are the same', () => {
    const form = board()
    Object.assign(form.rows[2]!, { visibility: 'committee_only', room: false, elected: 'Chair', advisory: true, kindLabel: 'Panel', childTerm: 'Teams' })
    const again = take({ ...form, list: 'Assembly\n  Youth\n  board\n    Audit\n  Events' }).form
    expect(again.rows[3]).toMatchObject({ name: 'Audit', parent: 2, visibility: 'committee_only', room: false, elected: 'Chair', advisory: true, kindLabel: 'Panel', childTerm: 'Teams' })
  })

  it('names in the note every committee whose settings start afresh, those below a renamed one included', () => {
    const first = take({ start: 'empty', list: 'Assembly\n  Staff\n    Audit\n  Events' }).form
    const renamed = take({ ...first, list: 'Assembly\n  Staff and Law\n    Audit\n  Events' }).note
    expect(renamed).toContain('Mit den Voreinstellungen beginnen (neu, umbenannt oder verschoben): „Staff and Law“, „Audit“.')
    const top = take({ ...first, list: 'Konvent\n  Staff\n    Audit\n  Events' }).note
    expect(top).toContain('(neu, umbenannt oder verschoben): „Konvent“.')
  })

  it('says nothing of default settings on the first take, or when every committee keeps its place', () => {
    const first = take({ start: 'empty', list: LIST })
    expect(first.note).not.toContain('Voreinstellungen')
    expect(take({ ...first.form, list: 'Assembly\n  Events\n  Board\n    Audit' }).note).not.toContain('Voreinstellungen')
    expect(take({ start: 'stura' }).note).not.toContain('Voreinstellungen')
  })

  it('a committee moved to another place starts afresh, a renamed top keeps the places below', () => {
    const form = board()
    form.rows[2]!.elected = 'Chair'
    form.rows[3]!.elected = 'Clerk'
    const moved = take({ ...form, list: 'Konvent\n  Board\n  Audit\n  Events' }).form
    expect(moved.rows.map((r) => r.elected)).toEqual(['', '', '', 'Clerk'])
  })

  it('a kind that the new list no longer allows is replaced', () => {
    const form = board()
    form.rows[2]!.kind = 'group'
    expect(take(form).form.rows[2]!.kind).toBe('group')
    form.rows[1]!.kind = 'group'
    expect(take(form).form.rows.map((r) => r.kind)).toEqual(['council', 'group', 'group', 'committee'])
  })

  it('offers only the kinds allowed below the parent, and shows a chosen one that no longer fits', () => {
    const form = board()
    expect(kindOptions(form, 1, []).map((k) => k.key)).toEqual(['committee', 'group'])
    form.rows[1]!.kind = 'group'
    expect(kindOptions(form, 2, [])).toEqual([
      { key: 'group', label: 'Gruppe' },
      { key: 'committee', label: 'Referat (passt hier nicht)' },
    ])
    const c = create(form)
    expect(c.ok ? [] : c.issues).toEqual([{ field: 'u2_kind', text: expect.stringContaining('Zeile 3 („Audit“)') }])
  })

  it('says that nothing can stand below a committee where the vertical has no kind for it', () => {
    const r = take({ start: 'municipal', list: 'Rat\n  Bau\n    Wege' })
    expect(texts(r)[0]).toContain('unter „Bau“ kann bei diesem Ausgangspunkt kein weiteres Gremium stehen')
  })

  // the host fills in what is left out (visible to all, deciding, no room, no folder, no label), so a setting that is
  // dropped on the way still makes a request the host takes: only the exact comparison notices it
  it('sends every setting of a row exactly as it was set', () => {
    const form = take({ start: 'empty', list: LIST }).form
    Object.assign(form.rows[0]!, { childTerm: 'Desks' })
    Object.assign(form.rows[1]!, { visibility: 'committee_only', advisory: true, folder: false, kindLabel: 'Panel', childTerm: 'Teams', elected: 'Chair', appointed: 'Clerk' })
    // the other rows say who sees them, so that the case does not hang on the default for new committees
    Object.assign(form.rows[2]!, { kind: 'group', room: false, visibility: 'all_members' })
    Object.assign(form.rows[3]!, { visibility: 'all_members' })
    expect(sent(form)).toStrictEqual({
      start: null,
      units: [
        { name: 'Assembly', kind: 'council', parent: null, room: true, folder: true, childTerm: 'Desks' },
        { name: 'Board', kind: 'committee', parent: 0, visibility: 'committee_only', room: true, childTerm: 'Teams', kindLabel: 'Panel', authority: 'advisory' },
        { name: 'Audit', kind: 'group', parent: 1, folder: true },
        { name: 'Events', kind: 'committee', parent: 0, room: true, folder: true },
      ],
      offices: [
        { unit: 1, title: 'Chair', by: 'election' },
        { unit: 1, title: 'Clerk', by: 'appointment' },
      ],
    })
  })

  it('sends rooms and folders only where Chat or Dateien is ticked, and keeps the choice meanwhile', () => {
    const form = take({ start: 'empty', list: LIST }, NONE).form
    expect(form.rows[1]).toMatchObject({ room: true, folder: true })
    expect(sent(form, NONE).units.every((u) => !('room' in u) && !('folder' in u))).toBe(true)
    const ticked = take(form, { chat: true, files: false }).form
    expect(sent(ticked, { chat: true, files: false }).units[1]).toMatchObject({ room: true })
    expect(sent(ticked, { chat: true, files: false }).units[1]).not.toHaveProperty('folder')
  })

  it('reads one office title per line and leaves the empty ones', () => {
    const form = board()
    form.rows[1]!.elected = ' Chair \r\n\r\n- Deputy\r\n'
    form.rows[1]!.appointed = 'Clerk'
    expect(sent(form).offices).toEqual([
      { unit: 1, title: 'Chair', by: 'election' },
      { unit: 1, title: 'Deputy', by: 'election' },
      { unit: 1, title: 'Clerk', by: 'appointment' },
    ])
  })

  it('removes from a title the characters nobody sees, as from a name', () => {
    const form = board()
    form.rows[1]!.elected = '\ufeff• Cha\u00adir\u200b\n\u200b\n\u2060Dep\u200cu\u200dty'
    expect(sent(form).offices.map((o) => o.title)).toEqual(['Chair', 'Deputy'])
    form.rows[1]!.elected = 'Chair\nCh\u200bair'
    const c = create(form)
    expect(c.ok ? [] : texts(c)).toEqual([expect.stringContaining('zweimal')])
  })

  it('keeps a number or a letter in front of a title as typed, and drops only a bullet', () => {
    const form = board()
    form.rows[1]!.elected = '1. Vorsitz\n2. Vorsitz\nA) Kasse'
    form.rows[1]!.appointed = '\u2022 Clerk\n* Scribe'
    expect(sent(form).offices.map((o) => o.title)).toEqual(['1. Vorsitz', '2. Vorsitz', 'A) Kasse', 'Clerk', 'Scribe'])
  })

  it('names the committee and the office when a title is refused', () => {
    const form = board()
    form.rows[1]!.elected = 'Chair\nchair'
    const c = create(form)
    expect(c.ok ? [] : c.issues).toEqual([{ field: 'u1_elected', text: expect.stringContaining('Zeile 2 („Board“), Amt „chair“') }])
  })

  const long = 'x'.repeat(121)
  it.each([
    ['the own name for the kind, too long', { kindLabel: long }, ['u1_kindLabel']],
    ['the own name for the kind, with a character that is not allowed', { kindLabel: 'Panel\u0007' }, ['u1_kindLabel']],
    ['the word for the committees below', { childTerm: long }, ['u1_childTerm']],
    ['both, for the same reason', { childTerm: long, kindLabel: long }, ['u1_childTerm', 'u1_kindLabel']],
    ['both, each for its own reason', { childTerm: 'Teams\u0007', kindLabel: long }, ['u1_childTerm', 'u1_kindLabel']],
  ])('says a refused label at its own field: %s', (_name, settings, fields) => {
    const form = board()
    Object.assign(form.rows[1]!, settings)
    const c = create(form)
    const issues = c.ok ? [] : c.issues
    expect([...new Set(issues.map((i) => i.field))].sort()).toEqual(fields)
    expect(new Set(issues.map((i) => `${i.field} ${i.text}`)).size).toBe(issues.length)
  })
})

describe('who sees a committee that nobody has set', () => {
  const below = (form: StructureForm) => sent(form).units.slice(1).map((u) => u.visibility)

  it('is not public for a pasted list, while the top committee stays public', () => {
    const form = take({ start: 'empty', list: LIST }).form
    expect(form.rows.map((r) => r.visibility)).toEqual(['all_members', 'committee_only', 'committee_only', 'committee_only'])
    expect(below(form)).toEqual(['committee_only', 'committee_only', 'committee_only'])
    expect(sent(form).units[0]).not.toHaveProperty('visibility')
  })

  it('is not public for the committees of any starting point', () => {
    let seen = 0
    for (const p of STARTING_POINTS) {
      const units = sent(take({ start: p.id }).form).units
      expect(units[0], p.id).not.toHaveProperty('visibility')
      for (const u of units.slice(1)) expect(u.visibility, `${p.id} ${String(u.name)}`).toBe('committee_only')
      seen += units.length - 1
    }
    expect(seen).toBeGreaterThan(0)
  })

  it('is not public for a committee that starts afresh after a rename, while a kept one stays as set', () => {
    const form = take({ start: 'empty', list: 'Assembly\n  Board\n  Events' }).form
    Object.assign(form.rows[1]!, { visibility: 'all_members' })
    Object.assign(form.rows[2]!, { visibility: 'all_members' })
    const again = take({ ...form, list: 'Assembly\n  Staff\n  Events' }).form
    expect(again.rows.map((r) => r.visibility)).toEqual(['all_members', 'committee_only', 'all_members'])
  })

  // the field is always drawn; a post that lacks it says nothing, so it opens nothing
  it('is not public when a post carries no choice for a row', () => {
    const form = new FormData()
    form.set('taken', JSON.stringify({ start: 'empty', chat: true, files: true, units: [['A', null], ['B', 0], ['C', 0]] }))
    form.set('u2_visibility', 'all_members')
    expect(readStructureForm(form).rows.map((r) => r.visibility)).toEqual(['all_members', 'committee_only', 'all_members'])
  })
})

describe('the create refuses while something changed since the list was taken over', () => {
  const taken = () => take({ start: 'empty', list: LIST }).form
  it('a starting point chosen and never taken over: the message asks for "Liste übernehmen", not for a line', () => {
    const c = create({ ...BLANK, start: 'stura' })
    expect(c.ok ? [] : texts(c)).toEqual([expect.stringContaining('Bitte zuerst „Liste übernehmen“ drücken')])
  })
  const cases: [string, () => StructureForm, Modules][] = [
    ['a list that was never taken over', () => ({ ...BLANK, start: 'empty', list: LIST }), ALL],
    ['another line', () => ({ ...taken(), list: `${LIST}\n  Sport` }), ALL],
    ['another name', () => ({ ...taken(), list: LIST.replace('Events', 'Sport') }), ALL],
    ['another place', () => ({ ...taken(), list: LIST.replace('  Events', '    Events') }), ALL],
    ['another starting point', () => ({ ...taken(), start: 'stura' }), ALL],
    ['Chat unticked', taken, { chat: false, files: true }],
    ['Dateien unticked', taken, { chat: true, files: false }],
  ]
  it.each(cases)('%s', (_name, form, modules) => {
    const c = create(form(), modules)
    expect(c.ok ? [] : texts(c)).toEqual([expect.stringContaining('seit dem letzten Übernehmen geändert')])
  })
  it('the same list written differently is the same list', () => {
    expect(create({ ...taken(), list: '- Assembly\r\n\tBoard\r\n\t\tAudit\r\n\tEvents\r\n' }).ok).toBe(true)
  })
})

describe('the posted form', () => {
  it('reads what the page posts, the list untrimmed', () => {
    const form = new FormData()
    const taken = take({ start: 'empty', list: 'A\n  B' }).form
    form.set('start', 'empty')
    form.set('list', '  A\r\n    B')
    form.set('template', '')
    form.set('taken', JSON.stringify({ ...taken.taken, units: [['A', null], ['B', 0]] }))
    form.set('u1_kind', 'group')
    form.set('u1_visibility', 'committee_only')
    form.set('u1_room', 'on')
    form.set('u1_elected', 'Chair')
    form.set('u1_advisory', 'on')
    const read = readStructureForm(form)
    expect(read.list).toBe('  A\r\n    B')
    expect(read.rows[1]).toEqual({ name: 'B', parent: 0, kind: 'group', visibility: 'committee_only', room: true, folder: false, elected: 'Chair', appointed: '', advisory: true, kindLabel: '', childTerm: '' })
  })
  it('a form without these fields, or with a broken one, is the plain way with no rows', () => {
    expect(readStructureForm(new FormData())).toEqual(BLANK)
    for (const taken of ['{', 'null', '{"units":7}', '{"start":"empty","chat":true,"files":true,"units":[["A",5]]}', '{"start":"empty","chat":true,"files":true,"units":[[1,null]]}']) {
      const form = new FormData()
      form.set('taken', taken)
      expect(readStructureForm(form), taken).toMatchObject({ taken: null, rows: [] })
    }
  })
})

describe('the modules that bring rooms and folders', () => {
  it('are the ones the vertical seed takes', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../../gremion-ui/src/lib/server/tenant/provisioner/seed-modules.ts'), 'utf8')
    expect(src).toContain("{ messaging: on.has('messaging'), files: on.has('files') }")
  })
})
