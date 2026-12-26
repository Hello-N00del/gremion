// What publishing minutes makes public, read in one place for the preview and for the publish, so
// that the two cannot differ: where the text comes from, the text itself, and the hash that ties a
// publish to the preview the approver saw.
import { createHash } from 'node:crypto'
import { error } from '@sveltejs/kit'
import { sanitizeRichHtml } from '$lib/server/security/html-sanitize'
import { convertOdtToHtml } from '$lib/server/documents/collabora-convert'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import type { PgTransaction } from '$lib/server/db/tx'
import type { ProtocolDocumentPort } from '$lib/server/modules/runtime-registry'
import { m } from '$lib/i18n/paraglide/messages.js'
import { resolveTenantProtocolDocumentPort } from './document-port'
import type { Protocol, ProtocolResolution } from './protocol-db'

/** Where the public text of minutes comes from: the draft document, or the in-app text. */
export type PublicSource =
  | { readonly kind: 'document'; readonly bytes: Buffer; readonly docs: ProtocolDocumentPort; readonly draftPath: string }
  | { readonly kind: 'text'; readonly bodyHtml: string }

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
    const bytes = await docState.port.downloadDraft(draftPath)
    return { kind: 'document', bytes, docs: docState.port, draftPath }
  }
  if (!protocol.body_html) throw error(400, m['api.noMinutesTextAvailable']())
  return { kind: 'text', bodyHtml: protocol.body_html }
}

/** The text as publishing stores it: converted where there is a document, and sanitized (G-011). */
export async function publicText(source: PublicSource): Promise<string> {
  const raw = source.kind === 'document' ? await convertOdtToHtml(source.bytes) : source.bodyHtml
  return sanitizeRichHtml(raw)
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
}

/**
 * One hash over everything the preview stands for: title, date, the body's name and whether it is
 * public, the source (the bytes of the document, or the in-app text, never a converter's output) and
 * the resolutions the publish adopts. JSON of an array, so no value can run into its neighbour.
 */
export function previewHash({ protocol, body, source, resolutions }: PreviewedContent): string {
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
  ]
  return createHash('sha256').update(JSON.stringify(content)).digest('hex')
}
