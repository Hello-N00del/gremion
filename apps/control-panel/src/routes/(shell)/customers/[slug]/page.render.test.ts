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
