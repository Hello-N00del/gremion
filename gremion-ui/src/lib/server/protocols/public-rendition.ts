// What publishing minutes makes public, read in one place for the preview and for the publish, so
// that the two cannot differ: where the text comes from, the text itself, and the hash that ties a
// publish to the preview the approver saw. A draft document is read here as the copy that
// documents/odt-clean makes of it, and nowhere else: text, PDF and hash all come from that copy.
import { createHash } from 'node:crypto'
import { error } from '@sveltejs/kit'
import { JSDOM } from 'jsdom'
import { sanitizeRichHtml } from '$lib/server/security/html-sanitize'
import { convertOdtToHtml } from '$lib/server/documents/collabora-convert'
import { cleanOdt, type CleanOdt } from '$lib/server/documents/odt-clean'
import { OdtRefusal, type OdtRefusalReason } from '$lib/server/documents/odf-package'
import { DOCUMENT_REFUSED_CODE, type LeftOut } from '$lib/governance/public-preview'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import type { PgTransaction } from '$lib/server/db/tx'
import type { ProtocolDocumentPort } from '$lib/server/modules/runtime-registry'
import { m } from '$lib/i18n/paraglide/messages.js'
import { resolveTenantProtocolDocumentPort } from './document-port'
import { findMarkedText, removeMarkedText } from './struck-html'
import type { Protocol, ProtocolResolution } from './protocol-db'

/** Where the public text of minutes comes from: the draft document, or the in-app text. */
export type PublicSource =
  | {
      readonly kind: 'document'
      /** The cleaned copy of the draft. */
      readonly bytes: CleanOdt
      readonly leftOut: LeftOut
      readonly docs: ProtocolDocumentPort
      readonly draftPath: string
    }
  | { readonly kind: 'text'; readonly bodyHtml: string }

const REFUSALS: Record<OdtRefusalReason, () => string> = {
  empty: () => m['api.minutesDocumentEmpty'](),
  allLeftOut: () => m['api.minutesDocumentAllLeftOut'](),
  notOdt: () => m['api.minutesDocumentNotOdt'](),
  protected: () => m['api.minutesDocumentProtected'](),
  embedded: () => m['api.minutesDocumentEmbedded'](),
  tooLarge: () => m['api.minutesDocumentTooLarge'](),
  unreadable: () => m['api.minutesDocumentUnreadable'](),
  notClean: () => m['api.minutesDocumentNotClean'](),
}

/** A document that is not published: the reason, and who can take the minutes back to a draft. */
function refuseDocument(reason: OdtRefusalReason): never {
  error(422, { message: `${REFUSALS[reason]()} ${m['api.minutesDocumentWayBack']()}`, code: DOCUMENT_REFUSED_CODE })
}

function cleanedDraft(draft: Buffer): { bytes: CleanOdt; leftOut: LeftOut } {
  try {
    return cleanOdt(draft)
  } catch (e) {
    if (e instanceof OdtRefusal) refuseDocument(e.reason)
    throw e
  }
}

/**
 * The protocol body lives in-app (protocols.body_html) and publishing needs no Nextcloud when there
 * is no document. A document that exists (files module on, draft path set) IS the reviewed artefact:
 * it is read, and any failure propagates (no silent fallback to a different text). The in-app text
 * applies only when there is no document to read (files off, or never uploaded).
 */
export async function readPublicSource(
  protocol: Pick<Protocol, 'nextcloud_draft_path' | 'body_html'>,
  locals: object,
): Promise<PublicSource> {
  const docState = await resolveTenantProtocolDocumentPort(locals)
  const draftPath = protocol.nextcloud_draft_path
  // Level 1 (the platform enablement) could not be read: whether the files module is served is unknown. With a
  // document that is NOT "no files module": the in-app text would be another text than the reviewed one, and a
  // publish cannot be undone. Refuse before anything is written or moved; the caller may retry.
  if (docState.kind === 'unavailable' && draftPath) throw error(503, m['api.documentServiceNotAvailable']())
  if (docState.kind === 'port' && draftPath) {
    const { bytes, leftOut } = cleanedDraft(await docState.port.downloadDraft(draftPath))
    return { kind: 'document', bytes, leftOut, docs: docState.port, draftPath }
  }
  if (!protocol.body_html) throw error(400, m['api.noMinutesTextAvailable']())
  return { kind: 'text', bodyHtml: protocol.body_html }
}

// The limits of a converted text: the characters < > = & in it, of which a formatted run takes about
// nine, and its length. Both are far above long minutes: about 11,000 formatted runs, 2 MB of text.
const MAX_HTML_MARKUP = 100_000
const MAX_HTML_LENGTH = 2 * 1024 * 1024
/** A picture that the converter writes into the text itself; the filter keeps no such address. */
const INLINE_PICTURE = / src="data:[^"]*"/g

/**
 * Elements the filter takes away while it keeps what is in them: character formatting, and the blocks
 * the converter writes for preformatted text, lists of terms and centred text.
 */
const DROPPED_BY_THE_FILTER = new Set(
  'abbr acronym b big blink center cite code dd del dfn dl dt font i ins kbd mark nobr pre q s samp sdfield small strike sub sup tt var'.split(' '),
)

/**
 * The body without those elements, their content in their place, and without comments, which the
 * filter takes away as well: the filter is handed what it keeps. One parse and one copy, without
 * recursion. What the filter then gives is what it gives for the text as it came, with one exception:
 * an element that holds a comment beside text that reads like a tag keeps its words here.
 */
function withoutDroppedElements(html: string): string {
  const { window } = new JSDOM(html) as unknown as { window: { document: Document } }
  const { body } = window.document
  const copy = body.cloneNode(false) as HTMLElement
  /** What is still to be copied, the next one last, each with the element it goes into. */
  const waiting: Array<[Node, Node]> = []
  const inside = (from: Node, into: Node) => {
    for (let child = from.lastChild; child; child = child.previousSibling) waiting.push([child, into])
  }
  inside(body, copy)
  while (waiting.length) {
    const [node, into] = waiting.pop()!
    if (DROPPED_BY_THE_FILTER.has((node as Element).localName)) inside(node, into)
    // no comments: left beside text that reads like a tag, one makes the filter drop the whole element
    else if (node.nodeType !== 8) inside(node, into.appendChild(node.cloneNode(false)))
  }
  // the tag keeps blanks at the start in the body, where they were
  return `<body>${copy.innerHTML}`
}

/**
 * The text as publishing stores it: converted where there is a document, without struck and hidden
 * words, and sanitized (G-011). In-app text has those words taken out here; the converter's text of a
 * cleaned document must hold none, and is refused if it does. Only numbers are logged, no words.
 */
export async function publicText(source: PublicSource): Promise<string> {
  if (source.kind === 'text') return sanitizeRichHtml(removeMarkedText(source.bodyHtml))
  const raw = (await convertOdtToHtml(source.bytes)).replace(INLINE_PICTURE, '')
  if (raw.length > MAX_HTML_LENGTH || (raw.match(/[<>=&]/g)?.length ?? 0) > MAX_HTML_MARKUP) refuseDocument('unreadable')
  const marked = findMarkedText(raw)
  if (marked.struck || marked.hidden) {
    console.error('[protocols/public-rendition] the converted document still holds struck or hidden text:', marked)
    refuseDocument('notClean')
  }
  return sanitizeRichHtml(withoutDroppedElements(raw))
}

/** What the portal takes from the body of the minutes. */
export interface PublicBody {
  /** The heading of the portal's page for these minutes. */
  readonly name: string
  /** Whether the portal shows the published minutes to people who are not signed in. */
  readonly isPublic: boolean
}

export async function readPublicBody(committeeId: string, tx?: PgTransaction): Promise<PublicBody> {
  const unit = tx ? await getOrgUnit(tx, committeeId) : await getOrgUnit(committeeId)
  return { name: unit?.name ?? '', isPublic: unit?.visibility === 'all_members' }
}

export interface PreviewedContent {
  readonly protocol: Pick<Protocol, 'title' | 'meeting_date'>
  readonly body: PublicBody
  readonly source: PublicSource
  readonly resolutions: readonly ProtocolResolution[]
  /** A digest of the internal part, never its text; null when there is none. */
  readonly internalPartDigest: string | null
}

/**
 * One hash over everything the preview stands for: title, date, the body's name and whether it is
 * public, the source (the cleaned copy of the document, or the in-app text, never a converter's output), the
 * resolutions the publish adopts and the internal part, so that a change of it asks for a new preview too.
 * JSON of an array, so no value can run into its neighbour.
 */
export function previewHash({ protocol, body, source, resolutions, internalPartDigest }: PreviewedContent): string {
  const sourceHash = createHash('sha256')
    .update(source.kind === 'document' ? source.bytes : source.bodyHtml)
    .digest('hex')
  const content = [
    protocol.title,
    new Date(protocol.meeting_date).toISOString(),
    body.name,
    body.isPublic,
    source.kind,
    sourceHash,
    resolutions.map((r) => [
      r.id, r.sequence_nr, r.text, r.result, r.required_majority, r.adoption_mode,
      r.votes_yes, r.votes_no, r.votes_abstain,
    ]),
    internalPartDigest,
  ]
  return createHash('sha256').update(JSON.stringify(content)).digest('hex')
}
