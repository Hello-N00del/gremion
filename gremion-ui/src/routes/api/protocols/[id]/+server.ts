import { error, json } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import {
  getProtocol, updateProtocol, upsertAttendance,
  listAttendance, listResolutions, listActionItems, deleteProtocol,
} from '$lib/server/protocols/protocol-db'
import { sanitizeRichHtml } from '$lib/server/security/html-sanitize'
import { getTenantProtocolDocumentPort } from '$lib/server/protocols/document-port'
import { requireUuidParams } from '$lib/server/protocols/route-ids'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import { seesAllGovernance, viewerCanSeeProtocol } from '$lib/server/governance/visibility'
import { canDeleteDraft, LIFECYCLE_MESSAGES } from '$lib/governance/protocol-lifecycle'
import { ProtocolNotDeletableError } from '$lib/server/protocols/protocol-status-changed'

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

// R29-F104-KTWIN (kernel twin of F1-FIX-04 / H19, operator decision D-3):
// protocol, attendance, resolutions and action items are returned only when the
// caller may see the protocol (governance/visibility.ts). A hidden protocol
// answers 404, exactly like a missing one, so its existence does not leak.
export async function GET(event: RequestEvent) {
  const user = requireAuth(event)
  requireUuidParams(event, 'id')
  const protocol = await getProtocol(event.params.id!)
  if (!protocol) throw error(404, 'Protokoll nicht gefunden')
  if (!seesAllGovernance(user)) {
    const unit = await getOrgUnit(protocol.committee_id)
    if (!unit || !(await viewerCanSeeProtocol(user, protocol.committee_id, unit, protocol.status))) {
      throw error(404, 'Protokoll nicht gefunden')
    }
  }

  const [attendance, resolutions, actionItems] = await Promise.all([
    listAttendance(protocol.id),
    listResolutions(protocol.id),
    listActionItems(protocol.id),
  ])

  const { nextcloud_draft_path: draftPath, ...safeProtocol } = protocol
  // R33b: an ODT draft (path set AND files port present) is the text publish
  // converts; the page must not offer the in-app editor for it.
  const documentPort = Boolean(getTenantProtocolDocumentPort())
  const hasDraftDocument = Boolean(draftPath) && documentPort
  // A customer that uses the shared Nextcloud, a draft without its document: creating it failed (or the files
  // module was switched on later). The page says so; the in-app editor keeps the text meanwhile.
  const draftDocumentMissing = documentPort && protocol.status === 'draft' && !draftPath
  // R33b: body_html is rendered via {@html}; sanitize on read too so a legacy or
  // directly-written row can never reach the page as live markup (G-011).
  if (safeProtocol.body_html) safeProtocol.body_html = sanitizeRichHtml(safeProtocol.body_html)

  return json({ protocol: { ...safeProtocol, hasDraftDocument, draftDocumentMissing }, attendance, resolutions, actionItems })
}

export async function PATCH(event: RequestEvent) {
  const user = requireAuth(event)
  if (!hasRole(user.roles, Role.CouncilAdmin)) throw error(403, 'Nur Admins können Protokolle bearbeiten')
  requireUuidParams(event, 'id')

  const protocol = await getProtocol(event.params.id!)
  if (!protocol) throw error(404, 'Protokoll nicht gefunden')
  if (protocol.status === 'published') throw error(403, 'Veröffentlichte Protokolle können nicht bearbeitet werden')

  const body = await event.request.json()

  // Attendance capture (INV-5 quorum input): AttendanceChips PATCHes a single
  // roster cycle as { attendanceUpdate: { userId, status } }. This was silently
  // ignored before — the upsert below is what makes the attendance roster (and
  // therefore the quorum count) editable at all. Handled as its own branch so a
  // status cycle never falls through into the protocol-field COALESCE update.
  if (body.attendanceUpdate) {
    // INV-5 integrity: attendance is the quorum input, so it may only change
    // while the protocol is a draft. Once submitted (out for the approval vote)
    // or published, the roster is frozen — otherwise an admin could silently
    // shift the quorum count of a protocol that is mid-vote.
    if (protocol.status !== 'draft')
      throw error(403, 'Anwesenheit kann nur im Entwurf bearbeitet werden')
    const { userId, status } = body.attendanceUpdate
    const attendance = await upsertAttendance(protocol.id, userId, status)
    return json({ attendance })
  }

  // F1 (Q1): the in-app protocol body (protocols.body_html). Sanitized on write
  // (G-011); editable only while the protocol is a draft, because a submitted
  // protocol's text is what the committee adopts at publish.
  let bodyHtml: string | undefined
  if (typeof body.bodyHtml === 'string') {
    if (protocol.status !== 'draft') throw error(403, 'Der Protokolltext kann nur im Entwurf bearbeitet werden')
    bodyHtml = sanitizeRichHtml(body.bodyHtml)
  }

  const updated = await updateProtocol(protocol.id, {
    location: body.location,
    title: body.title,
    bodyHtml,
    guestEditEnabled: body.guestEditEnabled,
  })
  return json({ protocol: updated })
}

// A draft that was started by mistake, or a test record, can be removed. Only a draft: a
// submitted protocol is withdrawn first, a published one stays for good (the statement
// itself refuses both, so a submit or a publish landing right before the delete wins).
// An admin or the person who created the draft may delete it; the page's button reflects
// the same function.
export async function DELETE(event: RequestEvent) {
  const user = requireAuth(event)
  requireUuidParams(event, 'id')
  const isAdmin = hasRole(user.roles, Role.CouncilAdmin)

  const protocol = await getProtocol(event.params.id!)
  // Someone who may not delete at all gets the same answer whether or not the protocol exists.
  if (!protocol) {
    throw error(isAdmin ? 404 : 403, isAdmin ? 'Protokoll nicht gefunden' : LIFECYCLE_MESSAGES.deleteNotAllowed)
  }
  const verdict = canDeleteDraft(protocol, { userId: user.id, isAdmin })
  if (!verdict.ok) throw error(verdict.reason === 'wrong-state' ? 400 : 403, verdict.message)

  try {
    await deleteProtocol(protocol.id, { draftOnly: true })
  } catch (e) {
    // The guarded statement matched no row: the protocol was submitted, published or deleted
    // after it was read above. Any other failure (the database) stays a server error.
    if (e instanceof ProtocolNotDeletableError) {
      throw error(409, 'Das Protokoll wurde in der Zwischenzeit geändert und kann nicht mehr gelöscht werden. Bitte die Seite neu laden.')
    }
    throw e
  }

  // The draft document goes with the row. Best effort: the minutes are gone either way, and
  // a leftover draft file is not served anywhere.
  const draftPath = protocol.nextcloud_draft_path
  if (draftPath) {
    try {
      await getTenantProtocolDocumentPort()?.deleteDraftFile(draftPath)
    } catch (e) {
      console.error('[api/protocols] draft document removal failed after the protocol was deleted:', e)
    }
  }
  return json({ ok: true })
}
