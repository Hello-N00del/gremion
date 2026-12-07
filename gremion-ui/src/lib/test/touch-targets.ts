/**
 * Touch-target measurement for the browser (real Chromium) suites.
 *
 * Operator rule: below 640 px every control has a 44 x 44 CSS px hit area. A
 * suite mounts a page at 375 px and asks `undersizedTargets(root)` which
 * visible interactive elements fall short; the answer must be empty.
 *
 * What counts as a target:
 *  - links, buttons, selects, textareas, summaries, and inputs the person can see
 *  - `role=button|link|tab|menuitem|switch|option` and `tabindex=0` widgets
 *  - a checkbox or radio inside a <label> is measured as that label (the label is what a finger hits)
 *
 * What does not:
 *  - hidden elements (display none, visibility hidden, no layout box) and visually hidden helpers
 *    (the skip link is 1 x 1 until it is focused)
 *  - an inline link inside running text (WCAG 2.5.8 exempts it)
 *  - a native input that only backs a custom control (opacity 0, pointer-events none)
 */
export const MIN_TARGET_PX = 44

const SELECTOR = [
  'a[href]',
  'button',
  'select',
  'textarea',
  'summary',
  'input:not([type="hidden"])',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="switch"]',
  '[role="option"]',
  '[tabindex="0"]',
].join(',')

function isShown(el: Element): boolean {
  if (el.getClientRects().length === 0) return false
  for (let n: Element | null = el; n; n = n.parentElement) {
    const cs = getComputedStyle(n)
    if (cs.display === 'none' || cs.visibility === 'hidden') return false
  }
  return true
}

function isVisuallyHidden(el: Element): boolean {
  const cs = getComputedStyle(el)
  const r = el.getBoundingClientRect()
  if (cs.opacity === '0' && cs.pointerEvents === 'none') return true
  return r.width <= 1 || r.height <= 1
}

/** An inline link or button inside a sentence: its line box is the text's, not a control's. */
function isInlineInText(el: Element): boolean {
  if (getComputedStyle(el).display !== 'inline') return false
  const parent = el.parentElement
  if (!parent) return false
  for (const node of parent.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '') return true
  }
  return false
}

export function describeTarget(el: Element, r: DOMRect): string {
  const cls = typeof el.className === 'string' ? el.className.replace(/\bsvelte-\w+\b/g, '').trim().replace(/\s+/g, '.') : ''
  const label = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 28)
  return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''} "${label}" ${r.width.toFixed(1)}x${r.height.toFixed(1)}`
}

export interface TargetOptions {
  min?: number
  /** Elements to leave out, e.g. a fixture's own buttons. */
  ignore?: (el: Element) => boolean
}

/** The interactive elements under `root` smaller than `min` in either dimension, as readable strings. */
export function undersizedTargets(root: ParentNode, options: TargetOptions = {}): string[] {
  const min = options.min ?? MIN_TARGET_PX
  const seen = new Set<Element>()
  const out: string[] = []
  for (const found of root.querySelectorAll(SELECTOR)) {
    if (!isShown(found) || (isVisuallyHidden(found) && !(found instanceof HTMLInputElement && found.closest("label")))) continue
    if (options.ignore?.(found)) continue
    const label = found instanceof HTMLInputElement && (found.type === 'checkbox' || found.type === 'radio') ? found.closest('label') : null
    const el = label ?? found
    if (seen.has(el)) continue
    seen.add(el)
    if (isInlineInText(el)) continue
    const r = el.getBoundingClientRect()
    if (r.width + 0.01 < min || r.height + 0.01 < min) out.push(describeTarget(el, r))
  }
  return out
}

/** Operator rule below 640 px: a text control is at least 16 px (a smaller one makes the phone browser zoom in on focus). */
export const MIN_INPUT_FONT_PX = 16

const NON_TEXT_INPUT = /^(checkbox|radio|range|file|button|submit|reset|image|color|hidden)$/

function textControls(root: ParentNode): Element[] {
  return [...root.querySelectorAll('input, select, textarea')].filter(
    (el) => !(el instanceof HTMLInputElement && NON_TEXT_INPUT.test(el.type)) && isShown(el) && !isVisuallyHidden(el),
  )
}

/** The visible text inputs, selects and textareas under `root` whose font is under `min` px, as readable strings. */
export function smallTextControls(root: ParentNode, min = MIN_INPUT_FONT_PX): string[] {
  const out: string[] = []
  for (const el of textControls(root)) {
    const px = parseFloat(getComputedStyle(el).fontSize)
    if (px + 0.01 < min) out.push(`${describeTarget(el, el.getBoundingClientRect())} font ${px}px`)
  }
  return out
}

/** How many text controls were looked at, so a suite that found none cannot pass vacuously. */
export function countTextControls(root: ParentNode): number {
  return textControls(root).length
}

/** How many targets were looked at: a suite that measured nothing passes vacuously. */
export function countTargets(root: ParentNode): number {
  let n = 0
  for (const el of root.querySelectorAll(SELECTOR)) if (isShown(el) && !isVisuallyHidden(el)) n++
  return n
}
