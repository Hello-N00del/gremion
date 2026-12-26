// The customer page's "Module" list: a module that cannot run on this install is shown as
// "Auf dieser Installation nicht verfügbar" with its reason and a disabled enable control; a module that can run
// keeps its working enable form. Rendered on the server like the "Neuer Mandant" form (customers/new).
import { describe, expect, it } from 'vitest'
import { render } from 'svelte/server'

import Page from './+page.svelte'

// the page draws what the loader hands it (the loader asks module-availability.ts; modules.test.ts pins that)
const CANNOT = ['elections', 'finance', 'vault']
const reasonOf = (id: string): string => `Grund-${id}`
const available = (id: string) => ({ id, name: id.toUpperCase(), denied: CANNOT.includes(id) ? reasonOf(id) : null })

function html(ids: string[], canAct = true): string {
  const data = {
    slug: 'proof-z',
    status: { id: 'c1', status: 'active', host: 'rat.proof.example', steps: [] },
    requests: [],
    latest: null,
    refresh: false,
    offer: { suspend: false, resume: false },
    moduleSection: { canAct, enabled: [], available: ids.map(available) },
    memberSection: null,
    reconcileEvents: [],
    failureEvents: [],
  }
  return render(Page, { props: { data, form: undefined } as never }).body
}

/** The <li> of one module in the "Verfügbare Module" list, comments stripped. */
function item(markup: string, id: string): string {
  const m = markup.replace(/<!--[\s\S]*?-->/g, '').match(new RegExp(`<li[^>]*>(?:(?!</li>)[\\s\\S])*?<code>${id}</code>[\\s\\S]*?</li>`))
  if (!m) throw new Error(`no list entry for ${id}: ${markup.slice(markup.indexOf('Verfügbare'), markup.indexOf('Verfügbare') + 900)}`)
  return m[0]
}

describe('Module list: modules that cannot run on this install', () => {
  it.each(['elections', 'finance', 'vault'])('%s: label, reason, a disabled enable button and no enable form', (id) => {
    const li = item(html([id]), id)
    expect(li).toContain('Auf dieser Installation nicht verfügbar')
    expect(li).toContain(reasonOf(id))
    expect(li).not.toContain('action="?/enable_module"')
    expect(li).toMatch(/<button[^>]*\bdisabled\b[^>]*>Modul aktivieren<\/button>/)
  })
  it('the disabled control is there even when no action can be queued (the reason is the same)', () => {
    const li = item(html(['elections'], false), 'elections')
    expect(li).toContain('Auf dieser Installation nicht verfügbar')
  })
  it('handover runs on this install: it keeps its working enable form', () => {
    const li = item(html(['handover']), 'handover')
    expect(li).toContain('action="?/enable_module"')
    expect(li).not.toContain('nicht verfügbar')
  })
  it('a module that can run keeps its working enable form', () => {
    const li = item(html(['votes', 'elections']), 'votes')
    expect(li).toContain('action="?/enable_module"')
    expect(li).toContain('name="dpiaRef"')
    expect(li).not.toContain('nicht verfügbar')
    expect(li).not.toMatch(/<button[^>]*\bdisabled\b/)
  })
})

describe('the vertical pickers', () => {
  // seeding cannot be taken back, and the list is sorted: no vertical may be chosen before the operator does
  const markup = render(Page, {
    props: {
      data: {
        slug: 'proof-z',
        status: { id: 'c1', status: 'active', host: 'rat.proof.example', steps: [] },
        requests: [],
        latest: null,
        refresh: false,
        offer: { suspend: false, resume: false },
        moduleSection: null,
        memberSection: {
          canAct: true,
          unreadable: false,
          structured: false,
          noPlatformDb: false,
          verticals: [{ id: 'aaa', label: 'A (aaa)' }, { id: 'bbb', label: 'B (bbb)' }],
          validated: null,
          importEvents: [],
          wiringWarning: null,
        },
        reconcileEvents: [],
        failureEvents: [],
      },
      form: undefined,
    } as never,
  }).body.replace(/<!--[\s\S]*?-->/g, '')
  const selects = markup.match(/<select name="vertical"[\s\S]*?<\/select>/g) ?? []

  it('seed and import validate each have one, required, offering every vertical', () => {
    expect(selects).toHaveLength(2)
    for (const s of selects) {
      expect(s).toMatch(/^<select name="vertical" required/)
      expect(s).toContain('A (aaa)')
      expect(s).toContain('B (bbb)')
    }
  })
  it('each starts on an empty choice that cannot be sent', () => {
    for (const s of selects) {
      const first = s.match(/<option[^>]*>[^<]*<\/option>/)![0]
      expect(first).toMatch(/value=""/)
      expect(first).toMatch(/\bdisabled\b/)
      expect(first).toMatch(/\bselected\b/)
      expect(first).toContain('Bitte wählen')
    }
  })
})

describe('the vertical seed of a customer with committees of its own', () => {
  const section = (structured: boolean | null): string =>
    render(Page, {
      props: {
        data: {
          slug: 'proof-z',
          status: { id: 'c1', status: 'active', host: 'rat.proof.example', steps: [] },
          requests: [],
          latest: null,
          refresh: false,
          offer: { suspend: false, resume: false },
          moduleSection: null,
          memberSection: { canAct: true, unreadable: false, noPlatformDb: false, structured, verticals: [{ id: 'aaa', label: 'A (aaa)' }], validated: null, importEvents: [], wiringWarning: null },
          reconcileEvents: [],
          failureEvents: [],
        },
        form: undefined,
      } as never,
    }).body.replace(/<!--[\s\S]*?-->/g, '')

  it('is not offered, and the page says what is known and the way out', () => {
    const markup = section(true)
    expect(markup).not.toContain('action="?/seedVertical"')
    // a request with committees is what is known; whether it wrote all of them is not
    expect(markup).toContain('liegt eine Anfrage mit eigenen Gremien vor')
    expect(markup).not.toContain('mit eigenen Gremien angelegt')
    expect(markup).toContain('in der App')
    expect(markup).toContain('„Gremium anlegen“')
    expect(markup).toContain('action="?/importValidate"')
  })
  it('is not offered while that cannot be read', () => {
    const markup = section(null)
    expect(markup).not.toContain('action="?/seedVertical"')
    expect(markup).toContain('nicht lesbar')
  })
  it('is offered for every other customer', () => {
    expect(section(false)).toContain('action="?/seedVertical"')
  })
})
