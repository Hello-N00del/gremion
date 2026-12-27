import { error, json } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import {
  getProtocol, updateProtocol, upsertAttendance,
  listAttendance, listResolutions, listActionItems, deleteProtocol,
} from '$lib/server/protocols/protocol-db'
import { readInternalPart } from '$lib/server/protocols/protocol-internal-db'
import { sanitizeRichHtml } from '$lib/server/security/html-sanitize'
import { removeMarkedText } from '$lib/server/protocols/struck-html'
import { resolveTenantProtocolDocumentPort } from '$lib/server/protocols/document-port'
import { requireUuidParams } from '$lib/server/protocols/route-ids'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import { seesAllGovernance, viewerCanReadInternalPart, viewerCanSeeProtocol } from '$lib/server/governance/visibility'
import { canDeleteDraft, LIFECYCLE_MESSAGES } from '$lib/governance/protocol-lifecycle'
import { ProtocolNotDeletableError } from '$lib/server/protocols/protocol-status-changed'
import { m } from '$lib/i18n/paraglide/messages.js'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

// The internal part goes only to those who may read it. Everybody else gets no field at all, so
// nobody learns whether there is one. The page still opens when a look-up fails: a reader whose text
// cannot be read is told only that, so it does not look as if there were no internal part to write
// in; where the right itself cannot be looked up there is no field. An administrator's right needs
// no look-up.
async function internalPartFor(
  user: SessionUser,
  protocol: { id: string; committee_id: string },
): Promise<{ internalPart?: string | null; internalPartUnavailable?: true }> {
  let reads = false
  try {
    reads = await viewerCanReadInternalPart(user, protocol.committee_id)
    if (!reads) return {}
    return { internalPart: await readInternalPart(protocol.id) }
  } catch (e) {
    const { code, name } = e as { code?: unknown; name?: unknown }
    console.error('[api/protocols] the internal part could not be read:', code ?? name)
    return reads ? { internalPartUnavailable: true } : {}
  }
}

// R29-F104-KTWIN (kernel twin of F1-FIX-04 / H19, operator decision D-3):
// protocol, attendance, resolutions and action items are returned only when the
// caller may see the protocol (governance/visibility.ts). A hidden protocol
// answers 404, exactly like a missing one, so its existence does not leak.
export async function GET(event: RequestEvent) {
  const user = requireAuth(event)
  requireUuidParams(event, 'id')
  const protocol = await getProtocol(event.params.id!)
  if (!protocol) throw error(404, m['api.minutesNotFound']())
  if (!seesAllGovernance(user)) {
    const unit = await getOrgUnit(protocol.committee_id)
    if (!unit || !(await viewerCanSeeProtocol(user, protocol.committee_id, unit, protocol.status))) {
      throw error(404, m['api.minutesNotFound']())
    }
  }

  const [attendance, resolutions, actionItems, internal] = await Promise.all([
    listAttendance(protocol.id),
    listResolutions(protocol.id),
    listActionItems(protocol.id),
    internalPartFor(user, protocol),
  ])

  const { nextcloud_draft_path: draftPath, ...safeProtocol } = protocol
  // R33b: an ODT draft (path set AND files port present) is the text publish
  // converts; the page must not offer the in-app editor for it.
  // Level 1 unreadable is not "no files module": an existing ODT stays the text, so the page does not offer the
  // in-app editor for it (publish refuses while the state is unknown, and never publishes the in-app text then).
  const docState = await resolveTenantProtocolDocumentPort(event.locals)
  const documentPort = docState.kind === 'port'
  const hasDraftDocument = Boolean(draftPath) && docState.kind !== 'off'
  // A customer that uses the shared Nextcloud, a draft without its document: creating it failed (or the files
  // module was switched on later). The page says so; the in-app editor keeps the text meanwhile.
  const draftDocumentMissing = documentPort && protocol.status === 'draft' && !draftPath
  // R33b: body_html is rendered via {@html}; sanitize on read too so a legacy or
  // directly-written row can never reach the page as live markup (G-011).
  if (safeProtocol.body_html) safeProtocol.body_html = sanitizeRichHtml(safeProtocol.body_html)

  return json({
    protocol: { ...safeProtocol, hasDraftDocument, draftDocumentMissing }, attendance, resolutions, actionItems, ...internal,
  })
}

export async function PATCH(event: RequestEvent) {
  const user = requireAuth(event)
  if (!hasRole(user.roles, Role.CouncilAdmin)) throw error(403, m['api.onlyAdminsCanEdit']())
  requireUuidParams(event, 'id')

  const protocol = await getProtocol(event.params.id!)
  if (!protocol) throw error(404, m['api.minutesNotFound']())
  if (protocol.status === 'published') throw error(403, m['api.publishedMinutesCannotBe']())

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
      throw error(403, m['api.attendanceCanOnlyBe']())
    const { userId, status } = body.attendanceUpdate
    const attendance = await upsertAttendance(protocol.id, userId, status)
    return json({ attendance })
  }

  // F1 (Q1): the in-app protocol body (protocols.body_html). Sanitized on write
  // (G-011); editable only while the protocol is a draft, because a submitted
  // protocol's text is what the committee adopts at publish.
  let bodyHtml: string | undefined
  if (typeof body.bodyHtml === 'string') {
    if (protocol.status !== 'draft') throw error(403, m['api.minutesTextCanOnly']())
    // struck and deleted words go before the filter, which would drop the mark and keep them
    bodyHtml = sanitizeRichHtml(removeMarkedText(body.bodyHtml))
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
    throw error(isAdmin ? 404 : 403, isAdmin ? m['api.minutesNotFound']() : LIFECYCLE_MESSAGES.deleteNotAllowed)
  }
  const verdict = canDeleteDraft(protocol, { userId: user.id, isAdmin })
  if (!verdict.ok) throw error(verdict.reason === 'wrong-state' ? 400 : 403, verdict.message)
  // the author's own draft is own content; another person's draft asks for a recent sign-in first
  if (protocol.created_by !== user.id) {
    const signInAgain = requireRecentSignIn(event.locals)
    if (signInAgain) return signInAgain
  }

  try {
    await deleteProtocol(protocol.id, { draftOnly: true })
  } catch (e) {
    // The guarded statement matched no row: the protocol was submitted, published or deleted
    // after it was read above. Any other failure (the database) stays a server error.
    if (e instanceof ProtocolNotDeletableError) {
      throw error(409, m['api.minutesWereChangedMeantime']())
    }
    throw e
  }

  // The draft document goes with the row. Best effort: the minutes are gone either way, and
  // a leftover draft file is not served anywhere.
  const draftPath = protocol.nextcloud_draft_path
  if (draftPath) {
    try {
      const docState = await resolveTenantProtocolDocumentPort(event.locals)
      if (docState.kind === 'port') await docState.port.deleteDraftFile(draftPath)
      else if (docState.kind === 'unavailable') {
        // The module state could not be read, so the file stays in the shared Nextcloud: say so (no content).
        console.error(`[api/protocols] the draft document of protocol ${protocol.id} was not removed: the module state could not be read`)
      }
    } catch (e) {
      console.error('[api/protocols] draft document removal failed after the protocol was deleted:', e)
    }
  }
  return json({ ok: true })
}
