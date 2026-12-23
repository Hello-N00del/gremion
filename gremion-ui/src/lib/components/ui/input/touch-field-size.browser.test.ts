/**
 * Text fields on a touch device are at least 16 px (real Chromium).
 *
 * A phone browser zooms the page when a text field with a smaller font gets focus. So with a coarse pointer every
 * text field, select and textarea is 16 px or more, at every text size setting, also where a utility class or a
 * component-scoped style asks for less. With a mouse the sizes stay as they are. The pointer is emulated through
 * the DevTools protocol and asserted in every case, so neither half can pass on the wrong device.
 *
 * The larger text must also fit: on phone widths no field or select of the forms below leaves its card.
 */
import '../../../../app.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { tick } from 'svelte'
import { cdp, page as vpage } from 'vitest/browser'
import loginCss from '../../../../../../docker/keycloak/themes/gremion/login/resources/css/gremion.v2.css?raw'
import { Input } from '$lib/components/ui/input'
import { Select } from '$lib/components/ui/select'
import ActionItemRow from '$lib/components/protocols/ActionItemRow.svelte'
import NewsletterPage from '../../../../routes/newsletter/[id]/+page.svelte'
import TabEmail from '../../../../routes/settings/tabs/TabEmail.svelte'

vi.mock('$app/navigation', () => ({ invalidateAll: () => Promise.resolve() }))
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

/** Phone widths; the shell leaves 16 px on each side of the content. */
const PHONE_WIDTHS = [320, 360, 375, 390, 412]
const SHELL_PADDING = 32
const NOT_TEXT = new Set(['checkbox', 'radio', 'range', 'color', 'file', 'button', 'submit', 'reset', 'image', 'hidden'])
const DEPARTED = { id: 'i', text: 'x', completed: false, due_date: '2026-12-31', assignee_keycloak_id: 'gone' }
const LONG_NAME = 'Maximiliane-Friederike Beispielmann'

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

const FORMS: Record<string, (target: HTMLElement) => void> = {
  'plain fields': (target) => {
    target.innerHTML = PLACES
  },
  'protocol task, responsible person has left': (target) => actionItem(target, 'gone'),
  'protocol task, long member name': (target) => actionItem(target, 'long'),
  'newsletter send time': (target) => {
    render(NewsletterPage, {
      target,
      props: {
        data: { newsletter: { id: 'n', title: 'T', status: 'draft', scheduled_at: '2026-12-31T23:59' } } as never,
      },
    })
  },
  'e-mail settings': (target) => {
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
}

async function renderForm(name: string, width: number, base: number) {
  await vpage.viewport(width, 800)
  document.documentElement.lang = 'de'
  document.documentElement.style.setProperty('--base-font-size', `${base}px`)
  const host = document.createElement('div')
  host.style.width = `${width - SHELL_PADDING}px`
  document.body.append(host)
  added.push(host)
  FORMS[name](host)
  await document.fonts.ready
  await tick()
  await frame()
  const fields = Array.from(
    host.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select, textarea'),
  ).filter((el) => !NOT_TEXT.has(el.type) && el.getBoundingClientRect().width > 0)
  expect(fields.length, 'control: the form has text fields').toBeGreaterThan(0)
  return { host, fields }
}

/** The right edge of what the field stands in: inside the padding of its card, or of its form. */
function cardRight(field: HTMLElement): number {
  const card = field.parentElement!.closest<HTMLElement>('.rounded-md.border, .rounded-lg.border, form')
  expect(card, 'the field stands in a card or a form').not.toBeNull()
  const style = getComputedStyle(card!)
  return card!.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth)
}

/** Whether a date or number field is too narrow for its value. A select clips a long name by design. */
function isCutOff(field: HTMLInputElement | HTMLSelectElement): boolean {
  if (field.type === 'number') return field.scrollWidth > field.clientWidth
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

describe('with a coarse pointer no field of a form leaves its card', () => {
  afterEach(() => {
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
              cardRight(field) + 0.5,
            )
            // Staying inside by cutting the value off is no better.
            expect(isCutOff(field), `${label} is cut off`).toBe(false)
          }
          expect(host.scrollWidth, 'the content does not scroll sideways').toBeLessThanOrEqual(host.clientWidth)
          measured++
        })
      }
    }
  }

  for (const name of Object.keys(FORMS)) {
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
