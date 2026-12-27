/**
 * Self-contained modal a11y action (no external focus-trap dependency).
 *
 * Applied to the dialog container element while a modal dialog is open, it:
 *  - moves focus into the dialog on open (first focusable element, else the
 *    container itself) and restores focus to the previously focused element
 *    (the trigger) on close/unmount;
 *  - traps Tab / Shift+Tab within the dialog so keyboard focus cannot escape
 *    to the page behind it (trapFocus, also usable on its own). Elements marked
 *    `data-modal-companion` outside the dialog belong to the round, and Escape
 *    pressed in one of them reaches the dialog;
 *  - locks background scrolling: it freezes the document body and the app's
 *    main scroll container, and swallows wheel/touchmove that would otherwise
 *    bleed through to content behind the scrim. A gesture over something that
 *    scrolls inside the dialog passes, so a tall dialog can be scrolled.
 *
 * Multiple stacked modals are reference-counted so the scroll lock is only
 * released once the last one closes.
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'audio[controls]',
  'video[controls]',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function isVisible(el: HTMLElement): boolean {
  // Skip elements explicitly hidden via the `hidden` attribute or display/visibility.
  // (offsetParent / getClientRects aren't reliable in jsdom, so we read computed style.)
  if (el.hidden || el.closest('[hidden]')) return false
  // An inert element cannot take focus (the nav drawer makes everything outside it inert).
  if (el.closest('[inert]')) return false
  const style = typeof window !== 'undefined' ? window.getComputedStyle(el) : null
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return false
  return true
}

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisible)
}

/** Marks something outside the dialog that stays usable while it is open (the sign-in-again notice). It takes no focus by itself. */
const COMPANION_SELECTOR = '[data-modal-companion]'

/** The open focus traps, the top one last. */
const traps: HTMLElement[] = []

/**
 * Svelte action: Tab and Shift+Tab go round the dialog and then its companions. A dialog that brings its own scroll handling and focus on open
 * can use this alone; `modal` includes it.
 */
export function trapFocus(node: HTMLElement) {
  traps.push(node)

  function onTab(event: KeyboardEvent) {
    const inside = getFocusable(node)
    // looked up on each Tab: a companion may appear while the dialog is open
    const companions = Array.from(document.querySelectorAll<HTMLElement>(COMPANION_SELECTOR)).flatMap(getFocusable)
    if (inside.length === 0 && companions.length === 0) {
      // Nothing focusable inside — keep focus on the container itself.
      event.preventDefault()
      node.focus()
      return
    }
    const back = event.shiftKey
    const current = document.activeElement as HTMLElement
    const at = companions.indexOf(current)
    let target: HTMLElement | undefined
    if (at !== -1) {
      target = back ? (companions[at - 1] ?? inside.at(-1) ?? companions.at(-1)) : (companions[at + 1] ?? inside[0] ?? companions[0])
    } else if (current === node || !node.contains(current)) {
      target = back ? (inside.at(-1) ?? companions.at(-1)) : (inside[0] ?? companions[0])
    } else if (back && current === inside[0]) {
      target = companions.at(-1) ?? inside.at(-1)
    } else if (!back && current === inside.at(-1)) {
      target = companions[0] ?? inside[0]
    }
    // anywhere else in the dialog the browser's own step is right
    if (!target) return
    event.preventDefault()
    target.focus()
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Tab') onTab(event)
  }

  // A key pressed in a companion, or after the focused control has gone, does not pass through the dialog.
  function onOutsideKeydown(event: KeyboardEvent) {
    if (traps.at(-1) !== node) return
    const from = event.target
    if (from !== document.body && !(from instanceof Element && from.closest(COMPANION_SELECTOR))) return
    if (event.key === 'Tab') {
      onTab(event)
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    }
  }

  node.addEventListener('keydown', onKeydown)
  document.addEventListener('keydown', onOutsideKeydown)

  return {
    destroy() {
      const i = traps.lastIndexOf(node)
      if (i !== -1) traps.splice(i, 1)
      node.removeEventListener('keydown', onKeydown)
      document.removeEventListener('keydown', onOutsideKeydown)
    },
  }
}

// Reference-count the scroll lock so stacked dialogs don't clobber each other's
// restore values.
let scrollLockCount = 0
let savedBodyOverflow = ''
let savedMainOverflow = ''
let mainScroller: HTMLElement | null = null
const openDialogs = new Set<Element>()

function canScroll(el: Element): boolean {
  const { overflowX, overflowY } = window.getComputedStyle(el)
  const scrollable = /^(auto|scroll)$/
  return (
    (el.scrollHeight > el.clientHeight && scrollable.test(overflowY)) ||
    (el.scrollWidth > el.clientWidth && scrollable.test(overflowX))
  )
}

/** True when `target` lies in an open dialog and it, or a box between it and the dialog, scrolls. */
function scrollsInDialog(target: EventTarget | null): boolean {
  let scrolls = false
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    scrolls ||= canScroll(el)
    if (openDialogs.has(el)) return scrolls
  }
  return false
}

function preventScroll(event: Event) {
  if (!scrollsInDialog(event.target)) event.preventDefault()
}

function lockScroll() {
  scrollLockCount += 1
  if (scrollLockCount > 1) return

  savedBodyOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'

  // The app's actual scroll container is <main id="main-content">; freeze it too
  // so the content behind the scrim cannot scroll.
  mainScroller = document.getElementById('main-content')
  if (mainScroller) {
    savedMainOverflow = mainScroller.style.overflow
    mainScroller.style.overflow = 'hidden'
  }

  // Belt-and-braces: stop wheel/touch from reaching elements behind the scrim
  // (e.g. when the pointer is over the scrim itself rather than the dialog).
  document.addEventListener('wheel', preventScroll, { passive: false })
  document.addEventListener('touchmove', preventScroll, { passive: false })
}

function unlockScroll() {
  scrollLockCount -= 1
  if (scrollLockCount > 0) return
  scrollLockCount = 0

  document.body.style.overflow = savedBodyOverflow
  if (mainScroller) {
    mainScroller.style.overflow = savedMainOverflow
    mainScroller = null
  }
  document.removeEventListener('wheel', preventScroll)
  document.removeEventListener('touchmove', preventScroll)
}

export interface ModalActionOptions {
  /** When false the action is inert (no focus trap / scroll lock). Default true. */
  enabled?: boolean
}

/**
 * Svelte action: use:modal on the dialog container.
 *
 * The container is only mounted while the dialog is open, so the action's
 * lifecycle (mount -> destroy) maps directly onto open -> close.
 */
export function modal(node: HTMLElement, options: ModalActionOptions = {}) {
  let enabled = options.enabled ?? true
  let active = false
  // Element that had focus before the dialog opened — restored on close.
  const previouslyFocused = document.activeElement as HTMLElement | null

  let trap: ReturnType<typeof trapFocus> | undefined

  function activate() {
    if (active) return
    active = true
    openDialogs.add(node)
    lockScroll()
    trap = trapFocus(node)
    // Move focus into the dialog: first focusable element, else the container.
    const focusable = getFocusable(node)
    const target = focusable[0] ?? node
    // Defer to ensure the element is laid out and focusable.
    queueMicrotask(() => target.focus())
  }

  function deactivate() {
    if (!active) return
    active = false
    openDialogs.delete(node)
    trap?.destroy()
    unlockScroll()
    // Restore focus to the trigger if it's still in the DOM.
    if (previouslyFocused && document.contains(previouslyFocused)) {
      previouslyFocused.focus()
    }
  }

  if (enabled) activate()

  return {
    update(newOptions: ModalActionOptions = {}) {
      enabled = newOptions.enabled ?? true
      if (enabled && !active) activate()
      else if (!enabled && active) deactivate()
    },
    destroy() {
      deactivate()
    },
  }
}
