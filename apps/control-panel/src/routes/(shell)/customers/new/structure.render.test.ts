// "Neuer Mandant", section "Struktur": the server markup of the page. The values come from the real view of a taken
// list, so that the field names are the ones the action reads. Made-up names only.
import { render } from 'svelte/server'
import { describe, expect, it } from 'vitest'
import { structureView, takeOver, type Issue, type Modules, type StructureForm } from '$lib/server/structure-form'
import Page from './+page.svelte'

const STARTS = [
  { id: 'single', label: 'Nur ein Gremium (wie bisher)' },
  { id: 'empty', label: 'Leer' },
  { id: 'stura', label: 'Studierendenrat (stura)' },
]
const DATA = { key: '0192f0c4-0000-7000-8000-00000000000a', modules: [], starts: STARTS, expectedHost: null, disabled: null }
const BLANK: StructureForm = { start: 'single', list: '', template: '', taken: null, rows: [] }
const ALL: Modules = { chat: true, files: true }

function page(form: Partial<StructureForm>, modules: Modules = ALL, issues: Issue[] = [], errors: Record<string, string> = {}, edit?: (f: StructureForm) => void): string {
  const taken = takeOver({ ...BLANK, ...form }, modules, [])
  edit?.(taken.form)
  const answer = { disabled: null, errors, values: {}, key: DATA.key, structure: structureView(taken.form, modules, []), issues, note: taken.note }
  return render(Page, { props: { data: DATA, form: answer } as never }).body
}

const doc = (html: string): string => html.replace(/<!--[\s\S]*?-->/g, '')
const text = (html: string): string => doc(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const tags = (html: string, tag: string): string[] => doc(html).match(new RegExp(`<${tag}\\b[^>]*>`, 'g')) ?? []
const named = (html: string, name: string): string | undefined =>
  [...tags(html, 'input'), ...tags(html, 'select'), ...tags(html, 'textarea')].find((t) => t.includes(`name="${name}"`))

/** The values of the radio buttons of `name` that are drawn chosen. */
const picked = (html: string, name: string): string[] =>
  tags(html, 'input')
    .filter((t) => t.includes(`name="${name}"`) && /\schecked/.test(t))
    .map((t) => /value="([^"]*)"/.exec(t)![1]!)

describe('the buttons', () => {
  it('"Liste übernehmen" is the first submit button, so Enter presses it, and it needs no filled form', () => {
    const submits = tags(render(Page, { props: { data: DATA, form: undefined } as never }).body, 'button').filter((t) => t.includes('type="submit"'))
    expect(submits).toHaveLength(2)
    expect(submits[0]).toContain('name="intent"')
    expect(submits[0]).toContain('value="take"')
    expect(submits[0]).toContain('formnovalidate')
    expect(submits[1]).toContain('value="create"')
    // "Liste übernehmen" leaves #struktur in the address; a refused create must not land there
    expect(submits[1]).toContain('formaction="/customers/new"')
  })

  it('two buttons set all committees at once, after "Liste übernehmen" and without a filled form', () => {
    const html = doc(page({ start: 'stura' }))
    const submits = tags(html, 'button').filter((t) => t.includes('type="submit"'))
    expect(submits.map((t) => /value="([^"]+)"/.exec(t)?.[1])).toEqual(['take', 'all-public', 'all-closed', 'create'])
    for (const b of submits.slice(1, 3)) {
      expect(b).toContain('name="intent"')
      expect(b).toContain('formnovalidate')
      expect(b).toContain('formaction="#struktur"')
    }
    expect(html).toMatch(/>Alle Gremien öffentlich machen<\/button>/)
    expect(html).toMatch(/>Alle auf nicht öffentlich<\/button>/)
  })

  it('has no such buttons where there is only the top committee', () => {
    const submits = tags(page({ start: 'university' }), 'button').filter((t) => t.includes('type="submit"'))
    const values = submits.map((t) => /value="([^"]+)"/.exec(t)?.[1])
    expect(values).toEqual(['take', 'create'])
  })

  // the page keeps nothing: what is typed is gone with the page
  it('says at "Liste übernehmen" that Back and reload empty the form', () => {
    const html = doc(render(Page, { props: { data: DATA, form: undefined } as never }).body)
    expect(tags(html, 'button').find((t) => t.includes('value="take"'))).toContain('aria-describedby="take-hint"')
    expect(html).toMatch(/Liste übernehmen<\/button>\s*<p id="take-hint"[^>]*>„Zurück“ und Neuladen der Seite leeren das Formular\.<\/p>/)
  })
})

describe('the section as the page is first opened', () => {
  const html = render(Page, { props: { data: DATA, form: undefined } as never }).body
  it('offers every starting point, "Nur ein Gremium" chosen, with an empty list and no rows', () => {
    expect(named(html, 'start')).toBeDefined()
    for (const s of STARTS) expect(text(html)).toContain(s.label)
    expect(doc(html)).toMatch(/<option value="single"[^>]*selected[^>]*>Nur ein Gremium/)
    expect(doc(html)).toMatch(/<textarea[^>]*name="list"[^>]*><\/textarea>/)
    expect(html).not.toContain('name="u0_')
  })
  it('says how the list is written and that no names of persons belong in it', () => {
    const t = text(html)
    expect(t).toContain('Einrückung heißt „darunter“')
    expect(t).toContain('keine Namen von Personen')
    // what taking a changed list over again does to the settings
    expect(t).toContain('ein umbenanntes oder verschobenes beginnt mit den Voreinstellungen')
  })
})

describe('a taken list', () => {
  it('keeps the text of the list and the two hidden fields that say what was taken', () => {
    const html = page({ start: 'stura' })
    expect(doc(html)).toMatch(/<textarea[^>]*name="list"[^>]*>Studierendenrat\n {2}Vorstand<\/textarea>/)
    expect(named(html, 'template')).toContain('Studierendenrat')
    expect(named(html, 'taken')).toContain('&quot;start&quot;:&quot;stura&quot;')
  })

  it('has one group per committee with its settings, the top one without type and visibility', () => {
    const html = page({ start: 'stura' })
    expect(text(html)).toContain('Oberstes Gremium')
    expect(text(html)).toContain('Unter Studierendenrat')
    expect(named(html, 'u0_kind')).toBeUndefined()
    expect(named(html, 'u0_visibility')).toBeUndefined()
    for (const name of ['u1_kind', 'u1_visibility', 'u1_room', 'u1_folder', 'u1_elected', 'u1_appointed', 'u1_advisory', 'u1_kindLabel', 'u1_childTerm']) {
      expect(named(html, name), name).toBeDefined()
    }
    expect(doc(html)).toMatch(/<textarea[^>]*name="u1_elected"[^>]*>Vorsitz\nStellvertretung<\/textarea>/)
  })

  it('says above the rows that offices start without rights and which later step brings rooms and folders', () => {
    const t = text(page({ start: 'stura' }))
    expect(t).toContain('keine Namen von Personen. Ämter beginnen ohne Rechte')
    expect(t).toContain('gremion-services wire')
  })

  // the field keeps what was typed, the request does not: this is said where the titles are typed
  it('says above the office fields that a symbol before a space at the start of a line falls away', () => {
    expect(text(page({ start: 'stura' }))).toContain('Ein Zeichen wie „-“, „•“ oder „&amp;“ mit Leerzeichen dahinter am Zeilenanfang gilt als Aufzählungszeichen und fällt weg.')
  })

  it('offers "Sichtbarkeit" with two choices, each with one line that says what it means', () => {
    const html = doc(page({ start: 'stura' }))
    expect(html).toMatch(/<legend[^>]*>Sichtbarkeit<\/legend>/)
    const offered = tags(html, 'input')
      .filter((t) => t.includes('name="u1_visibility"'))
      .map((t) => {
        const after = html.slice(html.indexOf(t) + t.length)
        const line = new RegExp(`<p[^>]*id="${/aria-describedby="([^"]+)"/.exec(t)?.[1]}"[^>]*>([^<]*)</p>`).exec(html)?.[1]
        return { type: /type="([^"]+)"/.exec(t)?.[1], value: /value="([^"]+)"/.exec(t)?.[1], label: after.slice(0, after.indexOf('</label>')).trim(), line }
      })
    expect(offered).toEqual([
      { type: 'radio', value: 'committee_only', label: 'Nicht öffentlich', line: 'Nur Mitglieder des Gremiums und Administratoren sehen Protokolle, Beschlüsse und Mitgliederliste.' },
      {
        type: 'radio',
        value: 'all_members',
        label: 'Öffentlich',
        line: 'Alle Mitglieder sehen das Gremium und seine Mitgliederliste; sein Name und veröffentlichte Protokolle stehen im öffentlichen Portal.',
      },
    ])
  })

  it('says how a committee starts and what of a closed one stays visible', () => {
    const t = text(page({ start: 'stura' }))
    expect(t).toContain('Jedes Gremium unter dem obersten beginnt „Nicht öffentlich“')
    expect(t).toContain('Auch von einem nicht öffentlichen Gremium sehen alle angemeldeten Personen den Namen; seine Termine im Kalender sehen nur seine Mitglieder und die Administratoren, außer den Terminen, die eine Wahl einträgt.')
  })

  it('says at the top committee that it stays public, and why', () => {
    expect(text(page({ start: 'stura' }))).toContain('Oberstes Gremium, immer öffentlich: es steht für die ganze Organisation und wird mit dem Mandanten für alle sichtbar angelegt.')
  })

  // a box drawn ticked, or an option drawn chosen, is in the next post although nobody set it
  it('draws a row nobody has set with nothing chosen that it does not have', () => {
    const html = doc(page({ start: 'stura' }))
    const chosen = (name: string): string[] => {
      const select = new RegExp(`<select[^>]*name="${name}"[^>]*>([\\s\\S]*?)</select>`).exec(html)![1]!
      return [...select.matchAll(/<option value="([^"]*)"[^>]*\sselected/g)].map((m) => m[1]!)
    }
    expect(chosen('start')).toEqual(['stura'])
    expect(chosen('u1_kind')).toEqual(['committee'])
    expect(picked(html, 'u1_visibility')).toEqual(['committee_only'])
    expect(named(html, 'u1_advisory')).not.toMatch(/\schecked/)
  })

  // what is not drawn as set is not in the next post
  it('draws a set row as it is set, so that the next post carries it again', () => {
    const html = doc(
      page({ start: 'stura' }, ALL, [], {}, (f) => {
        Object.assign(f.rows[0]!, { folder: false })
        Object.assign(f.rows[1]!, { visibility: 'all_members', advisory: true, room: false, kind: 'group', kindLabel: 'Panel', childTerm: 'Teams', elected: 'Chair', appointed: 'Clerk' })
      }),
    )
    expect(picked(html, 'u1_visibility')).toEqual(['all_members'])
    expect(html).toMatch(/<option value="group"[^>]*selected/)
    expect(named(html, 'u1_advisory')).toMatch(/\schecked/)
    expect(named(html, 'u1_room')).not.toMatch(/\schecked/)
    expect(named(html, 'u1_folder')).toMatch(/\schecked/)
    expect(named(html, 'u1_kindLabel')).toContain('value="Panel"')
    expect(named(html, 'u1_childTerm')).toContain('value="Teams"')
    expect(html).toMatch(/<textarea[^>]*name="u1_elected"[^>]*>Chair<\/textarea>/)
    expect(html).toMatch(/<textarea[^>]*name="u1_appointed"[^>]*>Clerk<\/textarea>/)
    expect(named(html, 'u0_folder')).not.toMatch(/\schecked/)
    expect(named(html, 'u0_room')).toMatch(/\schecked/)
  })

  // a post reads a setting as set by a value that is not empty
  it('offers rooms and folders only with Chat and Dateien, and carries the choice along where they are off', () => {
    const noChat = page({ start: 'stura' }, { chat: false, files: true })
    expect(named(noChat, 'u1_room')).toMatch(/type="hidden"[^>]*value="on"/)
    expect(named(noChat, 'u1_folder')).toContain('type="checkbox"')
    const noFiles = page({ start: 'stura' }, { chat: true, files: false })
    expect(named(noFiles, 'u1_folder')).toMatch(/type="hidden"[^>]*value="on"/)
    expect(named(noFiles, 'u1_room')).toContain('type="checkbox"')
  })

  it('carries nothing for a room or folder that was not chosen where the module is off', () => {
    const html = page({ start: 'stura' }, { chat: false, files: false }, [], {}, (f) => Object.assign(f.rows[1]!, { room: false, folder: false }))
    expect(named(html, 'u1_room')).toBeUndefined()
    expect(named(html, 'u1_folder')).toBeUndefined()
    expect(named(html, 'u1_elected')).toBeDefined()
  })

  it('every field a person fills has a label bound to it', () => {
    const html = doc(page({ start: 'stura' }))
    const byFor = new Set([...html.matchAll(/<label[^>]*\bfor="([^"]+)"/g)].map((m) => m[1]))
    const wrapped = (html.match(/<label\b[\s\S]*?<\/label>/g) ?? []).join('')
    const controls = [...tags(html, 'input'), ...tags(html, 'select'), ...tags(html, 'textarea')].filter((t) => !t.includes('type="hidden"'))
    expect(controls.length).toBeGreaterThan(20)
    for (const c of controls) {
      const id = /\bid="([^"]+)"/.exec(c)?.[1]
      expect((id !== undefined && byFor.has(id)) || wrapped.includes(c) || /^<input[^>]*(bind|maxlength="500")/.test(c), c).toBe(true)
    }
  })
})

describe('how many committees are public', () => {
  const said = (html: string): string | undefined => /Öffentliche Gremien: \d+ von \d+/.exec(text(html))?.[0]

  it('is said after the rows and before "Mandant anlegen", the top one counted', () => {
    const html = page({ start: 'stura' })
    expect(said(html)).toBe('Öffentliche Gremien: 1 von 2')
    expect(text(html)).toContain('das oberste mitgezählt')
    const at = doc(html).indexOf('Öffentliche Gremien')
    expect(at).toBeGreaterThan(doc(html).indexOf('name="u1_childTerm"'))
    expect(at).toBeLessThan(doc(html).indexOf('value="create"'))
  })

  it('counts the rows as they are set', () => {
    const open = page({ start: 'stura' }, ALL, [], {}, (f) => Object.assign(f.rows[1]!, { visibility: 'all_members' }))
    expect(said(open)).toBe('Öffentliche Gremien: 2 von 2')
  })

  it('is not said while there are no rows', () => {
    expect(said(render(Page, { props: { data: DATA, form: undefined } as never }).body)).toBeUndefined()
  })
})

describe('faults', () => {
  const issues: Issue[] = [
    { field: 'structure-list', text: 'Zeile 2: zwei Ebenen auf einmal eingerückt.' },
    { field: 'u1_elected', text: 'Zeile 2 („Vorstand“), Amt „x“: doppelt.' },
  ]
  const html = doc(page({ start: 'stura' }, ALL, issues, { structure: 'Die Struktur ist noch nicht in Ordnung; nichts wurde angelegt.' }))

  it('of a row are listed with a link to their field, those of the list are said once, at the list', () => {
    expect(html).not.toContain('href="#structure-list"')
    expect(html.split('zwei Ebenen auf einmal').length - 1).toBe(1)
    expect(html).toMatch(/<span id="err-structure-list"[^>]*role="alert"/)
    expect(html).toContain('href="#u1_elected"')
    expect(html).toContain('href="#struktur"')
    expect(html).toContain('id="struktur"')
  })

  it('are tied to their field', () => {
    for (const [name, id] of [['list', 'structure-list'], ['u1_elected', 'u1_elected']] as const) {
      const field = named(html, name)!
      expect(field).toContain(`id="${id}"`)
      expect(field).toContain('aria-invalid="true"')
      expect(field).toContain(`err-${id}`)
      expect(html).toContain(`id="err-${id}"`)
    }
    expect(named(html, 'u1_appointed')).not.toContain('aria-invalid')
  })

  it('of the own name for the kind is tied to that field, not to the one below it', () => {
    const marked = doc(page({ start: 'stura' }, ALL, [{ field: 'u1_kindLabel', text: 'Zeile 2 („Vorstand“): eine Bezeichnung ist zu lang.' }]))
    const field = named(marked, 'u1_kindLabel')!
    expect(field).toContain('id="u1_kindLabel"')
    expect(field).toContain('aria-invalid="true"')
    expect(field).toContain('err-u1_kindLabel')
    expect(marked).toContain('id="err-u1_kindLabel"')
    expect(marked).toContain('href="#u1_kindLabel"')
    expect(named(marked, 'u1_childTerm')).not.toContain('aria-invalid')
  })
})

describe('while creation is disabled', () => {
  const REASON = 'Der Ausführer meldet sich nicht.'
  const data = { ...DATA, modules: [{ id: 'messaging', name: 'Chat', denied: null }], disabled: REASON }
  const locked = (html: string): number => tags(html, 'fieldset').concat(tags(html, 'button')).filter((t) => /\sdisabled(=|\s|>)/.test(t)).length
  const answered = () => {
    const taken = takeOver({ ...BLANK, start: 'stura' }, ALL, [])
    return { disabled: REASON, errors: {}, values: {}, key: DATA.key, structure: structureView(taken.form, ALL, []), issues: [], note: taken.note }
  }

  it('a page opened afresh takes no input', () => {
    expect(locked(render(Page, { props: { data, form: undefined } as never }).body)).toBeGreaterThan(0)
  })

  it('a page that brings typed text back stays usable, so that it can be sent again, and keeps the reason', () => {
    const html = render(Page, { props: { data, form: answered() } as never }).body
    expect(locked(html)).toBe(0)
    expect(text(html)).toContain(REASON)
  })

  it('without the module boxes, which only the database brings, the page stays locked', () => {
    const html = render(Page, { props: { data: { ...data, modules: [] }, form: answered() } as never }).body
    expect(locked(html)).toBeGreaterThan(0)
  })
})

describe('the starting point while the earlier requests cannot be read', () => {
  const selected = (html: string): string[] => tags(html, 'option').filter((t) => /\sselected/.test(t)).map((t) => /value="([^"]*)"/.exec(t)![1]!)
  const select = (html: string): string => /<select id="structure-start"[\s\S]*?<\/select>/.exec(doc(html))![0]
  const unread = (start: string | null) =>
    render(Page, {
      props: {
        data: { ...DATA, priorsUnread: true },
        form: start === null ? undefined : { disabled: null, errors: {}, values: {}, key: DATA.key, structure: structureView({ ...BLANK, start }, ALL, null), issues: [], note: '' },
      } as never,
    }).body

  it('says so at the starting point as the page is opened', () => {
    const html = doc(unread(null))
    expect(text(html)).toContain('Die früheren Anfragen können gerade nicht gelesen werden')
    expect(html.indexOf('id="priors-unread"')).toBeGreaterThan(html.indexOf('</select>', html.indexOf('id="structure-start"')))
  })

  it('says nothing of it while they are read', () => {
    expect(render(Page, { props: { data: DATA, form: undefined } as never }).body).not.toContain('priors-unread')
  })

  it('still offers and selects the earlier customer that was posted, so that the browser does not fall back to the first', () => {
    const html = select(unread('like:alt'))
    expect(selected(html)).toEqual(['like:alt'])
    expect(text(html)).toContain('Wie bei Mandant alt')
  })

  it('adds no entry for a choice that is on offer', () => {
    expect(tags(select(unread('stura')), 'option')).toHaveLength(STARTS.length)
  })
})

describe('what the rows say about "Wie bei Mandant X"', () => {
  const ALT = { slug: 'alt', structure: { start: null, units: [{ name: 'Rat', kind: 'council', parent: null }, { name: 'Beirat', kind: 'committee', parent: 0 }], offices: [] } }
  const visibility = (list: string) => takeOver({ ...BLANK, start: 'like:alt', list }, ALL, [ALT]).form.rows[1]!.visibility

  it('its choice comes along where it fills the list, not to a list that was typed', () => {
    expect(visibility('')).toBe('all_members')
    expect(visibility('Rat\n  Beirat')).toBe('committee_only')
  })

  it('and the hint says just that', () => {
    const hint = text(page({ start: 'stura' }))
    expect(hint).toContain('Füllt „Wie bei Mandant X“ die Liste, bleibt, was dort beim Anlegen gewählt war; eine selbst eingegebene Liste übernimmt davon nichts.')
  })
})
