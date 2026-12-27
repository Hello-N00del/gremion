import { json } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { listResolutions } from '$lib/server/protocols/protocol-db'
import { requirePreviewableProtocol } from '$lib/server/protocols/public-preview-access'
import { internalPartDigest, readInternalPart } from '$lib/server/protocols/protocol-internal-db'
import { viewerCanReadInternalPart } from '$lib/server/governance/visibility'
import { previewHash, publicText, readPublicBody, readPublicSource } from '$lib/server/protocols/public-rendition'
import { sanitizeHtml as portalHtml } from '$lib/server/protocols/portal-sanitize'
import type { PublicPreview } from '$lib/governance/public-preview'

// What publishing these minutes makes public. Reads and converts only: nothing is moved, uploaded
// or stored. The publish route takes the hash of this answer back.
export async function GET(event: RequestEvent) {
  const protocol = await requirePreviewableProtocol(event)
  const resolutions = await listResolutions(protocol.id)
  const body = await readPublicBody(protocol.committee_id)
  const source = await readPublicSource(protocol, event.locals)
  // The digest before the text: a change between the two leaves a hash that no publish accepts, never
  // a text the approver did not see.
  const internalDigest = await internalPartDigest(protocol.id)
  const internal = (await viewerCanReadInternalPart(event.locals.user, protocol.committee_id))
    ? await readInternalPart(protocol.id)
    : null

  const text = await publicText(source)

  const preview: PublicPreview = {
    hash: previewHash({ protocol, body, source, resolutions, internalPartDigest: internalDigest }),
    title: protocol.title,
    bodyName: body.name,
    meetingDate: protocol.meeting_date,
    bodyIsPublic: body.isPublic,
    // The portal shows nothing of a body that is not public; its members read the text in the app,
    // where the portal's filter does not apply.
    html: body.isPublic ? portalHtml(text) : text,
    hasPdf: source.kind === 'document',
    ...(source.kind === 'document' && { leftOut: source.leftOut }),
    resolutions: resolutions.map((r) => ({
      id: r.id, sequence_nr: r.sequence_nr, text: r.text, result: r.result,
      required_majority: r.required_majority, adoption_mode: r.adoption_mode,
      votes_yes: r.votes_yes, votes_no: r.votes_no, votes_abstain: r.votes_abstain,
    })),
    ...(internal !== null && { internalPart: internal }),
  }
  return json(preview, { headers: { 'Cache-Control': 'no-store' } })
}
