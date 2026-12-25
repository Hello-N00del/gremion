// @vitest-environment jsdom
// "Neuer Mandant" as it runs in the browser: the server markup of the page is hydrated, then the form
// is typed into and the one-answer-for-all control is used. The render tests only see server markup,
// and dpia-copy.test.ts only sees the copy rule; neither sees what a click does to the rest of the form.
import { resolve } from 'node:path'
import { flushSync, hydrate, unmount } from 'svelte'
import { createServer, type ViteDevServer } from 'vite'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import Page from './+page.svelte'

const DATA = {
  key: '0192f0c4-0000-7000-8000-00000000000a',
  modules: [
    { id: 'board', name: 'Board', denied: null },
    { id: 'calendar', name: 'Kalender', denied: null },
    { id: 'votes', name: 'Abstimmungen', denied: null },
    { id: 'vault', name: 'Tresor', denied: 'abgeschaltet' },
  ],
  expectedHost: 'haupt.example.org',
  secondaryHosts: ['zweit.example.org'],
  disabled: null,
}

/** What the server hands back after it refused a submit: the values as they were sent, wrong ones too. */
const REFUSED = {
  key: DATA.key,
  values: {
    slug: 'musterstadt',
    confirmSlug: 'musterstadt',
    host: 'haupt.example.org',
    itAdmin: 'falsch@example.org',
    councilAdmin: 'rat@example.org',
    bodyName: 'Stadtrat',
    brandProduct: 'Ratsportal',
    brandOrgShort: 'MS',
    termWinterMonth: 10,
    termSummerMonth: 4,
    enable: ['board'],
    dpia: {},
  },
  errors: { dpia: 'Für jedes angekreuzte Modul fehlt noch eine Angabe.' },
}

const TYPED = {
  slug: 'neustadt',
  confirmSlug: 'neustadt',
  host: 'zweit.example.org',
  itAdmin: 'richtig@example.org',
  councilAdmin: 'vorsitz@example.org',
  bodyName: 'Gemeinderat',
  brandProduct: 'Bürgerportal',
  brandOrgShort: 'NS',
}

let server: ViteDevServer
let serverMarkup: (form: unknown) => string
let page: Record<string, unknown> | undefined

beforeAll(async () => {
  // the same component, compiled for the server, so that hydrate() gets the markup the panel sends
  server = await createServer({
    root: resolve(import.meta.dirname, '../../../../..'),
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    appType: 'custom',
    logLevel: 'error',
  })
  const { default: ServerPage } = await server.ssrLoadModule('/src/routes/(shell)/customers/new/+page.svelte')
  const { render } = await server.ssrLoadModule('svelte/server')
  serverMarkup = (form) => render(ServerPage, { props: { data: DATA, form } }).body
}, 60_000)

afterAll(async () => {
  await server.close()
})

afterEach(async () => {
  if (page) await unmount(page)
  page = undefined
  document.body.innerHTML = ''
})

async function open(form?: unknown): Promise<void> {
  document.body.innerHTML = serverMarkup(form)
  // recover: false -- a mismatch must fail here, not be repaired by a fresh mount that hydrates nothing
  page = hydrate(Page, { target: document.body, props: { data: DATA, form } as never, recover: false })
  // what follows hydration (onMount, the clean-up of the server's value attributes) happens first
  await new Promise((done) => setTimeout(done))
  flushSync()
}

function find<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector)
  if (!element) throw new Error(`nothing matches ${selector}`)
  return element
}
const field = (name: string) => find<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)
const box = (id: string) => find<HTMLInputElement>(`input[name="enable"][value="${id}"]`)
const sharedAnswer = () => find<HTMLSelectElement>('#dpia-all select')
const sharedReference = () => find<HTMLInputElement>('#dpia-all input')
const note = () => find<HTMLElement>('#dpia-all [role="status"]').textContent?.trim()

function type(element: HTMLInputElement | HTMLSelectElement, value: string): void {
  element.value = value
  element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  flushSync()
}

function fillShared(): void {
  type(sharedAnswer(), 'no')
  type(sharedReference(), 'DPIA-2026-01')
}

function pressButton(): void {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'In die angekreuzten Module übernehmen')
  if (!button) throw new Error('no copy button')
  button.click()
  flushSync()
}

/** Presses Enter in the shared reference field; true when the browser is told not to send the form. */
function pressEnter(): boolean {
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  sharedReference().dispatchEvent(event)
  flushSync()
  return event.defaultPrevented
}

/** What the operator typed into the fields of the page itself, and chose there. */
function fillForm(): void {
  for (const [name, value] of Object.entries(TYPED)) type(field(name), value)
  type(field('termWinterMonth'), '11')
  type(field('termSummerMonth'), '5')
}

function expectFormAsTyped(): void {
  expect(Object.fromEntries(Object.keys(TYPED).map((name) => [name, field(name).value]))).toEqual(TYPED)
  expect([field('termWinterMonth').value, field('termSummerMonth').value]).toEqual(['11', '5'])
}

const moduleFields = (id: string) => [field(`dpia_${id}`).value, field(`dpiaRef_${id}`).value]

describe.each([
  ['a fresh page', undefined],
  ['the page shown again after a refused submit', REFUSED],
])('Neuer Mandant, the copy control on %s', (_label, form) => {
  it('fills the ticked modules on a click and leaves what was typed elsewhere', async () => {
    await open(form)
    fillForm()
    box('board').checked = true
    box('calendar').checked = true
    fillShared()

    pressButton()

    expectFormAsTyped()
    expect([box('board').checked, box('calendar').checked, box('votes').checked]).toEqual([true, true, false])
    expect([sharedAnswer().value, sharedReference().value]).toEqual(['no', 'DPIA-2026-01'])
    expect(moduleFields('board')).toEqual(['no', 'DPIA-2026-01'])
    expect(moduleFields('calendar')).toEqual(['no', 'DPIA-2026-01'])
    expect(moduleFields('votes')).toEqual(['', ''])
    expect(note()).toBe('Module ausgefüllt: 2. Schon mit eigener Angabe und nicht geändert: 0.')
  })

  it('leaves what was typed when the button is pressed before the shared fields are filled', async () => {
    await open(form)
    fillForm()

    pressButton()

    expectFormAsTyped()
    expect(note()).toBe('Bitte zuerst eine Antwort wählen und den Dokumentverweis eintragen.')
  })

  it('copies on Enter in the shared reference field without sending the form', async () => {
    await open(form)
    fillForm()
    box('board').checked = true
    fillShared()

    expect(pressEnter()).toBe(true)

    expectFormAsTyped()
    expect(moduleFields('board')).toEqual(['no', 'DPIA-2026-01'])
  })
})

describe('Neuer Mandant, the copy control once the page script runs', () => {
  it('is shown', async () => {
    await open()
    expect(find<HTMLElement>('#dpia-all').hidden).toBe(false)
  })
})
