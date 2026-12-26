// Struck and hidden words in HTML. The filter of rich text drops the marks and keeps the words, so
// whatever is struck or hidden is looked at before it.
//
// For a document this is a check: the text comes from a cleaned copy (documents/odt-clean), and a
// struck or hidden word in the converter's HTML means a mark was missed. It does not look into the
// <style> block. For text written in the app it is the removal itself.
import { JSDOM } from 'jsdom'

function parse(html: string): Document {
  const { window } = new JSDOM(html) as unknown as { window: { document: Document } }
  return window.document
}

/** The last value an inline style gives a property, lower case, without `!important`. */
function declared(element: Element, property: string): string | undefined {
  let value: string | undefined
  for (const declaration of (element.getAttribute('style') ?? '').split(';')) {
    const colon = declaration.indexOf(':')
    if (declaration.slice(0, colon).trim().toLowerCase() !== property) continue
    value = declaration.slice(colon + 1).replace(/!\s*important/i, '').trim().toLowerCase()
  }
  return value
}

/** What the element itself says about the line through its words; undefined: ask the parent. */
function struckBy(element: Element): boolean | undefined {
  if (element.matches('strike, s, del')) return true
  const line = [declared(element, 'text-decoration'), declared(element, 'text-decoration-line')].filter((v) => v !== undefined)
  return line.length ? line.some((v) => v.includes('line-through')) : undefined
}
/** The two ways to hide words, each with an answer of its own: not displayed, and not visible. */
const HIDDEN_BY = [
  (element: Element): boolean | undefined => {
    const display = declared(element, 'display')
    if (display === undefined) return element.hasAttribute('hidden') || undefined
    return display === 'none'
  },
  (element: Element): boolean | undefined => {
    const visibility = declared(element, 'visibility')
    return visibility === undefined ? undefined : visibility === 'hidden' || visibility === 'collapse'
  },
]

/** Is it struck, is it hidden in one way, in the other; undefined from the element itself: as around it. */
const QUESTIONS = [struckBy, ...HIDDEN_BY]

/** The answers for what stands directly in an element, given those of the element around it. */
const answersIn = (element: Element, around: readonly boolean[]) => QUESTIONS.map((says, i) => says(element) ?? around[i])

/**
 * The number of runs of struck and of hidden words; blank text does not count. One walk in document
 * order, without recursion: an element is met before what it holds, so its answers are there to be
 * handed on, and each element is asked once, however deep it stands.
 */
export function findMarkedText(html: string): { struck: number; hidden: number } {
  const document = parse(html)
  const root = document.documentElement
  const outermost = answersIn(root, QUESTIONS.map(() => false))
  const answers = new Map<Node, boolean[]>([[document.body, answersIn(document.body, outermost)]])
  const walker = document.createTreeWalker(document.body, 1 | 4 /* elements and text nodes */)
  let struck = 0
  let hidden = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const around = answers.get(node.parentNode!)!
    if (node.nodeType === 1) answers.set(node, answersIn(node as Element, around))
    else if (/\S/.test(node.nodeValue ?? '')) {
      const [isStruck, ...isHidden] = around
      if (isStruck) struck++
      if (isHidden.includes(true)) hidden++
    }
  }
  return { struck, hidden }
}

/** Elements that begin and end a line. */
const BLOCKS = new Set(
  ('address article aside blockquote caption dd div dl dt figure footer h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre ' +
    'section table tbody td tfoot th thead tr ul').split(' '),
)

/**
 * Removes elements. Where the blank between two words of a line was in them, one stays, so that the
 * words do not grow together. One pass over the text, without recursion: neither many neighbours nor
 * deep nesting count for more than their number.
 */
function takeOut(root: Element, goes: ReadonlySet<Node>) {
  /** Whether the line so far ends in a word. */
  let afterWord = false
  /** The place of a blank that went after that word; it is filled when a word follows in the line. */
  let gap: Text | undefined
  /** Where a block begins or ends, a line does. */
  const pass = (node: Node) => {
    if (!BLOCKS.has((node as Element).localName)) return
    afterWord = false
    gap = undefined
  }
  let node: Node | null = root.firstChild
  while (node) {
    pass(node)
    if (node.firstChild && !goes.has(node)) {
      node = node.firstChild
      continue
    }
    let parent: Node = node.parentNode!
    let next: Node | null = node.nextSibling
    if (goes.has(node)) {
      const element = node as Element
      if (afterWord && !gap && /\s/.test(element.textContent ?? '')) {
        gap = root.ownerDocument.createTextNode('')
        element.replaceWith(gap)
      } else element.remove()
    } else if (node.nodeType === 3 && node.nodeValue) {
      if (gap && /^\S/.test(node.nodeValue)) gap.data = ' '
      gap = undefined
      afterWord = /\S$/.test(node.nodeValue)
    }
    // the next sibling, or that of the element this was the last child of
    while (!next && parent !== root) {
      pass(parent)
      next = parent.nextSibling
      parent = parent.parentNode!
    }
    node = next
  }
}

/** The HTML without struck and hidden elements and their words, and without links left empty. */
export function removeMarkedText(html: string): string {
  const { body } = parse(html)
  const marked = new Set([...body.querySelectorAll('*')].filter((element) => struckBy(element) || HIDDEN_BY.some((says) => says(element))))
  if (!marked.size) return html
  takeOut(body, marked)
  takeOut(body, new Set([...body.querySelectorAll('a')].filter((link) => !/\S/.test(link.textContent ?? '') && !link.querySelector('img'))))
  return body.innerHTML
}
