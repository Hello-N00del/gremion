// modules/handover/app/lib/components/handover/phone-rules.ts
//
// Test helper (imported by the component tests, never by a screen): pins the phone rules of the handover
// components against the component's OWN <style> block. jsdom does not apply a scoped style sheet, so the
// computed style is not an answer; the rule is read from the source and tied to the rendered elements by class.
//
//   - a text input, textarea or select has font-size: 16px (iOS zooms the page into anything smaller)
//   - a button, a link and a label around a checkbox or radio is a touch target: min-height: var(--touch-target-min)
//
// The rules must hold on every viewport, so a rule inside an @media block does not count: the helper refuses a
// component whose style sheet uses a media query for these properties by simply not seeing the rule.

const FONT_SIZE = '16px'
const TOUCH = 'var(--touch-target-min)'

/** The declarations of every top-level rule of the `<style>` block of `source` that lists `selector`. */
function declarationsOf(source: string, selector: string): Map<string, string> {
  const style = /<style[^>]*>([\s\S]*?)<\/style>/.exec(source)?.[1] ?? ''
  const css = style.replace(/\/\*[\s\S]*?\*\//g, '')
  const out = new Map<string, string>()
  let depth = 0
  let head = ''
  let body = ''
  for (const ch of css) {
    if (ch === '{') {
      depth += 1
      if (depth === 1) {
        body = ''
        continue
      }
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        const selectors = head.split(',').map((s) => s.trim())
        if (!head.trim().startsWith('@') && selectors.includes(selector)) {
          for (const decl of body.split(';')) {
            const at = decl.indexOf(':')
            if (at > 0) out.set(decl.slice(0, at).trim(), decl.slice(at + 1).trim())
          }
        }
        head = ''
        body = ''
        continue
      }
    }
    if (depth === 0) head += ch
    else body += ch
  }
  return out
}

function hasRule(sources: readonly string[], classes: readonly string[], property: string, value: string): boolean {
  return classes.some((c) => sources.some((source) => declarationsOf(source, `.${c}`).get(property) === value))
}

const TEXT_INPUT = 'textarea, select, input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=button]):not([type=submit])'

/**
 * Every rendered element the phone rules apply to and does not meet them, described; [] when all do. `source` is
 * the component's file, or the files of the component and the child components it renders.
 */
export function phoneRuleViolations(container: Element, source: string | readonly string[]): string[] {
  const sources = typeof source === 'string' ? [source] : source
  const out: string[] = []
  const describe = (el: Element): string => `<${el.tagName.toLowerCase()} class="${el.getAttribute('class') ?? ''}">`
  for (const el of container.querySelectorAll(TEXT_INPUT)) {
    if (!hasRule(sources, [...el.classList], 'font-size', FONT_SIZE)) out.push(`${describe(el)} has no font-size: ${FONT_SIZE} rule`)
  }
  const targets = [...container.querySelectorAll('button, a[href]')]
  for (const box of container.querySelectorAll('input[type=checkbox], input[type=radio]')) {
    const label = box.closest('label')
    if (label) targets.push(label)
    else out.push(`${describe(box)} is not inside a label (no touch target)`)
  }
  for (const el of targets) {
    if (!hasRule(sources, [...el.classList], 'min-height', TOUCH)) out.push(`${describe(el)} has no min-height: ${TOUCH} rule`)
  }
  return out
}

/** For the helper's own test: the declarations of one selector. */
export const cssDeclarations = declarationsOf
