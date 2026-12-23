/**
 * Text fields on a touch device are at least 16 px (real Chromium).
 *
 * A phone browser zooms the page when a text field with a smaller font gets focus. So with a coarse pointer every
 * text field, select and textarea is 16 px or more, at every text size setting, also where a utility class or a
 * component-scoped style asks for less. With a mouse the sizes stay as they are. The pointer is emulated through
 * the DevTools protocol and asserted in every case, so neither half can pass on the wrong device.
 */
import '../../../../app.css'
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { cdp, page as vpage } from 'vitest/browser'
import loginCss from '../../../../../../docker/keycloak/themes/gremion/login/resources/css/gremion.v2.css?raw'
import { Input } from '$lib/components/ui/input'
import { Select } from '$lib/components/ui/select'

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
