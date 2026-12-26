// The copy of a text document that is converted when minutes are published. It is made from the
// bytes of the draft alone, without network, database, clock or chance, so the same draft gives the
// same bytes, which the preview and the publish compare.
//
// Left out: comments, tracked deletions, struck and hidden text, scripts, links to content elsewhere,
// document properties and stored versions, and, once words were left out, the places that can hold a
// copy of them (indexes, cross references, the chapter name, links into the document). Paragraphs,
// headings, list items, rows and cells stay, so no number moves. Embedded objects are refused,
// because what they hold cannot be looked through.
//
// The draft itself stays as it is, as the body's own record; only this copy reaches a converter.
import { DOMParser, XMLSerializer, type Document, type Element, type Node, type Text } from '@xmldom/xmldom'
import type { LeftOut } from '$lib/governance/public-preview'
import { OdtRefusal, readPackage, writePackage, type OdtRefusalReason } from './odf-package'
import { NS, UNSAID, children, odtStyles, type Marks, type StyleLevel, type XmlFile } from './odt-styles'

declare const cleanedBy: unique symbol
/** Bytes that cleanOdt made. The converters take nothing else. */
export type CleanOdt = Buffer & { readonly [cleanedBy]: true }

// The memory a document takes grows with what the parser makes of it, and only a little with its size.
// Each element, attribute, piece of text, comment and reference needs at least one of the characters
// < > = & of its own, so their number bounds all of them. It is counted over content.xml, styles.xml
// and settings.xml together, because the three are held at the same time. A formatted run takes five:
// the limit is about 40,000 formatted runs.
//
// Measured on 26 December 2026 with documents at this limit, filled up to 10 MB with text: the ones that
// took the most needed a heap of 288 MB and 460 MB in the whole process. Node takes a heap of about
// 512 MB where a container has 1 GB, and the app needs its part of it. Each took up to 3 seconds. The time
// grows with the size of a file and not with its depth: each element is asked about its styles once.
const MAX_MARKUP = 200_000
// Quotes, tabs and line ends: those inside an attribute or a text are replaced one by one, which takes
// memory as well. An attribute has two quotes around it.
const MAX_REPLACED = 2 * MAX_MARKUP
const MAX_DEPTH = 200
const MAX_NAMES = 32
// The converter writes about 50. Each name of an element or attribute is looked up among them.
const MAX_NAMESPACES = 500
// The longest one of the converter has about 90. A declaration is written again on each element that
// uses it, where the element that declared it is not kept.
const MAX_NAMESPACE_LENGTH = 200

const ELEMENT = 1
const TEXT = 3
const CDATA = 4
const PI = 7
const COMMENT = 8

type Reason = 'deleted' | 'struck' | 'hidden'

const set = (names: string) => new Set(names.split(' '))
const CELLS = set('table-cell covered-table-cell')
const EMBEDDED = set('object object-ole plugin applet floating-frame')
/** Fields that show a property of the file or name its writer; meta.xml is left behind. */
const PROPERTY_FIELDS = set(
  'title subject keywords description initial-creator creator author-name author-initials user-defined ' +
    'creation-date creation-time modification-date modification-time print-date print-time printed-by ' +
    'editing-duration editing-cycles template-name file-name',
)
/** Fields that give a variable its value, and all fields that work with variables. */
const SETTERS = set('variable-set variable-input')
const VARIABLE_FIELDS = set('variable-set variable-input variable-get expression')
/** Inline elements of the text namespace whose content is judged run by run. */
const INLINE = set('span a ruby ruby-base ruby-text meta meta-field')
/** The value a table cell holds beside its words, as attributes of the office namespace. */
const CELL_VALUES = [...set('value-type value currency date-value time-value boolean-value string-value')]
/** Elements that show nothing by themselves. */
const BLANKS = set('s tab line-break')
const INDEXES = set('table-of-content illustration-index table-index object-index user-index alphabetical-index bibliography')
const REFERENCES = set('bookmark-ref reference-ref sequence-ref note-ref')
/** Formats of a cross reference that show a number or a place, and none of the words it points at. */
const NUMBER_FORMATS = set('page number number-no-superior number-all-superior direction value')
/** Fields that show the value of a user field declaration. */
const USER_FIELDS = set('user-field-get user-field-input')
const INDEX_MARKS = set(
  'toc-mark toc-mark-start toc-mark-end user-index-mark user-index-mark-start user-index-mark-end ' +
    'alphabetical-index-mark alphabetical-index-mark-start alphabetical-index-mark-end',
)
const MARKS = new Set([...INDEX_MARKS, ...set('bookmark bookmark-start bookmark-end reference-mark reference-mark-start reference-mark-end soft-page-break')])

type Changes = Map<string, { deletion: boolean; words: boolean }>

function refuse(reason: OdtRefusalReason): never {
  throw new OdtRefusal(reason)
}

const isElement = (node: Node): node is Element => node.nodeType === ELEMENT
const isText = (node: Node): node is Text => node.nodeType === TEXT || node.nodeType === CDATA
const is = (element: Element, namespace: string, names: Set<string> | string) =>
  element.namespaceURI === namespace && (typeof names === 'string' ? element.localName === names : names.has(element.localName!))
// The parsed tree is not changed: to remove or move a child makes this XML library number all its
// siblings again, which takes the square of the time where many go. A node is marked instead, every
// reading here follows the marks, and the file is written from a copy of what is left.
const removed = new WeakSet<Node>()
const unwrapped = new WeakSet<Node>()
const remove = (node: Node) => void removed.add(node)
/** Puts the children of an element in its place. */
const unwrap = (element: Element) => void unwrapped.add(element)

/**
 * The children of a node that are left, with those of unwrapped elements in their place. Without
 * recursion: elements unwrapped within one another cost no more than their number.
 */
function* childrenOf(node: Node): Generator<Node> {
  let child = node.firstChild
  while (child) {
    if (!removed.has(child)) {
      if (!unwrapped.has(child)) yield child
      else if (child.firstChild) {
        child = child.firstChild
        continue
      }
    }
    // the next sibling, or that of the unwrapped element this was the last child of
    while (!child.nextSibling && child.parentNode !== node) child = child.parentNode!
    child = child.nextSibling
  }
}
const childElements = (node: Node): Element[] => [...childrenOf(node)].filter(isElement)

/** Every node left below `root`, in document order. */
function* below(root: Node): Generator<Node> {
  const stack = [...childrenOf(root)].reverse()
  while (stack.length) {
    const node = stack.pop()!
    yield node
    for (const child of [...childrenOf(node)].reverse()) stack.push(child)
  }
}
const elementsBelow = (root: Node): Element[] => [...below(root)].filter(isElement)

/** The characters a field stores; the variable fields hold nothing else. */
const storedText = (field: Element) => [...childrenOf(field)].filter(isText).map((text) => text.data).join('')

function holdsDrawing(node: Node): boolean {
  for (const inner of below(node)) if (isElement(inner) && inner.namespaceURI === NS.draw) return true
  return false
}

/** The words a node holds itself: its text, or the value of a form field, such as an entry to choose. */
function saysSomething(node: Node): boolean {
  if (isText(node)) return /\S/.test(node.data)
  return isElement(node) && is(node, NS.field, 'param') && /\S/.test(node.getAttributeNS(NS.field, 'value') ?? '')
}
function hasWords(node: Node): boolean {
  if (saysSomething(node)) return true
  for (const inner of below(node)) if (saysSomething(inner)) return true
  return false
}

/** Counted in the bytes, before anything is made of them: in UTF-8 these stand for nothing else. */
function checkAmount(files: Array<Buffer | undefined>) {
  let markup = 0
  let replaced = 0
  for (const file of files) {
    for (const byte of file ?? []) {
      if (byte === 0x3c || byte === 0x3e || byte === 0x3d || byte === 0x26) markup++
      else if (byte === 0x22 || byte < 0x20) replaced++
    }
  }
  if (markup > MAX_MARKUP || replaced > MAX_REPLACED) refuse('unreadable')
}

function hasLongNamespace({ attributes }: Element): boolean {
  for (let i = 0; i < attributes.length; i++) {
    const { name, value } = attributes.item(i)!
    if (name.startsWith('xmlns') && name.length + value.length > MAX_NAMESPACE_LENGTH) return true
  }
  return false
}

function parse(bytes: Buffer): Document {
  let xml: string
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    refuse('unreadable')
  }
  if (/<!(?:DOCTYPE|ENTITY)/i.test(xml) || xml.includes('\u0000')) refuse('unreadable')
  const declaration = /xmlns/g
  for (let count = 0; declaration.test(xml); ) if (++count > MAX_NAMESPACES) refuse('unreadable')
  let document: Document
  try {
    document = new DOMParser({
      // a warning is a repair of the parser, but for the replacement character, which a text may hold
      onError: (level, message) => {
        if (level !== 'warning' || !message.includes('Unicode replacement character')) throw new Error(message)
      },
    }).parseFromString(xml, 'text/xml')
  } catch {
    refuse('unreadable')
  }
  const stack: Array<[Node, number]> = [[document, 0]]
  while (stack.length) {
    const [node, depth] = stack.pop()!
    if (depth > MAX_DEPTH) refuse('unreadable')
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (!isElement(child)) continue
      if (hasLongNamespace(child)) refuse('unreadable')
      stack.push([child, depth + 1])
    }
  }
  for (const node of below(document)) if (node.nodeType === COMMENT || node.nodeType === PI) remove(node)
  return document
}

/** The file of what is left of a document. */
function serialize(document: Document): Buffer {
  const copy = (from: Node): Node => {
    const to = from.cloneNode(false)
    for (const child of childrenOf(from)) to.appendChild(copy(child))
    return to
  }
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(copy(document.documentElement!))}`)
}

/** Where the walk stands. */
interface Context {
  /** Left out whatever its style says: a hidden section or paragraph. */
  forced: Reason | null
  /** What the styles around the run say; undefined outside a paragraph. */
  marks?: Marks
  /** What the styles of the shapes and frames around say, for the paragraphs inside them. */
  shapes: Marks
  heading: boolean
  /** The paragraph around: what a cross reference can point at in it, and whether it lost words. */
  paragraph?: { anchors: string[]; lost: boolean }
}

/** The names an attribute lists. Every run asks each of them, and an editor writes one or a few. */
function named(element: Element, namespace: string, attribute: string): string[] {
  const names = (element.getAttributeNS(namespace, attribute) ?? '').split(' ').filter(Boolean)
  if (names.length > MAX_NAMES) refuse('unreadable')
  return names
}

const textLevel = (element: Element): StyleLevel =>
  ['style-name', 'visited-style-name', 'class-names'].flatMap((a) => named(element, NS.text, a)).map((name) => ({ family: 'text', name }))
const paragraphLevel = (element: Element): StyleLevel =>
  ['cond-style-name', 'style-name', 'class-names'].flatMap((a) => named(element, NS.text, a)).map((name) => ({ family: 'paragraph', name }))
const drawingLevel = (element: Element, attribute: string, family: 'paragraph' | 'graphic'): StyleLevel =>
  named(element, NS.draw, attribute).map((name) => ({ family, name }))

class Cleaning {
  readonly counts = { comments: 0, deletions: 0, insertions: 0, struck: 0, hidden: 0, indexes: 0, references: 0 }
  private readonly styles
  /** The stored changes of the file being walked. */
  private changes: Changes = new Map()
  /** Changes that have started and not ended; the deletions among them leave their words out. */
  private openChanges = new Set<string>()
  private openDeletions = new Set<string>()
  /** Bookmarks that have started, not ended, and hide the text in them. */
  private openHidden = new Set<string>()
  private file: XmlFile = 'content'
  /** Words were left out as deleted, struck or hidden: their copies have to go as well. */
  lostWords = false
  private lostHeadingWords = false
  /** How often the walk has left words out; compared around a cell. */
  private losses = 0
  /** A field that sets a variable was left out: the converter would work the others out anew. */
  private lostVariable = false
  /** The values set in struck or deleted words, each with the variables that had it. */
  private readonly variableCopies = new Map<string, Set<string>>()
  /** Bookmarks, reference marks, sequences and notes whose words were left out. */
  private readonly tainted = new Set<string>()
  /** Marked ranges that are open and have lost no words so far: their names, by kind and name. */
  private readonly openMarks = new Map<string, string>()
  /** Sequences and point marks of paragraphs that lost words. */
  private readonly reworded = new Set<string>()
  /** The user fields the document had before anything was taken out. */
  private readonly userFields = new Set<string>()
  private readonly markOut = new Map<string, Element>()
  private readonly indexes: Element[] = []
  /** The fields around the walk that are written as a start and an end, with the losses before each. */
  private readonly openFields: Array<{ start: Element; losses: number }> = []
  private run: Reason | null = null
  private blankLeft = false
  private pieces = 0
  /** For the walk, which asks about an element after its content was judged. */
  private readonly isBare = bareness()
  /** New paragraph styles, per file and source style. */
  private readonly shownStyles = new Map<string, string>()
  /** Where a file lists its automatic styles, looked up when the first new one is needed. */
  private readonly styleLists = new Map<XmlFile, Element>()
  /** The style names that are taken, collected when the first new one is needed. */
  private takenNames?: Set<string | null>
  private styleNumber = 0

  constructor(private readonly documents: Record<XmlFile, Document | undefined>) {
    this.styles = odtStyles(documents.content!, documents.styles)
  }

  /** What is removed or made plain before the walk: nothing here depends on where it stands. */
  prepare(document: Document, pictures: ReadonlyMap<string, Buffer>) {
    for (const element of elementsBelow(document)) {
      if (is(element, NS.text, USER_FIELDS)) this.userFields.add(element.getAttributeNS(NS.text, 'name') ?? '')
    }
    this.collectChanges(document)
    for (const element of elementsBelow(document)) {
      if (is(element, NS.office, 'annotation')) {
        this.counts.comments++
        remove(element)
      } else if (is(element, NS.office, 'annotation-end')) remove(element)
    }
    const external = (element: Element) => {
      const href = element.getAttributeNS(NS.xlink, 'href')
      return !!href && !pictures.has(href.replace(/^\.\//, ''))
    }
    const frames = new Set<Element>()
    for (const element of elementsBelow(document)) {
      const { namespaceURI, localName } = element
      if (
        element.namespaceURI === NS.script ||
        is(element, NS.text, 'script') ||
        is(element, NS.office, 'scripts') ||
        is(element, NS.office, 'event-listeners') ||
        is(element, NS.office, 'dde-source') ||
        is(element, NS.text, 'dde-connection-decls') ||
        is(element, NS.text, 'section-source') ||
        is(element, NS.table, set('table-source cell-range-source')) ||
        is(element, NS.svg, 'font-face-src')
      )
        remove(element)
      else if ((namespaceURI === NS.draw || namespaceURI === NS.style) && external(element)) {
        if (localName === 'image' || localName === 'fill-image' || localName === 'background-image') {
          remove(element)
          frames.add(element.parentNode as Element)
        }
      } else if (is(element, NS.text, 'list-level-style-image') && external(element)) element.removeAttributeNS(NS.xlink, 'href')
      else if (is(element, NS.text, 'dde-connection')) unwrap(element)
      else if (is(element, NS.text, PROPERTY_FIELDS) || (namespaceURI === NS.text && localName!.startsWith('sender-'))) unwrap(element)
      else if (is(element, NS.text, 'hidden-text') && element.getAttributeNS(NS.text, 'is-hidden') !== 'true') {
        if (!element.firstChild) element.textContent = element.getAttributeNS(NS.text, 'string-value') ?? ''
        unwrap(element)
      } else if (is(element, NS.text, 'conditional-text')) {
        const shown = element.getAttributeNS(NS.text, 'current-value') === 'true' ? 'true' : 'false'
        if (!element.firstChild) element.textContent = element.getAttributeNS(NS.text, `string-value-if-${shown}`) ?? ''
        unwrap(element)
      }
    }
    // a frame that held nothing else goes with its pictures
    for (const frame of frames) {
      if (is(frame, NS.draw, 'frame') && childElements(frame).every((c) => c.namespaceURI === NS.svg)) remove(frame)
    }
    if (elementsBelow(document).some((element) => is(element, NS.draw, EMBEDDED))) refuse('embedded')
  }

  /** The stored changes. Deleted words are kept in this block and nowhere else. */
  private collectChanges(document: Document) {
    const changes: Changes = new Map()
    for (const block of elementsBelow(document).filter((e) => is(e, NS.text, 'tracked-changes'))) {
      // a list of changes inside another one is not a text document, and would be read again and again
      for (let node = block.parentNode; node; node = node.parentNode) if (removed.has(node)) refuse('unreadable')
      for (const region of childElements(block)) {
        const id = region.getAttributeNS(NS.text, 'id') || region.getAttribute('xml:id')
        const kinds = childElements(region).filter((e) => e.namespaceURI === NS.text)
        const deletion = kinds.find((e) => e.localName === 'deletion')
        const insertion = kinds.some((e) => e.localName === 'insertion')
        if (!id || changes.has(id) || (!deletion && !insertion && !kinds.some((e) => e.localName === 'format-change'))) refuse('unreadable')
        const stored = deletion ? childElements(deletion).filter((e) => !is(e, NS.office, 'change-info') && hasWords(e)) : []
        changes.set(id, { deletion: !!deletion, words: stored.length > 0 })
        // an insertion that was deleted again is not part of the text
        if (insertion && !deletion) this.counts.insertions++
        if (deletion) this.counts.deletions++
        if (stored.length) this.lostWords = true
        if (stored.some((e) => is(e, NS.text, 'h'))) this.lostHeadingWords = true
        for (const child of deletion ? childElements(deletion) : []) this.noteVariables(child, 'deleted')
      }
      remove(block)
    }
    this.changesOf.set(document, changes)
  }
  private readonly changesOf = new Map<Document, Changes>()

  walk(file: XmlFile, root: Element) {
    this.file = file
    this.changes = this.changesOf.get(this.documents[file]!)!
    this.openChanges = new Set()
    this.openDeletions = new Set()
    this.openHidden = new Set()
    this.readHiddenParagraphs(root)
    this.walkChildren(root, { forced: null, shapes: UNSAID, heading: false })
    if (this.openChanges.size || this.openHidden.size) refuse('unreadable')
  }

  /** Paragraphs that a field in them hides; the fields go, whatever they say. */
  private readonly hiddenParagraphs = new WeakSet<Node>()

  private readHiddenParagraphs(root: Element) {
    for (const field of elementsBelow(root).filter((e) => is(e, NS.text, 'hidden-paragraph'))) {
      const paragraph = ownParagraph(field)
      if (!paragraph) continue
      if (field.getAttributeNS(NS.text, 'is-hidden') === 'true') this.hiddenParagraphs.add(paragraph)
      remove(field)
    }
  }

  private reason(context: Context): Reason | null {
    if (context.forced) return context.forced
    if (this.openDeletions.size) return 'deleted'
    if (this.openHidden.size) return 'hidden'
    if (!context.marks) return null
    if (this.styles.isHidden(context.marks)) return 'hidden'
    return this.styles.isStruck(context.marks) ? 'struck' : null
  }

  /** Counts a passage that is left out; a passage goes on until something is kept. */
  private leftOut(reason: Reason, words: boolean, context: Context) {
    this.pieces++
    // deletions are counted by their stored changes
    if (this.run !== reason && reason !== 'deleted') this.counts[reason]++
    this.run = reason
    if (words) this.lostFrom(context)
  }

  private lostFrom(context: Context) {
    this.lostWords = true
    this.losses++
    if (context.paragraph) context.paragraph.lost = true
    if (context.heading) this.lostHeadingWords = true
    for (const name of this.openMarks.values()) this.tainted.add(name)
    this.openMarks.clear()
  }

  private kept() {
    this.run = null
    this.blankLeft = false
  }

  /** One blank stays of the blanks in a left-out passage, so that words do not grow together. */
  private blank(): string {
    if (this.blankLeft) return ''
    this.blankLeft = true
    return ' '
  }

  private walkChildren(parent: Element, context: Context) {
    for (const node of childrenOf(parent)) {
      if (isText(node)) this.walkText(node, context)
      else if (isElement(node)) this.walkElement(node, context)
    }
  }

  private walkText(node: Text, context: Context) {
    const reason = this.reason(context)
    const words = /\S/.test(node.data)
    if (!reason) {
      if (words) this.kept()
      return
    }
    // outside a paragraph the blanks are those of the XML itself
    if (!words && !context.marks) return
    if (words) this.leftOut(reason, true, context)
    else this.pieces++
    const left = /\s/.test(node.data) ? this.blank() : ''
    if (left) node.data = left
    else remove(node)
  }

  private walkElement(element: Element, context: Context) {
    const { namespaceURI, localName } = element
    if (is(element, NS.table, CELLS)) return this.walkCell(element, context)
    if (namespaceURI === NS.text) {
      if (localName === 'change' || localName === 'change-start' || localName === 'change-end') return this.walkChange(element, context)
      if (localName === 'p' || localName === 'h') return this.walkParagraph(element, context)
      if (MARKS.has(localName!)) return this.walkMark(element, context)
      if (localName === 'section') return this.walkSection(element, context)
      if (INDEXES.has(localName!)) {
        if (!context.forced) this.indexes.push(element)
        return this.walkChildren(element, context)
      }
      if (INLINE.has(localName!)) {
        const marks = context.marks && this.styles.within(this.file, textLevel(element), context.marks)
        return this.walkInline(element, { ...context, marks })
      }
      if (context.marks) return this.walkField(element, context)
    } else if (namespaceURI === NS.draw) {
      if (localName === 'a') return this.walkInline(element, context)
      return this.walkDrawing(element, context)
    } else if (context.marks && namespaceURI !== NS.office) {
      if (namespaceURI === NS.field) return this.walkFormField(element, context)
      if (is(element, NS.loext, 'content-control')) return this.walkControl(element, context)
      return this.walkInline(element, context)
    }
    this.walkChildren(element, context)
  }

  /** The converter prints a cell's value where its words are gone: a cell that lost words loses it. */
  private walkCell(element: Element, context: Context) {
    const before = this.losses
    // deleted or hidden as a whole, with or without words of its own
    const out = this.reason(context) !== null
    this.walkChildren(element, context)
    if (!out && this.losses === before) return
    this.dropCellValue(element)
  }

  private dropCellValue(cell: Element) {
    for (const name of CELL_VALUES) cell.removeAttributeNS(NS.office, name)
    cell.removeAttributeNS(NS.table, 'formula')
  }

  private walkChange(element: Element, context: Context) {
    const id = element.getAttributeNS(NS.text, 'change-id') ?? ''
    const change = this.changes.get(id)
    if (!change) refuse('unreadable')
    // where stored words were taken out of a heading or of a marked range
    if (element.localName === 'change' && change.words) this.lostFrom(context)
    if (element.localName === 'change-start') {
      this.openChanges.add(id)
      if (change.deletion) this.openDeletions.add(id)
    } else if (element.localName === 'change-end') {
      if (!this.openChanges.delete(id)) refuse('unreadable')
      this.openDeletions.delete(id)
    }
    remove(element)
  }

  private walkParagraph(element: Element, context: Context) {
    const heading = context.heading || element.localName === 'h'
    const level = paragraphLevel(element)
    const marks = level.length ? this.styles.within(this.file, level, context.shapes) : this.styles.withinUnnamed(context.shapes)
    const forced = context.forced ?? (this.hiddenParagraphs.has(element) ? 'hidden' : null)
    this.kept()
    const paragraph = { anchors: [] as string[], lost: false }
    this.walkChildren(element, { forced, marks, shapes: context.shapes, heading, paragraph })
    this.kept()
    // a caption or a marked place in it now reads differently
    if (paragraph.lost) for (const name of paragraph.anchors) this.reworded.add(name)
    // shown words in a paragraph that is hidden as a whole: the converter would hide them as well
    if (!forced && this.styles.isHidden(marks) && (hasWords(element) || holdsDrawing(element))) this.show(element)
  }

  /** Gives a paragraph a style that is a copy of its own, but displayed. */
  private show(element: Element) {
    const [source] = [...named(element, NS.text, 'cond-style-name'), ...named(element, NS.text, 'style-name')]
    const document = this.documents[this.file]!
    const key = `${this.file} ${source ?? ''}`
    let name = this.shownStyles.get(key)
    if (!name) {
      const taken = (this.takenNames ??= new Set(
        Object.values(this.documents).flatMap((d) => (d ? elementsBelow(d).map((e) => e.getAttributeNS(NS.style, 'name')) : [])),
      ))
      do name = `Shown${++this.styleNumber}`
      while (taken.has(name))
      this.shownStyles.set(key, name)
      const own = source ? this.styles.automaticParagraph(this.file, source) : undefined
      const style = own ? (own.cloneNode(true) as Element) : document.createElementNS(NS.style, 'style:style')
      style.setAttributeNS(NS.style, 'style:name', name)
      if (!own) {
        style.setAttributeNS(NS.style, 'style:family', 'paragraph')
        if (source) style.setAttributeNS(NS.style, 'style:parent-style-name', source)
      }
      let properties = children(style, NS.style, 'text-properties')[0]
      if (!properties) {
        properties = document.createElementNS(NS.style, 'style:text-properties')
        style.appendChild(properties)
      }
      properties.setAttributeNS(NS.text, 'text:display', 'true')
      this.styleList(document).appendChild(style)
    }
    element.setAttributeNS(NS.text, 'text:style-name', name)
    element.removeAttributeNS(NS.text, 'cond-style-name')
    element.removeAttributeNS(NS.text, 'class-names')
  }

  private styleList(document: Document): Element {
    let list = this.styleLists.get(this.file)
    if (!list) {
      const root = document.documentElement!
      list =
        children(root, NS.office, 'automatic-styles')[0] ??
        root.insertBefore(document.createElementNS(NS.office, 'office:automatic-styles'), root.firstChild)
      this.styleLists.set(this.file, list)
    }
    return list
  }

  /** A section that is not displayed loses its words; its condition is taken away either way. */
  private walkSection(element: Element, context: Context) {
    const display = element.getAttributeNS(NS.text, 'display')
    const hidden = display === 'none' || (display === 'condition' && element.getAttributeNS(NS.text, 'is-hidden') === 'true')
    for (const attribute of ['display', 'condition', 'is-hidden']) element.removeAttributeNS(NS.text, attribute)
    if (hidden) element.setAttributeNS(NS.text, 'text:display', 'none')
    this.walkChildren(element, hidden ? { ...context, forced: context.forced ?? 'hidden' } : context)
  }

  /** A span or a link: what is inside is judged run by run. */
  private walkInline(element: Element, context: Context) {
    const before = this.pieces
    this.walkChildren(element, context)
    const link = element.localName === 'a'
    if ((link || this.pieces > before) && this.isBare(element)) unwrap(element)
  }

  /** A form field: one element with its words as attributes, or a start and an end around text. */
  private walkFormField(element: Element, context: Context) {
    if (element.localName === 'fieldmark') return this.walkField(element, context)
    const dropSettings = (start: Element) => childElements(start).forEach(remove)
    if (element.localName === 'fieldmark-start') {
      this.openFields.push({ start: element, losses: this.losses })
      if (this.reason(context)) dropSettings(element)
    } else if (element.localName === 'fieldmark-end') {
      const open = this.openFields.pop()
      if (open && this.losses > open.losses) dropSettings(open.start)
    }
    this.walkChildren(element, context)
  }

  /** A content control names itself and lists entries to choose: where words of it go, only the text stays. */
  private walkControl(element: Element, context: Context) {
    const before = this.losses
    this.walkChildren(element, context)
    if (!this.reason(context) && this.losses === before) return
    for (const child of childElements(element)) if (is(child, NS.loext, 'list-item')) remove(child)
    unwrap(element)
  }

  /** A field, a footnote or another element of a paragraph, kept or left out as a whole. */
  private walkField(element: Element, context: Context) {
    const own = element.getAttributeNS(NS.text, 'display') === 'none' || element.localName === 'hidden-text'
    const reason = this.reason(context) ?? (own ? 'hidden' : null)
    if (!reason) {
      if (is(element, NS.text, 'sequence')) context.paragraph?.anchors.push(element.getAttributeNS(NS.text, 'ref-name') ?? '')
      if (element.localName === 'note') this.walkChildren(element, { forced: null, shapes: UNSAID, heading: context.heading })
      else this.walkChildren(element, context)
      if (!BLANKS.has(element.localName!)) this.kept()
      return
    }
    if (BLANKS.has(element.localName!)) {
      this.pieces++
      // the blank that stays takes the place of the element
      element.appendChild(element.ownerDocument!.createTextNode(this.blank()))
      unwrap(element)
      return
    }
    for (const inner of [element, ...elementsBelow(element)]) {
      // what a cross reference can point at: a footnote, a numbered caption, a mark
      const name = is(inner, NS.text, 'note') ? inner.getAttributeNS(NS.text, 'id')
        : is(inner, NS.text, 'sequence') ? inner.getAttributeNS(NS.text, 'ref-name')
        : is(inner, NS.text, MARKS) ? inner.getAttributeNS(NS.text, 'name') : null
      if (name) this.tainted.add(name)
    }
    const words = hasWords(element) || /\S/.test(element.getAttributeNS(NS.text, 'string-value') ?? '')
    this.leftOut(reason, words, context)
    this.noteVariables(element, reason)
    remove(element)
  }

  /** A frame or shape. A struck one stays, with its text judged anew; a hidden or deleted one goes. */
  private walkDrawing(element: Element, context: Context) {
    const reason = this.reason(context)
    if (reason === 'deleted' || reason === 'hidden') {
      if (context.marks) {
        this.leftOut(reason, hasWords(element), context)
        this.noteVariables(element, reason)
        remove(element)
        return
      }
      this.walkChildren(element, context)
      return
    }
    if (context.marks) this.kept()
    const graphic = this.styles.within(this.file, drawingLevel(element, 'style-name', 'graphic'), context.shapes)
    const shapes = this.styles.within(this.file, drawingLevel(element, 'text-style-name', 'paragraph'), graphic)
    this.walkChildren(element, { forced: context.forced, shapes, heading: context.heading })
  }

  private walkMark(element: Element, context: Context) {
    const name = element.getAttributeNS(NS.text, 'name') ?? ''
    const kind = element.localName!
    if (kind === 'bookmark-start' && element.getAttributeNS(NS.loext, 'hidden') === 'true') this.openHidden.add(name)
    const out = this.reason(context) !== null
    const family = kind.startsWith('reference') ? 'reference' : kind.startsWith('bookmark') ? 'bookmark' : null
    if (!family) {
      if (out && kind !== 'soft-page-break') remove(element)
      return
    }
    if (kind === family || kind === `${family}-mark`) context.paragraph?.anchors.push(name)
    const key = `${family} ${name}`
    if (kind.endsWith('-start')) {
      this.openMarks.set(key, name)
      if (out) this.markOut.set(key, element)
    } else if (kind.endsWith('-end')) {
      this.openMarks.delete(key)
      if (family === 'bookmark') this.openHidden.delete(name)
      const start = this.markOut.get(key)
      // a pair that lies wholly inside left-out words goes with them
      if (out && start) {
        remove(start)
        remove(element)
      }
    } else if (out) {
      this.tainted.add(name)
      remove(element)
    }
  }

  /** Notes the variables that are set inside something that is left out. */
  private noteVariables(root: Element, reason: Reason) {
    for (const inner of [root, ...elementsBelow(root)]) {
      if (!is(inner, NS.text, SETTERS)) continue
      this.lostVariable = true
      // a value that is only not shown may be shown elsewhere; struck and deleted words may not
      if (reason === 'hidden') continue
      const name = inner.getAttributeNS(NS.text, 'name') ?? ''
      for (const value of [storedText(inner), inner.getAttributeNS(NS.office, 'string-value')]) {
        const word = value?.trim()
        if (word) this.variableCopies.set(word, (this.variableCopies.get(word) ?? new Set()).add(name))
      }
    }
  }

  /**
   * Once a variable value is left out, the fields that work with variables become their stored text,
   * so that no value is worked out anew. A field that repeats a struck or deleted value goes.
   */
  private plainVariables() {
    if (!this.lostVariable) return
    for (const document of Object.values(this.documents)) {
      if (!document) continue
      for (const element of elementsBelow(document)) {
        if (!is(element, NS.text, VARIABLE_FIELDS)) continue
        const names = this.variableCopies.get(storedText(element).trim())
        const copy =
          (element.localName === 'variable-get' && names?.has(element.getAttributeNS(NS.text, 'name') ?? '')) ||
          (element.localName === 'expression' && !!names)
        if (copy) {
          this.counts.references++
          this.removeCopy(element)
        } else unwrap(element)
      }
    }
  }

  /** Whether the stored text of a cross reference, or what the converter makes of it, can hold lost words. */
  private copiesLostWords(reference: Element): boolean {
    const name = reference.getAttributeNS(NS.text, 'ref-name') ?? ''
    if (this.tainted.has(name)) return true
    return this.reworded.has(name) && !NUMBER_FORMATS.has(reference.getAttributeNS(NS.text, 'reference-format') ?? '')
  }

  /** What stands around the copies that were removed. */
  private readonly aroundCopies = new Set<Node>()

  private removeCopy(element: Element) {
    remove(element)
    for (let node = element.parentNode; node && !this.aroundCopies.has(node); node = node.parentNode) this.aroundCopies.add(node)
  }

  /** Takes out what repeats left-out words, once the walk has seen the whole document. */
  removeCopies() {
    this.plainVariables()
    this.removeRepeated()
    // a cell and a link are treated as if the walk had left the copy out
    const isBareNow = bareness()
    for (const node of this.aroundCopies) {
      if (!isElement(node)) continue
      if (is(node, NS.table, CELLS)) this.dropCellValue(node)
      else if (node.localName === 'a' && isBareNow(node)) unwrap(node)
    }
  }

  /** The places that can hold a copy of words, taken out once any were left out. */
  private removeRepeated() {
    if (!this.lostWords) return
    for (const index of this.indexes) {
      this.counts.indexes++
      this.removeCopy(index)
    }
    // a user field may be declared in one file and shown in the other
    const shown = new Set(
      Object.values(this.documents).flatMap((d) =>
        d ? elementsBelow(d).filter((e) => is(e, NS.text, USER_FIELDS)).map((e) => e.getAttributeNS(NS.text, 'name')) : [],
      ),
    )
    for (const document of Object.values(this.documents)) {
      if (!document) continue
      for (const element of elementsBelow(document)) {
        if (
          (is(element, NS.text, REFERENCES) && this.copiesLostWords(element)) ||
          (this.lostHeadingWords && is(element, NS.text, 'chapter')) ||
          // repeats the nearest paragraph of a style, whichever that is
          is(element, NS.text, 'style-ref') ||
          is(element, NS.loext, 'style-ref')
        ) {
          this.counts.references++
          this.removeCopy(element)
        } else if (is(element, NS.text, 'user-field-decl')) {
          const name = element.getAttributeNS(NS.text, 'name') ?? ''
          if (this.userFields.has(name) && !shown.has(name)) remove(element)
        } else if (is(element, NS.text, INDEX_MARKS)) remove(element)
        else if (element.getAttributeNS(NS.xlink, 'href')?.startsWith('#')) {
          // the address can hold the words of a heading: of a link, and of a part of a picture that is one
          if (element.localName === 'a') unwrap(element)
          else if (element.namespaceURI === NS.draw && element.localName!.startsWith('area-')) remove(element)
        }
      }
    }
  }
}

/** The paragraph an element belongs to; a footnote or a text box has paragraphs of its own. */
function ownParagraph(element: Element): Node | null {
  let node: Node | null = element.parentNode
  while (node && !(isElement(node) && (is(node, NS.text, 'p') || is(node, NS.text, 'h')))) node = node.parentNode
  return node
}

/** An element that shows nothing where it holds no words. */
const isTransparent = (element: Element) =>
  element.namespaceURI === NS.text && (element.localName === 'span' || element.localName === 'a' || MARKS.has(element.localName!) || BLANKS.has(element.localName!))

/**
 * Tells whether nothing but blanks and marks is left in a span or link. Each element is looked into
 * once, so one of these serves as long as the content of what it was asked about does not change.
 */
function bareness() {
  const bare = new Map<Element, boolean>()
  return function isBare(element: Element): boolean {
    let answer = bare.get(element)
    if (answer !== undefined) return answer
    answer = true
    for (let child = element.firstChild; child && answer; child = child.nextSibling) {
      if (removed.has(child)) continue
      if (isText(child)) answer = !/\S/.test(child.data)
      else if (isElement(child)) answer = (unwrapped.has(child) || isTransparent(child)) && isBare(child)
    }
    bare.set(element, answer)
    return answer
  }
}

/** Visible words or a picture, outside the titles and descriptions of drawings. */
const hasSomethingToShow = (body: Element) =>
  [...below(body)].some((node) =>
    isText(node)
      ? /\S/.test(node.data) && (node.parentNode as Element).namespaceURI !== NS.svg
      : isElement(node) && is(node, NS.draw, 'image'),
  )

function clean(raw: Buffer): { bytes: CleanOdt; leftOut: LeftOut } {
  const parts = readPackage(raw)
  checkAmount([parts.content, parts.styles, parts.settings])
  const documents = { content: parse(parts.content), styles: parts.styles && parse(parts.styles) }
  const settings = parts.settings && parse(parts.settings)

  const cleaning = new Cleaning(documents)
  for (const document of Object.values(documents)) if (document) cleaning.prepare(document, parts.pictures)

  const root = documents.content.documentElement!
  const [body] = children(root, NS.office, 'body')
  if (!body) refuse('unreadable')
  cleaning.walk('content', body)
  if (documents.styles) {
    for (const masters of children(documents.styles.documentElement!, NS.office, 'master-styles')) cleaning.walk('styles', masters)
  }
  cleaning.removeCopies()
  if (!hasSomethingToShow(body)) refuse(cleaning.lostWords ? 'allLeftOut' : 'empty')

  const bytes = writePackage({
    content: serialize(documents.content),
    styles: documents.styles && serialize(documents.styles),
    settings: settings && serialize(settings),
    pictures: parts.pictures,
  }) as CleanOdt
  return { bytes, leftOut: cleaning.counts }
}

/** The copy of a draft that may be converted, and what was left out of it. Throws OdtRefusal. */
export function cleanOdt(raw: Buffer): { bytes: CleanOdt; leftOut: LeftOut } {
  try {
    return clean(raw)
  } catch (e) {
    if (e instanceof OdtRefusal) throw e
    // a file that is well-formed XML but not what a text document looks like
    console.error('[documents/odt-clean] the document could not be read:', (e as Error).name)
    refuse('unreadable')
  }
}
