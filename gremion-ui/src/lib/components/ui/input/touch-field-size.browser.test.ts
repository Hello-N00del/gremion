/**
 * Text fields on a touch device are at least 16 px (real Chromium).
 *
 * A phone browser zooms the page when a text field with a smaller font gets focus. So with a coarse pointer every
 * text field, select and textarea is 16 px or more, at every text size setting, also where a utility class or a
 * component-scoped style asks for less. With a mouse the sizes stay as they are. The pointer is emulated through
 * the DevTools protocol and asserted in every case, so neither half can pass on the wrong device.
 *
 * The larger text must also fit: on phone widths no field or select of the forms below leaves its card, and no form
 * widens the content column of the app shell it stands in.
 */
import '../../../../app.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { tick } from 'svelte'
import { cdp, page as vpage } from 'vitest/browser'
import loginCss from '../../../../../../docker/keycloak/themes/gremion/login/resources/css/gremion.v2.css?raw'
import { Input } from '$lib/components/ui/input'
import { Select } from '$lib/components/ui/select'
import ActionItemRow from '$lib/components/protocols/ActionItemRow.svelte'
import NewsletterPage from '../../../../routes/newsletter/[id]/+page.svelte'
import TabEmail from '../../../../routes/settings/tabs/TabEmail.svelte'
import CardEditor from '$lib/components/board/CardEditor.svelte'
import CreateEventDialog from '$lib/components/calendar/CreateEventDialog.svelte'
import CommitteePage from '../../../../routes/members/committees/[id]/+page.svelte'
import ListsPage from '../../../../routes/newsletter/lists/+page.svelte'
import ListMembersPage from '../../../../routes/newsletter/lists/[id]/+page.svelte'
import ElectionWizard from '../../../../routes/elections/new/+page.svelte'
import { contentRight, shellMain } from '../../../test/shell-main'

vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve(), goto: () => Promise.resolve() }))
vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store')
  return { page: readable({ data: {} }) }
})

const MIN_PX = 16
/** The text size settings "Normal" and "Sehr groß" (see lib/stores/theme.ts). */
const BASE_SIZES = [14, 18]
const FIELDS = [
  'input',
  'input-utility',
  'select-shared',
  'set-input',
  'set-input-mono',
  'textarea',
  'select',
  'own-size',
]
let measured = 0

/** Plain fields, without a component of their own. */
const PLAIN_FIELDS = `
  <input data-field="set-input" class="set-input" aria-label="Settings input" />
  <input data-field="set-input-mono" class="set-input mono" aria-label="Settings input, mono" />
  <textarea data-field="textarea" aria-label="Textarea"></textarea>
  <select data-field="select" aria-label="Select"><option>A</option></select>
  <input data-field="own-size" class="own mono scoped-stand-in" aria-label="Component-scoped smaller size" />
  <input data-field="larger" class="large scoped-stand-in" aria-label="Component-scoped larger size" />
`
/** Stands in for component-scoped styles: the specificity Svelte compiles them to, loaded after app.css. */
const SCOPED_CSS = `
  .own.mono.scoped-stand-in { font-size: 12px; }
  .large.scoped-stand-in { font-size: 22px; }
`
let added: Element[] = []

function renderFields() {
  render(Input, { props: { 'data-field': 'input', 'aria-label': 'Shared input' } })
  render(Input, {
    props: { 'data-field': 'input-utility', class: 'text-xs', 'aria-label': 'Shared input with a smaller utility' },
  })
  render(Select, { props: { 'data-field': 'select-shared', 'aria-label': 'Shared select' } })
  const style = document.createElement('style')
  style.textContent = SCOPED_CSS
  document.head.append(style)
  const plain = document.createElement('div')
  plain.innerHTML = PLAIN_FIELDS
  document.body.append(plain)
  added = [style, plain]
}

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
const coarse = () => matchMedia('(pointer: coarse)').matches

async function emulateTouch(enabled: boolean) {
  await cdp().send('Emulation.setTouchEmulationEnabled', enabled ? { enabled, maxTouchPoints: 5 } : { enabled })
  await frame()
}

async function mount(base: number) {
  document.documentElement.style.setProperty('--base-font-size', `${base}px`)
  renderFields()
  await frame()
  expect(getComputedStyle(document.body).fontSize, 'control: the text size setting is applied').toBe(`${base}px`)
}

function fontPx(field: string): number {
  const el = document.querySelector(`[data-field="${field}"]`)
  expect(el, `the page has the field ${field}`).not.toBeNull()
  measured++
  return parseFloat(getComputedStyle(el!).fontSize)
}

beforeEach(async () => {
  await vpage.viewport(1280, 800)
})
afterEach(async () => {
  cleanup()
  for (const el of added.splice(0)) el.remove()
  document.documentElement.style.removeProperty('--base-font-size')
  await emulateTouch(false)
})
afterAll(() => {
  // A guard that measured nothing passes vacuously.
  if (measured === 0) throw new Error('touch field size suite measured nothing')
})

describe('with a coarse pointer every text field is at least 16 px', () => {
  for (const base of BASE_SIZES) {
    for (const field of FIELDS) {
      test(`base ${base} px: ${field}`, async () => {
        await emulateTouch(true)
        await mount(base)
        expect(coarse(), 'control: the pointer is coarse').toBe(true)
        expect(fontPx(field)).toBeGreaterThanOrEqual(MIN_PX)
      })
    }
  }
})

describe('with a mouse the field sizes stay as they are (positive control)', () => {
  const SIZES = { input: 14, 'set-input': 13.5, 'set-input-mono': 12.5, 'own-size': 12, larger: 22 }

  for (const base of BASE_SIZES) {
    test(`base ${base} px`, async () => {
      await mount(base)
      expect(coarse(), 'control: the pointer is not coarse').toBe(false)
      for (const [field, px] of Object.entries(SIZES)) expect(fontPx(field), field).toBe(px)
    })
  }
})

const PHONE_WIDTHS = [320, 360, 375, 390, 412]
const NOT_TEXT = new Set(['checkbox', 'radio', 'range', 'color', 'file', 'button', 'submit', 'reset', 'image', 'hidden'])
const DEPARTED = { id: 'i', text: 'x', completed: false, due_date: '2026-12-31', assignee_keycloak_id: 'gone' }
const LONG_NAME = 'Maximiliane-Friederike Beispielmann'
const LONG_WORD = 'Kassenverantwortungsgesamtzuständigkeitsstelle'
const LONG_EMAIL = 'maximiliane-friederike.beispielmann@studierende.example.org'

function actionItem(target: HTMLElement, assignee: string) {
  render(ActionItemRow, {
    target,
    props: {
      item: { ...DEPARTED, assignee_keycloak_id: assignee },
      isAdmin: true,
      startEditing: true,
      members: [{ user_id: 'long', displayName: LONG_NAME }],
      onSave: () => {},
      onToggle: () => {},
    },
  })
}

const LONG_OPTION = 'A very long option that is wider than any phone screen, so it has to be clipped'
/** The places a field can stand in, without a component of their own: the central rule alone has to hold these. */
const PLACES = `
  <div class="rounded-md border p-3">
    <select aria-label="Select in a block"><option>${LONG_OPTION}</option></select>
    <div style="display: flex"><input size="60" aria-label="Input in a flex row"><button>Add</button></div>
    <div style="display: grid; grid-template-columns: auto"><textarea cols="80" aria-label="Textarea in a grid"></textarea></div>
    <div style="display: flex; flex-wrap: wrap"><label style="display: flex; flex-direction: column">Label
      <select aria-label="Select in a label column"><option>${LONG_OPTION}</option></select></label></div>
  </div>
`

function committeePage(target: HTMLElement) {
  // The members layout puts its pages into a block of its own.
  const block = target.appendChild(document.createElement('div'))
  block.className = 'h-full'
  render(CommitteePage, {
    target: block,
    props: {
      data: {
        committee: { id: 'ou-1', name: 'Committee', description: null },
        members: [{ id: 'm-1', user_keycloak_id: 'u-1', membership_type: 'elected', displayName: 'Member' }],
        roles: [{ id: 'r-1', name: 'Office', election_method: 'elected', currentAssignment: null }],
        history: [],
        resources: [],
        user: { id: 'admin', roles: [] },
        isAdmin: true,
      } as never,
    },
  })
}

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const nextStep = () => fireEvent.click(screen.getByRole('button', { name: /^Weiter/ }))

/** The election wizard, filled in as far as the asked step (1, 2 or 4). */
async function electionWizard(target: HTMLElement, step: number) {
  render(ElectionWizard, { target, props: { data: { committees: [{ id: 'c1', name: 'Committee' }] } as never } })
  if (step === 1) return
  await fireEvent.input(byId('title'), { target: { value: 'Election' } })
  await fireEvent.input(byId('shortName'), { target: { value: 'election' } })
  await fireEvent.change(byId('committee'), { target: { value: 'c1' } })
  await nextStep()
  if (step === 2) return
  await fireEvent.input(byId('q-0'), { target: { value: 'Who?' } })
  for (const [i, answer] of Array.from(document.querySelectorAll('.wiz-ans-row input')).entries()) {
    await fireEvent.input(answer, { target: { value: `Option ${i + 1}` } })
  }
  await nextStep()
  await vi.waitFor(() => expect(screen.getByRole('button', { name: /^Weiter/ })).toBeEnabled())
  await nextStep()
}

interface Form {
  /** Renders the form; a dialog opens beside `target`. */
  open: (target: HTMLElement) => void | Promise<void>
  /** How many date fields it must show (a control: their values are measured). */
  dates?: number
}

/** The forms with a finding of their own, and the plain places. */
const OWN_FORMS: Record<string, Form> = {
  'plain fields': {
    open: (target) => {
      target.innerHTML = PLACES
    },
  },
  'protocol task, responsible person has left': { open: (target) => actionItem(target, 'gone'), dates: 1 },
  'protocol task, long member name': { open: (target) => actionItem(target, 'long'), dates: 1 },
  'newsletter send time': {
    open: (target) => {
      render(NewsletterPage, {
        target,
        props: {
          data: { newsletter: { id: 'n', title: LONG_WORD, status: 'draft', scheduled_at: '2026-12-31T23:59' } } as never,
        },
      })
    },
    dates: 1,
  },
  'e-mail settings': {
    open: (target) => {
      render(TabEmail, {
        target,
        props: {
          smtp: {
            configured: true,
            host: 'smtp.example.org',
            port: 65535,
            from_address: 'noreply@example.org',
            from_name: 'Example',
          },
        },
      })
    },
  },
}

/** Forms whose fields carry a minimum width of their own. */
const FORMS: Record<string, Form> = {
  ...OWN_FORMS,
  'calendar event dialog': {
    open: () => {
      render(CreateEventDialog, { props: { open: true, prefillDate: new Date(2044, 3, 4, 20, 0) } })
    },
    dates: 2,
  },
  'board card editor': {
    open: () => {
      render(CardEditor, {
        boardId: 'b1',
        card: {
          id: 'c1',
          stack_id: 's1',
          title: 'Posters',
          description: '',
          due_date: '2044-04-04',
          label: null,
          sort_order: 0,
          protocol_action_item_id: null,
          created_by: null,
          created_at: new Date('2026-11-01T10:00:00Z'),
          assignee_name: LONG_NAME,
          assignee_id: 'long',
          is_mine: false,
        },
        members: [{ id: 'long', name: LONG_NAME }],
        stacks: [{ id: 's1', name: 'Open', end: 1 }],
        onclose: () => {},
        onsaved: () => {},
      })
    },
    dates: 1,
  },
  'assign-office dialog': {
    open: async (target) => {
      committeePage(target)
      await fireEvent.click(screen.getByRole('button', { name: /Amt zuweisen/ }))
    },
    dates: 2,
  },
  'committee add-member row': {
    open: async (target) => {
      committeePage(target)
      await fireEvent.click(screen.getByRole('button', { name: /Mitglied hinzufügen/ }))
    },
  },
  'distribution list create row': {
    open: (target) => {
      render(ListsPage, { target, props: { data: { lists: [{ id: 1, name: LONG_WORD }] } as never } })
    },
  },
  'distribution list member row': {
    open: (target) => {
      const members = [{ id: 1, email: LONG_EMAIL, name: LONG_NAME, source: 'manual' }]
      render(ListMembersPage, { target, props: { data: { list: { id: 1, name: LONG_WORD }, members } as never } })
    },
  },
  'election wizard, basics': { open: (target) => electionWizard(target, 1) },
  'election wizard, ballot': { open: (target) => electionWizard(target, 2) },
  'election wizard, schedule': { open: (target) => electionWizard(target, 4), dates: 2 },
}

async function renderForm(name: string, width: number, base: number) {
  await vpage.viewport(width, 800)
  document.documentElement.lang = 'de'
  document.documentElement.style.setProperty('--base-font-size', `${base}px`)
  const shell = shellMain()
  added.push({ remove: shell.remove } as Element)
  const host = shell.main
  await FORMS[name].open(host)
  await document.fonts.ready
  await tick()
  await frame()
  // The native picker behind a German date field is 1 px wide and not seen.
  const fields = Array.from(
    document.body.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select, textarea'),
  ).filter((el) => !NOT_TEXT.has(el.type) && el.getBoundingClientRect().width > 1)
  expect(fields.length, 'control: the form has text fields').toBeGreaterThan(0)
  return { host, fields }
}

/** What the field stands in: its card, its dialog or its form. */
function cardOf(field: HTMLElement): HTMLElement {
  const card = field.parentElement!.closest<HTMLElement>(
    '.rounded-md.border, .rounded-lg.border, .rounded-xl.border, .wiz-card, [role="dialog"], form',
  )
  expect(card, 'the field stands in a card or a form').not.toBeNull()
  return card!
}

/** The right edge of the room a card gives: inside its padding. */
function innerRight(card: HTMLElement): number {
  const style = getComputedStyle(card)
  return card.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth)
}

/** A typed German date field: its value, or else its format hint, is a date. */
const dateText = (field: HTMLInputElement | HTMLSelectElement): string => {
  if (field.type !== 'text') return ''
  const input = field as HTMLInputElement
  const text = input.value || input.placeholder
  return /^(\d{2}\.\d{2}\.\d{4}|TT\.MM\.|DD\.MM\.)/.test(text) ? text : ''
}
const isDate = (field: HTMLInputElement | HTMLSelectElement) =>
  field.type === 'date' || field.type === 'datetime-local' || dateText(field) !== ''

/** The width a text needs in the field's own font. */
function textWidth(field: HTMLElement, text: string): number {
  const style = getComputedStyle(field)
  const probe = document.createElement('span')
  probe.textContent = text
  probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font-family:${style.fontFamily};font-size:${style.fontSize};font-weight:${style.fontWeight};letter-spacing:${style.letterSpacing};font-variant-numeric:${style.fontVariantNumeric}`
  document.body.append(probe)
  const width = probe.getBoundingClientRect().width
  probe.remove()
  return width
}

/** The room for text inside a field. */
function contentWidth(field: HTMLElement): number {
  const style = getComputedStyle(field)
  const around = [style.borderLeftWidth, style.paddingLeft, style.paddingRight, style.borderRightWidth]
  return field.offsetWidth - around.reduce((sum, side) => sum + parseFloat(side), 0)
}

/** Whether a date or number field is too narrow for its value. A select clips a long name by design. */
function isCutOff(field: HTMLInputElement | HTMLSelectElement): boolean {
  if (field.type === 'number') return field.scrollWidth > field.clientWidth
  const typed = dateText(field)
  if (typed) return textWidth(field, typed) > contentWidth(field)
  if (field.type !== 'date' && field.type !== 'datetime-local') return false
  return field.getBoundingClientRect().width < neededWidth(field) - 0.5
}

/** The width a date field needs to show all of its parts at its current text size. */
function neededWidth(field: HTMLElement): number {
  const before = field.style.cssText
  field.style.cssText = 'width: max-content; max-width: none; min-width: 0; flex: none'
  const width = field.getBoundingClientRect().width
  field.style.cssText = before
  return width
}

/** How far right a field may reach: a dialog stands on the screen, everything else in the content column. */
const pageLimit = (host: HTMLElement, field: HTMLElement, width: number) =>
  host.contains(field) && !field.closest('[role="dialog"]') ? contentRight(host) : width

/** The content column of the app shell, which holds every page, does not scroll sideways. */
function expectNoSidewaysScroll(main: HTMLElement) {
  expect(main.scrollWidth, 'the page does not scroll sideways').toBeLessThanOrEqual(main.clientWidth)
}

describe('with a coarse pointer no field of a form leaves its card', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ success: true, data: [{ user_keycloak_id: 'u1', email: 'a@example.org', name: 'A' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    document.documentElement.removeAttribute('lang')
  })

  for (const name of Object.keys(FORMS)) {
    for (const base of BASE_SIZES) {
      for (const width of PHONE_WIDTHS) {
        test(`${name}, ${width} px, base ${base} px`, async () => {
          await emulateTouch(true)
          const { host, fields } = await renderForm(name, width, base)
          expect(coarse(), 'control: the pointer is coarse').toBe(true)
          for (const field of fields) {
            const label = field.id || field.type
            expect(parseFloat(getComputedStyle(field).fontSize), `${label} font size`).toBeGreaterThanOrEqual(MIN_PX)
            expect(field.getBoundingClientRect().right, `${label} right edge`).toBeLessThanOrEqual(
              innerRight(cardOf(field)) + 0.5,
            )
            // Staying inside by cutting the value off is no better.
            expect(isCutOff(field), `${label} is cut off`).toBe(false)
          }
          // Nor may the field widen its card past the page, or make the card scroll sideways.
          for (const field of fields) {
            expect(field.getBoundingClientRect().right, `${field.id || field.type} on the page`).toBeLessThanOrEqual(
              pageLimit(host, field, width) + 0.5,
            )
          }
          for (const card of new Set(fields.map(cardOf))) {
            expect(card.scrollWidth, 'the card does not scroll sideways').toBeLessThanOrEqual(card.clientWidth)
          }
          expectNoSidewaysScroll(host)
          expect(fields.filter(isDate).length, 'control: the date fields').toBe(FORMS[name].dates ?? 0)
          measured++
        })
      }
    }
  }

  // A narrow window with a mouse is a zoomed page: it has to reflow as a phone does.
  for (const name of Object.keys(FORMS).filter((key) => FORMS[key].dates)) {
    for (const width of [320, 375]) {
      test(`with a mouse, ${name}, ${width} px: no date field leaves its card or the screen`, async () => {
        const { host, fields } = await renderForm(name, width, 14)
        expect(coarse(), 'control: the pointer is not coarse').toBe(false)
        const dates = fields.filter(isDate)
        expect(dates.length, 'control: the date fields').toBe(FORMS[name].dates)
        for (const field of dates) {
          const label = field.id || field.type
          const right = field.getBoundingClientRect().right
          expect(right, `${label} right edge`).toBeLessThanOrEqual(innerRight(cardOf(field)) + 0.5)
          expect(right, `${label} on the page`).toBeLessThanOrEqual(pageLimit(host, field, width) + 0.5)
          expect(isCutOff(field), `${label} is cut off`).toBe(false)
        }
        for (const card of new Set(dates.map(cardOf))) {
          expect(card.scrollWidth, 'the card does not scroll sideways').toBeLessThanOrEqual(card.clientWidth)
        }
        expectNoSidewaysScroll(host)
        measured++
      })
    }
  }

  // The plain fields are bare elements for the touch rule, not a page: with a mouse nothing sizes them.
  for (const name of Object.keys(FORMS).filter((key) => !FORMS[key].dates && key !== 'plain fields')) {
    // 440 px: the narrowest window the phone rules leave out. 640 px: the narrowest where a row of two fields and a
    // button stays in one line.
    for (const width of [320, 375, 440, 640]) {
      test(`with a mouse, ${name}, ${width} px: the page does not scroll sideways`, async () => {
        const { host } = await renderForm(name, width, 14)
        expect(coarse(), 'control: the pointer is not coarse').toBe(false)
        expectNoSidewaysScroll(host)
        measured++
      })
    }
  }

  // Another machine draws the same text and native selects wider. A row of fields has to fit its window there too,
  // so the two rows that stay in one line with a mouse are measured with wider text than this machine draws.
  const WIDER_TEXT = 'input, select, button { font-family: monospace !important; letter-spacing: 0.15em !important; }'
  const ONE_LINE_ROWS = [
    { name: 'distribution list member row', width: 640, row: 'form' },
    { name: 'committee add-member row', width: 440, row: '.member-add-row' },
  ]
  for (const { name, width, row } of ONE_LINE_ROWS) {
    test(`with a mouse and wider text, ${name}, ${width} px: the row fits its window`, async () => {
      const style = document.head.appendChild(document.createElement('style'))
      style.textContent = WIDER_TEXT
      added.push(style)
      const { host } = await renderForm(name, width, 14)
      expect(coarse(), 'control: the pointer is not coarse').toBe(false)
      const line = host.querySelector<HTMLElement>(row)!
      const parts = Array.from(line.children) as HTMLElement[]
      const gaps = (parts.length - 1) * parseFloat(getComputedStyle(line).columnGap)
      const natural = parts.reduce((sum, part) => sum + neededWidth(part), gaps)
      expect(natural, 'control: at their natural widths the parts do not fit the row').toBeGreaterThan(line.clientWidth)
      for (const part of parts) {
        const right = part.getBoundingClientRect().right
        expect(right, `${part.tagName} right edge`).toBeLessThanOrEqual(line.getBoundingClientRect().right + 0.5)
      }
      expectNoSidewaysScroll(host)
      measured++
    })
  }

  for (const name of Object.keys(OWN_FORMS)) {
    test(`with a mouse the fields of ${name} get no width limit`, async () => {
      const { fields } = await renderForm(name, 390, 14)
      expect(coarse(), 'control: the pointer is not coarse').toBe(false)
      for (const field of fields) {
        const style = getComputedStyle(field)
        expect(style.maxWidth, `${field.id || field.type} max-width`).toBe('none')
        expect(style.minWidth, `${field.id || field.type} min-width`).toMatch(/^(auto|0px)$/)
      }
      measured++
    })
  }
})

describe('the login theme, with its own stylesheet only', () => {
  // A frame of its own: app.css of this page must not stand in for the theme's rule.
  async function loginFields() {
    const frameEl = document.createElement('iframe')
    const loaded = new Promise((r) => frameEl.addEventListener('load', r, { once: true }))
    frameEl.srcdoc =
      '<!doctype html><body class="auth-body">' +
      '<input class="auth-input" data-field="text"><input class="auth-input mono" data-field="otp">'
    document.body.append(frameEl)
    await loaded
    const doc = frameEl.contentDocument!
    const style = doc.createElement('style')
    style.textContent = loginCss
    doc.head.append(style)
    await frame()
    const win = frameEl.contentWindow!
    const px = (field: string) => {
      measured++
      return parseFloat(win.getComputedStyle(doc.querySelector(`[data-field="${field}"]`)!).fontSize)
    }
    return { win, px, remove: () => frameEl.remove() }
  }

  test('with a coarse pointer .auth-input is at least 16 px and the code field stays 20 px', async () => {
    await emulateTouch(true)
    const { win, px, remove } = await loginFields()
    try {
      expect(win.matchMedia('(pointer: coarse)').matches, 'control: the pointer is coarse').toBe(true)
      expect(px('otp')).toBe(20)
      expect(px('text')).toBeGreaterThanOrEqual(MIN_PX)
    } finally {
      remove()
    }
  })

  test('with a mouse .auth-input stays 14 px', async () => {
    const { win, px, remove } = await loginFields()
    try {
      expect(win.matchMedia('(pointer: coarse)').matches, 'control: the pointer is not coarse').toBe(false)
      expect(px('text')).toBe(14)
      expect(px('otp')).toBe(20)
    } finally {
      remove()
    }
  })
})
