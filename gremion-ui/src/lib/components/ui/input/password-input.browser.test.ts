/**
 * PasswordInput (issue 222), real Chromium: the button that shows and hides a password.
 */
import '../../../../app.css'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'
import { userEvent } from 'vitest/browser'
import PasswordInput from './password-input.svelte'

const SHOW = 'Passwort anzeigen'
const HIDE = 'Passwort verbergen'

beforeEach(() => {
  document.documentElement.lang = 'de'
})

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

/** The field inside a real <form>; the form never navigates, it counts its submits. */
function mount(props: Record<string, unknown> = {}) {
  const form = document.createElement('form')
  let submits = 0
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    submits++
  })
  document.body.appendChild(form)
  render(PasswordInput, { target: form, props: { id: 'pw', autocomplete: 'current-password', ...props } })
  const input = form.querySelector('input')!
  const button = form.querySelector('button')!
  return { form, input, button, submits: () => submits }
}

const name = (button: HTMLButtonElement) => button.getAttribute('aria-label')

describe('PasswordInput', () => {
  test('starts hidden, with a button that names what it does and points at the field', () => {
    const { input, button } = mount()
    expect(input.type).toBe('password')
    expect(input.id).toBe('pw')
    expect(button.type).toBe('button')
    expect(name(button)).toBe(SHOW)
    expect(button.getAttribute('aria-controls')).toBe('pw')
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  })

  test('gives the field an id of its own when none is passed', () => {
    const { input, button } = mount({ id: undefined })
    expect(input.id).not.toBe('')
    expect(button.getAttribute('aria-controls')).toBe(input.id)
  })

  test('a click shows the text, a second click hides it; value and autocomplete stay', async () => {
    const { input, button, submits } = mount({ value: 'geheim-123' })

    await userEvent.click(button)
    expect(input.type).toBe('text')
    expect(name(button)).toBe(HIDE)
    expect(input.value).toBe('geheim-123')
    expect(input.getAttribute('autocomplete')).toBe('current-password')

    await userEvent.click(button)
    expect(input.type).toBe('password')
    expect(name(button)).toBe(SHOW)
    expect(input.value).toBe('geheim-123')
    expect(submits()).toBe(0)
  })

  test('the cursor stays where it was and the field keeps the focus on a click', async () => {
    const { input, button } = mount()
    await userEvent.type(input, 'abcdef')
    input.setSelectionRange(2, 4)

    await userEvent.click(button)
    expect(input.type).toBe('text')
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 4])
    expect(document.activeElement).toBe(input)

    await userEvent.click(button)
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 4])
  })

  test('works with the keyboard alone and does not submit the form', async () => {
    const { input, button, submits } = mount()
    input.focus()
    await userEvent.tab()
    expect(document.activeElement).toBe(button)
    expect(getComputedStyle(button).boxShadow).not.toBe('none')

    await userEvent.keyboard('{Enter}')
    expect(input.type).toBe('text')
    await userEvent.keyboard(' ')
    expect(input.type).toBe('password')
    expect(submits()).toBe(0)
  })

  test('hides the text again, at once, when the form is submitted', async () => {
    const { form, input, button, submits } = mount({ value: 'geheim-123' })
    await userEvent.click(button)
    expect(input.type).toBe('text')

    form.requestSubmit()
    // Synchronous: a native submit leaves the page before a later update would run.
    expect(input.type).toBe('password')
    expect(submits()).toBe(1)
    await expect.poll(() => name(button)).toBe(SHOW)
  })

  test('the button is at least 44 x 44 px, inside the field, and the text never runs under it', () => {
    const { input, button } = mount({ class: 'px-3' })
    const field = input.getBoundingClientRect()
    const target = button.getBoundingClientRect()
    expect(target.width).toBeGreaterThanOrEqual(44)
    expect(target.height).toBeGreaterThanOrEqual(44)
    expect(Math.abs(target.right - field.right)).toBeLessThan(1)
    expect(parseFloat(getComputedStyle(input).paddingRight)).toBeGreaterThanOrEqual(target.width)
  })

  test('a disabled field has a disabled button', () => {
    const { button } = mount({ disabled: true })
    expect(button.disabled).toBe(true)
  })
})
