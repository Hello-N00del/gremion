import { error, json } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import {
  getProtocol, setProtocolStatus, updateProtocol,
  listResolutions, assignGlobalNrs, recordResolutionAdoptions, isVotingMemberOfBody,
  type ProtocolResolution,
} from '$lib/server/protocols/protocol-db'
import { requireUuidParams } from '$lib/server/protocols/route-ids'
import { evaluateApprover, APPROVAL_MESSAGES } from '$lib/governance/protocol-approval'
import { convertOdtToHtml, convertOdtToPdf } from '$lib/server/documents/collabora-convert'
import { resolveTenantProtocolDocumentPort } from '$lib/server/protocols/document-port'
import { getDb } from '$lib/server/db'
import { getQuorumContext } from '$lib/server/governance/quorum'
import { firstMisfittingResolution } from '$lib/governance/resolution-plausibility'
import type { PgTransaction } from '$lib/server/db/tx'
import { sanitizeRichHtml } from '$lib/server/security/html-sanitize'
import { untalliedResolutionsMessage, UNTALLIED_RESOLUTION_CODE } from '$lib/governance/resolution-vote-state'
import { UntalliedResolutionError, untalliedResolutionMessage } from '$lib/server/protocols/untallied-resolution'
import { ProtocolStatusChangedError, protocolStatusChangedMessage } from '$lib/server/protocols/protocol-status-changed'
import { m } from '$lib/i18n/paraglide/messages.js'

// G-011: Collabora-converted HTML is stored in body_html and rendered via
// {@html} in the protocol detail page. The sanitizer + allowlist now lives
// in `$lib/server/security/html-sanitize` so news (G-011 analog) reuses the
// same tested implementation. See that module for the tag/attr allowlist
// and the data:/javascript:/vbscript: URI-attribute hook.

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

/**
 * The adoption gates of a publish, on one list of resolutions: nothing nobody voted
 * on, and a binding resolution only when the meeting was beschlussfähig.
 *
 * Publish IS adoption, and a counted resolution nobody voted on (0/0/0, stored with
 * the rule engine's placeholder "rejected") is not a decision: it must never be
 * stamped and written to the audit chain as one. Refused first, since the way out
 * (enter the count, withdraw or delete) also decides whether a quorum is needed at
 * all. A consent resolution with an empty tally is adopted (silence adopts) and
 * passes. A withdrawn resolution is not a vote and needs no quorum. A stored count
 * that no longer fits the members present (attendance lowered after the decision was
 * saved) is refused too. Throws 422.
 */
async function assertAdoptable(
  protocolId: string,
  resolutions: readonly ProtocolResolution[],
  tx?: PgTransaction,
): Promise<void> {
  const untallied = untalliedResolutionsMessage(resolutions)
  if (untallied) throw error(422, { message: untallied, code: UNTALLIED_RESOLUTION_CODE })

  if (resolutions.some((r) => r.result !== 'withdrawn')) {
    const quorum = await getQuorumContext(protocolId, tx)
    if (!quorum.quorate) {
      throw error(
        422,
        m['api.notQuorateVotingMembers']({ presentVotingCount: quorum.presentVotingCount, eligibleVotingCount: quorum.eligibleVotingCount }),
      )
    }
    // The attendance can be lowered after a decision was stored, so the stored counts
    // are held against the members present again, with the rule the write routes use.
    // Once the protocol is submitted the attendance is frozen, so the way out is to
    // withdraw (or delete) the decision; the submit gate keeps new cases from getting here.
    const misfit = firstMisfittingResolution(resolutions, quorum)
    if (misfit) {
      throw error(422, m['api.resolutionCanBeWithdrawn']({ message: misfit.refusal.message }))
    }
  }
}

export async function POST(event: RequestEvent) {
  const user = requireAuth(event)
  requireUuidParams(event, 'id')
  const isAdmin = hasRole(user.roles, Role.CouncilAdmin)

  const protocol = await getProtocol(event.params.id!)
  // Someone who may not approve at all gets the same answer whether or not the protocol exists.
  if (!protocol) throw error(isAdmin ? 404 : 403, isAdmin ? m['api.minutesNotFound']() : APPROVAL_MESSAGES['not-eligible'])

  // Publishing needs a second person: an admin or a voting member of the body who is neither the
  // person who submitted the protocol nor the one who created it (governance/protocol-approval).
  // Decided here, before any file is moved, so a direct POST is refused exactly like the page's button.
  const verdict = evaluateApprover(protocol, {
    userId: user.id,
    isAdmin,
    isVotingMember: isAdmin ? false : await isVotingMemberOfBody(protocol.committee_id, user.id),
  })
  if (!verdict.ok) throw error(403, verdict.message)
  if (protocol.status !== 'submitted') throw error(400, m['api.onlySubmittedMinutesCan']())

  // Governance Core INV-5 — quorum gates ADOPTION (publish), not draft
  // data-entry. Checked BEFORE any Nextcloud side-effects so a non-quorate
  // protocol fails fast without moving files. A protocol carrying any binding
  // (non-withdrawn) resolution may only be published if the meeting was
  // beschlussfähig; a withdrawn resolution is not a vote and needs no quorum.
  const resolutions = await listResolutions(protocol.id)
  // Fail fast, before any file move: see assertAdoptable. The same gate runs again
  // on the resolutions as the publish transaction reads them (below).
  await assertAdoptable(protocol.id, resolutions)

  // F1 (operator ruling Q1, 2026-10-21) + R33b: the protocol body lives IN-APP
  // (protocols.body_html) and publish never needs Nextcloud when there is no
  // ODT. When an ODT exists (files module on, draft path set) it IS the reviewed
  // artefact: publish must use it, and any failure propagates (no silent
  // fallback to a different text). The body_html fallback applies only when
  // there is no ODT to read (files off, or never uploaded).
  const docState = await resolveTenantProtocolDocumentPort(event.locals)
  // Level 1 (the platform enablement) could not be read: whether the files module is served is unknown. With an
  // ODT draft that is NOT "no files module": the in-app fallback would publish another text than the reviewed
  // one, and a publish cannot be undone. Refuse before anything is written or moved; the caller may retry.
  if (docState.kind === 'unavailable' && protocol.nextcloud_draft_path) {
    throw error(503, m['api.documentServiceNotAvailable']())
  }
  const docs = docState.kind === 'port' ? docState.port : undefined
  let bodyHtml = ''
  let publishedDir: string | undefined
  let pdfNextcloudPath: string | undefined
  const draftPath = protocol.nextcloud_draft_path
  // Undo the ODT move when publish fails after it, so a failed publish never
  // orphans the reviewed ODT in the published dir (best effort, logged).
  const restoreOdt = async () => {
    if (!docs || !draftPath || !publishedDir) return
    try {
      await docs.restoreDraftFile?.(draftPath, publishedDir)
    } catch (e) {
      console.error('[api/protocols/publish] could not move the ODT back to the drafts:', e)
    }
  }
  if (docs && draftPath) {
    // #235 (defect 1): use the genuine NextcloudClient surface via the port.
    const odtBuffer = await docs.downloadDraft(draftPath)
    const [rawBodyHtml, pdfBuffer] = await Promise.all([
      convertOdtToHtml(odtBuffer),
      convertOdtToPdf(odtBuffer),
    ])
    // G-011: sanitize before any storage, downstream calls, or rendering.
    bodyHtml = sanitizeRichHtml(rawBodyHtml)
    // Side-effecting Nextcloud moves/uploads happen BEFORE the DB transaction
    // so the tx window stays short; if either fails we abort before mutating.
    publishedDir = await docs.publishFile(protocol.id, draftPath)
    try {
      // #235 (defect 4): persist the PDF's NC-relative path (public PDF proxies).
      pdfNextcloudPath = await docs.uploadPublishedPdf(publishedDir, pdfBuffer)
    } catch (e) {
      await restoreOdt()
      throw e
    }
  } else {
    if (!protocol.body_html) throw error(400, m['api.noMinutesTextAvailable']())
    bodyHtml = sanitizeRichHtml(protocol.body_html)
  }

  const year = new Date(protocol.meeting_date).getFullYear()

  // #235 (defect 3): persist body_html / paths, assign resolution numbers, and
  // flip the status to 'published' inside ONE transaction. updateProtocol runs
  // FIRST (with allowPublished so its own status!='published' guard is bypassed)
  // — running setProtocolStatus first would make updateProtocol's guard match
  // zero rows and throw, leaving a half-published row. Wrapping the trio in a
  // single sql.begin makes any failure roll the whole unit back.
  // #235 (defect 2): assignGlobalNrs numbers resolutions SEQUENTIALLY on the tx
  // (was Promise.all over a check-then-act COUNT, handing every resolution the
  // same B-number).
  let updated
  // Set once every statement ran: a throw after that is from COMMIT, whose
  // outcome is unknown, so the ODT must stay where it is.
  let stmtsDone = false
  try {
    updated = await getDb().begin(async (tx) => {
      await updateProtocol(
        protocol.id,
        { bodyHtml, nextcloudPublishedPath: publishedDir, pdfNextcloudPath },
        { tx, allowPublished: true },
      )
      // Re-read the resolutions on the transaction, after updateProtocol took the
      // protocol row: the list read at the top is from before the file conversion, so
      // the rows as this transaction sees them must pass the SAME gates (untallied,
      // quorum) as the early read before they are numbered and adopted. Edits,
      // deletes and added resolutions are serialised by the row lock: each of those
      // statements carries its own status guard (FOR SHARE on the protocol row), so
      // one that starts while this transaction is open waits for the commit and is
      // then refused. The quorum check runs on the transaction handle, never on the
      // pool. A 422 here rolls the transaction back.
      const current = await listResolutions(protocol.id, { tx })
      await assertAdoptable(protocol.id, current, tx)
      await assignGlobalNrs(protocol.committee_id, year, current.map((r) => r.id), tx)
      // INV-5 + INV-1 (#320, ported gremion#22 G2): publish IS adoption. Stamp
      // decided_at on each binding resolution and append a tamper-evident
      // audit_log decision record — on THIS tx, so they commit or roll back
      // atomically with the status→'published' flip. Withdrawn resolutions are
      // skipped inside the helper (not a vote → no decision).
      await recordResolutionAdoptions(user.id, current, tx)
      // Returned last so `updated` reflects the final published row.
      // The approver is recorded with the time, on the same transaction as the flip.
      // expectFrom: the row is locked by the updateProtocol above, so a withdraw that committed
      // after the early status check is seen here and refuses the publish (409 below) instead
      // of publishing a draft that nobody submitted.
      const published = await setProtocolStatus(protocol.id, 'published', {
        tx,
        actorId: user.id,
        expectFrom: 'submitted',
        // The approver was judged against this submission: a record withdrawn and submitted
        // again while the files were converted is another submission and is refused.
        expectSubmission: { submittedBy: protocol.submitted_by, submittedAt: protocol.submitted_at },
      })
      stmtsDone = true
      return published
    })
  } catch (e) {
    if (!stmtsDone) await restoreOdt()
    // The adoption record found a row without a vote that the check above did
    // not see (it changed in between). The transaction rolled back; answer like
    // the early check instead of a 500.
    if (e instanceof ProtocolStatusChangedError) throw error(409, protocolStatusChangedMessage())
    if (e instanceof UntalliedResolutionError) {
      throw error(422, { message: untalliedResolutionMessage(), code: UNTALLIED_RESOLUTION_CODE })
    }
    throw e
  }

  // (open-core carve) The calendar module's G-075 minutes-automation extractor was
  // triggered here via internalFetch('/api/calendar/automations/minutes'). The
  // calendar module is not part of the governance kernel; when re-added it
  // registers a protocol-published hook instead of being called by name here.

  return json({ protocol: updated })
}
