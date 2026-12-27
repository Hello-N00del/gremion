import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { modal } from './modal'

/**
 * The modal action is framework-agnostic (operates on a raw DOM node), so we can
 * drive it directly in jsdom without mounting a Svelte component.
 */

function makeDialog(html: string): { container: HTMLElement; cleanup: () => void } {
  const container = document.createElement('div')
  container.setAttribute('role', 'dialog')
  container.tabIndex = -1
  container.innerHTML = html
  document.body.appendChild(container)
  return {
    container,
    cleanup: () => container.remove(),
  }
}

describe('modal action', () => {
  let trigger: HTMLButtonElement

  beforeEach(() => {
    document.body.innerHTML = ''
    document.body.style.overflow = ''
    // A trigger button that holds focus before the dialog opens.
    trigger = document.createElement('button')
    trigger.textContent = 'open'
    document.body.appendChild(trigger)
    trigger.focus()
  })

  afterEach(() => {
    document.body.innerHTML = ''
    document.body.style.overflow = ''
  })

  it('locks body scroll while active and restores it on destroy', () => {
    const { container } = makeDialog('<button>ok</button>')
    const action = modal(container)
    expect(document.body.style.overflow).toBe('hidden')

    action.destroy()
    expect(document.body.style.overflow).toBe('')
  })

  it('moves focus to the first focusable element on activate', async () => {
    const { container } = makeDialog('<button id="first">first</button><button>second</button>')
    const action = modal(container)
    // focus is deferred via queueMicrotask
    await Promise.resolve()
    expect(document.activeElement?.id).toBe('first')
    action.destroy()
  })

  it('focuses the container itself when there is nothing focusable inside', async () => {
    const { container } = makeDialog('<p>just text</p>')
    const action = modal(container)
    await Promise.resolve()
    expect(document.activeElement).toBe(container)
    action.destroy()
  })

  it('restores focus to the trigger on destroy', async () => {
    const { container } = makeDialog('<button>ok</button>')
    const action = modal(container)
    await Promise.resolve()
    action.destroy()
    expect(document.activeElement).toBe(trigger)
  })

  it('wraps focus from last to first element on Tab', () => {
    const { container } = makeDialog('<button id="a">a</button><button id="b">b</button>')
    const action = modal(container)
    const last = container.querySelector<HTMLButtonElement>('#b')!
    last.focus()

    const evt = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    container.dispatchEvent(evt)

    expect(evt.defaultPrevented).toBe(true)
    expect(document.activeElement?.id).toBe('a')
    action.destroy()
  })

  it('wraps focus from first to last element on Shift+Tab', () => {
    const { container } = makeDialog('<button id="a">a</button><button id="b">b</button>')
    const action = modal(container)
    const first = container.querySelector<HTMLButtonElement>('#a')!
    first.focus()

    const evt = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    container.dispatchEvent(evt)

    expect(evt.defaultPrevented).toBe(true)
    expect(document.activeElement?.id).toBe('b')
    action.destroy()
  })

  it('reference-counts the scroll lock across stacked dialogs', () => {
    const a = makeDialog('<button>a</button>')
    const b = makeDialog('<button>b</button>')
    const actionA = modal(a.container)
    const actionB = modal(b.container)
    expect(document.body.style.overflow).toBe('hidden')

    // Closing one still leaves the lock in place for the other.
    actionA.destroy()
    expect(document.body.style.overflow).toBe('hidden')

    actionB.destroy()
    expect(document.body.style.overflow).toBe('')
  })
})

// A companion is something outside the dialog that belongs to it while it is open (the sign-in-again notice). It is marked with
// data-modal-companion and may appear after the dialog.
describe('modal action: companions', () => {
  let dialog: HTMLElement
  let action: ReturnType<typeof modal>

  const el = (id: string) => document.getElementById(id)!

  function press(key: string, from: Element = document.activeElement!, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    from.dispatchEvent(event)
    return event
  }
  const tab = (from: string) => {
    el(from).focus()
    press('Tab')
    return document.activeElement?.id
  }
  const shiftTab = (from: string) => {
    el(from).focus()
    press('Tab', el(from), { shiftKey: true })
    return document.activeElement?.id
  }

  function addCompanion() {
    const box = document.createElement('div')
    box.setAttribute('data-modal-companion', '')
    box.innerHTML = '<button id="again">again</button><button id="close">close</button>'
    document.body.appendChild(box)
    return box
  }

  beforeEach(() => {
    document.body.innerHTML = '<button id="page">page</button>'
    dialog = makeDialog('<button id="a">a</button><button id="b">b</button>').container
    action = modal(dialog)
  })

  afterEach(() => {
    action.destroy()
    document.body.innerHTML = ''
  })

  it('without one, Tab goes round inside the dialog', () => {
    expect(tab('b')).toBe('a')
    expect(shiftTab('a')).toBe('b')
  })

  it('takes no focus when one appears', async () => {
    await Promise.resolve()
    addCompanion()
    expect(document.activeElement?.id).toBe('a')
  })

  it('with one, Tab goes from the dialog into it and back', () => {
    addCompanion()
    expect(tab('b')).toBe('again')
    expect(tab('close')).toBe('a')
    expect(shiftTab('a')).toBe('close')
    expect(shiftTab('again')).toBe('b')
  })

  it('passes over a companion made inert (the nav drawer marks everything outside it inert)', () => {
    addCompanion().setAttribute('inert', '')
    expect(tab('b')).toBe('a')
    expect(shiftTab('a')).toBe('b')
  })

  it('steps between the controls of the companion', () => {
    addCompanion()
    expect(tab('again')).toBe('close')
    expect(shiftTab('close')).toBe('again')
  })

  it('brings Tab back into the dialog when the focused control has gone', () => {
    const box = addCompanion()
    el('close').focus()
    box.remove()
    expect(document.activeElement).toBe(document.body)
    press('Tab', document.body)
    expect(document.activeElement?.id).toBe('a')
  })

  it.each(['again', 'body'])('Escape from %s reaches the dialog, once', (where) => {
    addCompanion()
    const onDialog = vi.fn()
    const onWindow = vi.fn()
    dialog.addEventListener('keydown', onDialog)
    window.addEventListener('keydown', onWindow)
    press('Escape', where === 'body' ? document.body : el(where))
    expect(onDialog).toHaveBeenCalledTimes(1)
    expect(onDialog.mock.calls[0][0].key).toBe('Escape')
    expect(onWindow).toHaveBeenCalledTimes(1)
    window.removeEventListener('keydown', onWindow)
  })

  it('leaves keys elsewhere on the page alone', () => {
    const onDialog = vi.fn()
    dialog.addEventListener('keydown', onDialog)
    el('page').focus()
    expect(press('Tab').defaultPrevented).toBe(false)
    press('Escape')
    expect(onDialog).not.toHaveBeenCalled()
  })

  it('with stacked dialogs only the top one answers', () => {
    addCompanion()
    const top = makeDialog('<button id="c">c</button>').container
    const onBelow = vi.fn()
    const onTop = vi.fn()
    dialog.addEventListener('keydown', onBelow)
    top.addEventListener('keydown', onTop)
    const above = modal(top)
    el('again').focus()
    press('Escape')
    expect([onBelow.mock.calls.length, onTop.mock.calls.length]).toEqual([0, 1])
    expect(tab('close')).toBe('c')
    above.destroy()
    expect(tab('close')).toBe('a')
  })

  it('stops listening once the dialog is closed', () => {
    addCompanion()
    action.destroy()
    el('close').focus()
    expect(press('Tab').defaultPrevented).toBe(false)
  })
})

