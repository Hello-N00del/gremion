import type { RequestHandler } from './$types'
import { anchorDayOf, parseSnapshotDocument } from '$lib/handover/snapshot-document'
import { verifyIntegrity } from '$lib/server/handover/export'
import { readSnapshot } from '$lib/server/handover/events-service'
import { renderSnapshotPdf } from '$lib/server/handover/pdf'
import { pdfLabels } from '$lib/server/handover/pdf-labels'
import { tracksRoute } from '$lib/server/handover/tracks-route'

// GET /handover/snapshots/[id]/pdf: the sealed snapshot as a PDF for the archive and the audit, as a download. The snapshot
// of an event the person cannot see is 404 not_found, the same as an id that does not exist (readSnapshot decides; the
// content a person may not read is already cut out of what it returns). The file name carries the day the retention clock
// starts from, and only when that is a real calendar day: it comes out of the sealed document and ends up in a header.
export const GET: RequestHandler = ({ locals, params }) =>
  tracksRoute(locals, async (user) => {
    const snapshot = await readSnapshot(user, params.id)
    const doc = parseSnapshotDocument(snapshot.document, snapshot.redactions.map((r) => r.path))
    if (!doc) return new Response(null, { status: 404 })
    // the leaf's verdict is data, not a refusal: the file carries it (and the content hash and the audit entry id) so a copy
    // taken out of the system says on its first page when it does not match what was sealed
    const seal = { verified: verifyIntegrity(snapshot), contentHash: snapshot.contentHash, auditLogId: snapshot.auditLogId }
    const bytes = await renderSnapshotPdf(doc, pdfLabels(), seal)
    const day = anchorDayOf(doc)
    return new Response(bytes as BodyInit, {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="${day ? `handover-${day}` : 'handover'}.pdf"`,
        'content-length': String(bytes.byteLength),
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  })
