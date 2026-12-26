// Whether a run of text is struck through or hidden, as the styles of a text document say it. The
// levels go from the inside out: the nearest span, the spans around it, the paragraph, and last the
// default style of paragraphs. The first level that says something about the question decides; a
// style says what its parents say where it says nothing itself. Each element is asked once, and what
// is inside it starts from its answer.
import type { Document, Element } from '@xmldom/xmldom'
import { OdtRefusal } from './odf-package'

export const NS = {
  office: 'urn:oasis:names:tc:opendocument:xmlns:office:1.0',
  style: 'urn:oasis:names:tc:opendocument:xmlns:style:1.0',
  text: 'urn:oasis:names:tc:opendocument:xmlns:text:1.0',
  table: 'urn:oasis:names:tc:opendocument:xmlns:table:1.0',
  draw: 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0',
  svg: 'urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0',
  script: 'urn:oasis:names:tc:opendocument:xmlns:script:1.0',
  xlink: 'http://www.w3.org/1999/xlink',
  field: 'urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0',
  loext: 'urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0',
} as const

export type StyleFamily = 'text' | 'paragraph' | 'graphic'
/** The styles one level of a run names. */
export type StyleLevel = ReadonlyArray<{ readonly family: StyleFamily; readonly name: string }>
/** content.xml and styles.xml each have automatic styles of their own, with names that may repeat. */
export type XmlFile = 'content' | 'styles'

/** What the levels around a run say; undefined where none of them says anything. */
export interface Marks {
  readonly struck?: boolean
  readonly hidden?: boolean
}
export const UNSAID: Marks = {}

type Question = (properties: Element) => boolean | undefined

const struckThrough: Question = (properties) => {
  const line = properties.getAttributeNS(NS.style, 'text-line-through-style')
  const type = properties.getAttributeNS(NS.style, 'text-line-through-type')
  // the character or the width of a line says that there is one, where nothing says of which kind
  const drawn = ['text-line-through-text', 'text-line-through-width'].some((a) => properties.getAttributeNS(NS.style, a))
  if (!line && !type) return drawn || undefined
  return line !== 'none' && type !== 'none'
}
// "condition" cannot be read from the file: such text is treated as hidden
const notDisplayed: Question = (properties) => {
  const display = properties.getAttributeNS(NS.text, 'display')
  return display ? display !== 'true' : undefined
}

export function children(parent: Element | Document, namespace: string, name: string): Element[] {
  const found: Element[] = []
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    const element = node as Element
    if (node.nodeType === 1 && element.namespaceURI === namespace && element.localName === name) found.push(element)
  }
  return found
}

const styleKey = (family: string | null, name: string | null) => `${family} ${name}`

/** The styles of one container by family and name, with every definition where a name has several. */
function stylesIn(document: Document | undefined, container: string): Map<string, Element[]> {
  const map = new Map<string, Element[]>()
  if (!document?.documentElement) return map
  for (const list of children(document.documentElement, NS.office, container)) {
    for (const style of children(list, NS.style, 'style')) {
      const key = styleKey(style.getAttributeNS(NS.style, 'family'), style.getAttributeNS(NS.style, 'name'))
      const definitions = map.get(key)
      if (definitions) definitions.push(style)
      else map.set(key, [style])
    }
  }
  return map
}

export function odtStyles(content: Document, styles?: Document) {
  const automatic = { content: stylesIn(content, 'automatic-styles'), styles: stylesIn(styles, 'automatic-styles') }
  // of a common style the last definition counts
  const common = new Map([...stylesIn(styles, 'styles')].map(([key, definitions]) => [key, definitions.at(-1)!]))
  const defaults = styles?.documentElement
    ? children(styles.documentElement, NS.office, 'styles')
        .flatMap((list) => children(list, NS.style, 'default-style'))
        .filter((style) => style.getAttributeNS(NS.style, 'family') === 'paragraph')
    : []

  const said = (style: Element, question: Question): boolean | undefined => {
    for (const properties of children(style, NS.style, 'text-properties')) {
      const answer = question(properties)
      if (answer !== undefined) return answer
    }
    return undefined
  }

  // every run asks about its styles again, and a chain of parents can be long: each style once
  const known = new Map<Question, Map<Element, boolean | undefined>>([[struckThrough, new Map()], [notDisplayed, new Map()]])

  /** What a style or else its parents say. */
  const resolve = (first: Element | undefined, family: StyleFamily, question: Question): boolean | undefined => {
    const answered = known.get(question)!
    const seen = new Set<Element>()
    let answer: boolean | undefined
    for (let style = first; style; ) {
      if (answered.has(style)) {
        answer = answered.get(style)
        break
      }
      if (seen.has(style)) throw new OdtRefusal('unreadable')
      seen.add(style)
      answer = said(style, question)
      if (answer !== undefined) break
      const parent = style.getAttributeNS(NS.style, 'parent-style-name')
      style = parent ? common.get(styleKey(family, parent)) : undefined
    }
    for (const style of seen) answered.set(style, answer)
    return answer
  }

  // the answers of the automatic styles by name, worked out once however many definitions it has
  const named = new Map<Question, Map<Element[], boolean | undefined>>([[struckThrough, new Map()], [notDisplayed, new Map()]])

  /**
   * What the style of a name says. Where an automatic style is defined more than once: yes where one
   * definition says so, or else what is around where one of them says nothing.
   */
  const ofName = (file: XmlFile, family: StyleFamily, name: string, question: Question): boolean | undefined => {
    const key = styleKey(family, name)
    const definitions = automatic[file].get(key)
    if (!definitions) return resolve(common.get(key), family, question)
    const answered = named.get(question)!
    if (!answered.has(definitions)) {
      const answers = definitions.map((style) => resolve(style, family, question))
      answered.set(definitions, answers.includes(true) ? true : answers.includes(undefined) ? undefined : false)
    }
    return answered.get(definitions)
  }

  const ofLevel = (file: XmlFile, level: StyleLevel, question: Question): boolean | undefined => {
    const answers = level.map(({ family, name }) => ofName(file, family, name, question))
    // where the styles of one level disagree, the text is left out rather than kept
    if (answers.includes(true)) return true
    return answers.includes(false) ? false : undefined
  }

  const byDefault = (question: Question) => defaults.some((style) => said(style, question) === true)
  const struckByDefault = byDefault(struckThrough)
  const hiddenByDefault = byDefault(notDisplayed)

  // what a paragraph has that names no style
  const standard = [...common.values()].find(
    (style) => style.getAttributeNS(NS.style, 'name') === 'Standard' && style.getAttributeNS(NS.style, 'family') === 'paragraph',
  )
  const unnamed: Marks = { struck: resolve(standard, 'paragraph', struckThrough), hidden: resolve(standard, 'paragraph', notDisplayed) }

  return {
    /** The marks inside a paragraph that names no style: those of the shape it stands in come first. */
    withinUnnamed: (around: Marks): Marks => ({ struck: around.struck ?? unnamed.struck, hidden: around.hidden ?? unnamed.hidden }),
    /** The marks inside an element that names the styles of one level and stands within `around`. */
    within: (file: XmlFile, level: StyleLevel, around: Marks): Marks => ({
      struck: ofLevel(file, level, struckThrough) ?? around.struck,
      hidden: ofLevel(file, level, notDisplayed) ?? around.hidden,
    }),
    isStruck: (marks: Marks) => marks.struck ?? struckByDefault,
    isHidden: (marks: Marks) => marks.hidden ?? hiddenByDefault,
    /** The automatic paragraph style of that name in one file; the last one, where it is defined twice. */
    automaticParagraph: (file: XmlFile, name: string): Element | undefined => automatic[file].get(styleKey('paragraph', name))?.at(-1),
  }
}
