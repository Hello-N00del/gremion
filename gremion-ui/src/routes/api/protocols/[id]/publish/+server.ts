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
import { internalPartDigest } from '$lib/server/protocols/protocol-internal-db'
import { evaluateApprover, APPROVAL_MESSAGES } from '$lib/governance/protocol-approval'
import { convertOdtToPdf } from '$lib/server/documents/collabora-convert'
import { previewHash, publicText, readPublicBody, readPublicSource } from '$lib/server/protocols/public-rendition'
import { PREVIEW_OUTDATED_CODE, PREVIEW_REQUIRED_CODE } from '$lib/governance/public-preview'
import { getDb } from '$lib/server/db'
import { getQuorumContext } from '$lib/server/governance/quorum'
import { firstMisfittingResolution } from '$lib/governance/resolution-plausibility'
import type { PgTransaction } from '$lib/server/db/tx'
import { untalliedResolutionsMessage, UNTALLIED_RESOLUTION_CODE } from '$lib/governance/resolution-vote-state'
import { UntalliedResolutionError, untalliedResolutionMessage } from '$lib/server/protocols/untallied-resolution'
import { ProtocolStatusChangedError, protocolStatusChangedMessage } from '$lib/server/protocols/protocol-status-changed'
import { m } from '$lib/i18n/paraglide/messages.js'

// G-011: the converted text is stored in body_html and rendered via {@html}, so
// it is sanitized first (protocols/public-rendition.ts, shared with the preview).

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

/** The hash of the preview the approver saw (public-preview), as the request carries it. */
async function previewedHash(event: RequestEvent): Promise<string | undefined> {
  const body: unknown = await event.request.json().catch(() => null)
  const hash = (body as { previewHash?: unknown } | null)?.previewHash
  return typeof hash === 'string' && hash ? hash : undefined
}

function refuseOutdatedPreview(): never {
  error(409, { message: m['api.previewOutdated'](), code: PREVIEW_OUTDATED_CODE })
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
  // Nothing is published that the approver was not shown: the request names the preview it saw.
  const previewed = await previewedHash(event)
  if (!previewed) throw error(409, { message: m['api.previewRequired'](), code: PREVIEW_REQUIRED_CODE })

  // Governance Core INV-5 — quorum gates ADOPTION (publish), not draft
  // data-entry. Checked BEFORE any Nextcloud side-effects so a non-quorate
  // protocol fails fast without moving files. A protocol carrying any binding
  // (non-withdrawn) resolution may only be published if the meeting was
  // beschlussfähig; a withdrawn resolution is not a vote and needs no quorum.
  const resolutions = await listResolutions(protocol.id)
  // Fail fast, before any file move: see assertAdoptable. The same gate runs again
  // on the resolutions as the publish transaction reads them (below).
  await assertAdoptable(protocol.id, resolutions)

  // Where the text comes from (the draft document or the in-app text) is read once, and what is read
  // here is what gets converted and stored. It must still be what the approver was shown, before any
  // file is converted or moved.
  const committee = await readPublicBody(protocol.committee_id)
  const source = await readPublicSource(protocol, event.locals)
  // Publish holds a digest of the internal part, never its text: nothing here can put it into a document.
  const internalDigest = await internalPartDigest(protocol.id)
  if (previewHash({ protocol, body: committee, source, resolutions, internalPartDigest: internalDigest }) !== previewed) {
    refuseOutdatedPreview()
  }

  let bodyHtml = ''
  let publishedDir: string | undefined
  let pdfNextcloudPath: string | undefined
  // Undo the ODT move when publish fails after it, so a failed publish never
  // orphans the reviewed ODT in the published dir (best effort, logged).
  const restoreOdt = async () => {
    if (source.kind !== 'document' || !publishedDir) return
    try {
      await source.docs.restoreDraftFile?.(source.draftPath, publishedDir)
    } catch (e) {
      console.error('[api/protocols/publish] could not move the ODT back to the drafts:', e)
    }
  }
  if (source.kind === 'document') {
    // #235 (defect 1): use the genuine NextcloudClient surface via the port.
    const [html, pdfBuffer] = await Promise.all([publicText(source), convertOdtToPdf(source.bytes)])
    bodyHtml = html
    // Side-effecting Nextcloud moves/uploads happen BEFORE the DB transaction
    // so the tx window stays short; if either fails we abort before mutating.
    publishedDir = await source.docs.publishFile(protocol.id, source.draftPath)
    try {
      // #235 (defect 4): persist the PDF's NC-relative path (public PDF proxies).
      pdfNextcloudPath = await source.docs.uploadPublishedPdf(publishedDir, pdfBuffer)
    } catch (e) {
      await restoreOdt()
      throw e
    }
  } else {
    bodyHtml = await publicText(source)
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
      const row = await updateProtocol(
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
      // The title, the resolutions and the body (name, public or not) can change while the files are
      // converted: what this transaction reads must still be what was previewed. A refusal rolls back.
      const now = {
        protocol: row,
        body: await readPublicBody(protocol.committee_id, tx),
        internalPartDigest: await internalPartDigest(protocol.id, tx),
      }
      if (previewHash({ ...now, source, resolutions: current }) !== previewed) {
        refuseOutdatedPreview()
      }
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

  // Publishing writes nothing to the calendar: the published page offers the dates in the minutes, and the
  // calendar module writes them on confirmation (api/calendar/automations/minutes/protocol/[id]).

  return json({ protocol: updated })
}
