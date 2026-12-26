import { error, json } from '@sveltejs/kit'
import type { RequestEvent } from '@sveltejs/kit'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import {
  updateResolution, deleteResolution, ResolutionPublishedError, ResolutionNotFoundError,
} from '$lib/server/protocols/protocol-db'
import type { AdoptionMode, RequiredMajority } from '$lib/server/protocols/protocol-db'
import { requireUuidParams } from '$lib/server/protocols/route-ids'
import { requireResolutionText } from '$lib/server/protocols/resolution-text'
import { getDb } from '$lib/server/db'
import { assertResolutionFitsMeeting, requireWholeNumberCounts } from '$lib/server/protocols/resolution-plausibility'
import { decideResolution } from '$lib/server/governance/resolution-decision'
import { getQuorumContext } from '$lib/server/governance/quorum'
import { isDecisionRuleInputError } from '$lib/server/governance/decision-rule'
import { m } from '$lib/i18n/paraglide/messages.js'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

function requireAdmin(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  if (!hasRole(user.roles, Role.CouncilAdmin)) throw error(403, m['api.adminsOnly']())
  return user
}

const notFoundMessage = (): string => m['api.resolutionNotFound']()
const adoptedLockedMessage = (): string => m['api.resolutionAdoptedLocked']()

interface EditableResolutionRow {
  protocol_id: string
  protocol_status: string
  decided_at: string | null
  votes_yes: number | null
  votes_no: number | null
  votes_abstain: number | null
  required_majority: RequiredMajority
  adoption_mode: AdoptionMode
  decision_rule_params: { fraction?: number } | null
}

/**
 * Load the resolution named in the URL and refuse every edit that is not a
 * draft-time correction. 404 when the row is unknown or belongs to another
 * protocol than `params.id`; 403 once the parent protocol is published or the
 * row carries `decided_at` — publish IS adoption, and after it the binding
 * result may change only through the recorded challenge channel, never through
 * an unaudited PATCH/DELETE (mirror of POST's published-protocol refusal).
 */
async function loadEditableResolution(event: RequestEvent): Promise<EditableResolutionRow> {
  const sql = getDb()
  const [current] = await sql<EditableResolutionRow[]>`
    SELECT r.protocol_id, p.status AS protocol_status, r.decided_at,
           r.votes_yes, r.votes_no, r.votes_abstain, r.required_majority,
           r.adoption_mode, r.decision_rule_params
    FROM protocol_resolutions r
    JOIN protocols p ON p.id = r.protocol_id
    WHERE r.id = ${event.params.resId!}`
  if (!current || current.protocol_id !== event.params.id) throw error(404, notFoundMessage())
  if (current.protocol_status === 'published' || current.decided_at != null) {
    throw error(403, adoptedLockedMessage())
  }
  return current
}

/**
 * Run a resolution write and map the db layer's refusals to the SAME answers
 * loadEditableResolution gives. The early check above is a read; a publish (or
 * another admin's delete) can land between it and the write. The lock inside the
 * write statement (protocol-db.ts) is what actually closes that window, and this
 * is how it surfaces: 403 for a locked row, 404 for a vanished one, never a 500
 * and never a silent edit of an adopted row.
 */
async function refusePublished<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (err) {
    if (err instanceof ResolutionPublishedError) throw error(403, adoptedLockedMessage())
    if (err instanceof ResolutionNotFoundError) throw error(404, notFoundMessage())
    throw err
  }
}

export async function PATCH(event: RequestEvent) {
  requireAdmin(event)
  requireUuidParams(event, 'id', 'resId')
  const body = await event.request.json()
  const current = await loadEditableResolution(event)

  // An edit may leave the text alone (undefined: the stored text is kept), but it
  // can never clear it: a decision without text is not stored.
  const text = body.text === undefined ? undefined : requireResolutionText(body.text)

  // INV-5 (T4, mirror of the POST gate): the binding result is never accepted
  // free-hand on an edit either — an acclamation edit uses declared_result;
  // `result` is consulted ONLY for 'withdrawn'.
  if (body.result === 'passed' || body.result === 'rejected') {
    throw error(400, m['api.resultDeterminedByServer']())
  }

  // INV-5: the decision rule AND the adoption procedure are FIXED at creation.
  // An edit never changes them — always work against the values stored on the
  // row, ignoring any client `requiredMajority` / `adoption_mode`, so an admin
  // cannot retroactively pick a rule or mode to flip the outcome after the fact.
  const requiredMajority: RequiredMajority = current.required_majority

  if (current.adoption_mode === 'acclamation') {
    // 'withdrawn' is an author act, honoured IDENTICALLY in both modes — it
    // overrides the chair's declared outcome, exactly as the tally branch returns
    // 'withdrawn' from decideResolution regardless of the tally. Previously the
    // acclamation branch ignored it, so the UI's "Zurückziehen" (which sends
    // { result: 'withdrawn' } for acclamation rows too) was a silent no-op. To
    // un-withdraw, send a fresh declared_result — the mirror of the tally branch's
    // "edit the tallies to recompute" un-withdraw path.
    if (body.result === 'withdrawn') {
      const resolution = await refusePublished(() => updateResolution(event.params.resId!, {
        text,
        result: 'withdrawn',
        requiredMajority,
      }))
      return json({ resolution })
    }
    const declaredResult = body.declared_result ?? body.declaredResult
    if (declaredResult !== undefined && declaredResult !== 'passed' && declaredResult !== 'rejected') {
      throw error(400, m['api.declaredResultMustBe']())
    }
    // Informational tally: all three counts or none (DB votes_mode CHECK mirror).
    const votesYes = body.votes_yes ?? body.votesYes
    const votesNo = body.votes_no ?? body.votesNo
    const votesAbstain = body.votes_abstain ?? body.votesAbstain
    const providedVotes = [votesYes, votesNo, votesAbstain]
      .filter((v) => v !== undefined && v !== null).length
    if (providedVotes !== 0 && providedVotes !== 3) {
      throw error(400, m['api.informativeVoteCountsEither']())
    }
    // An informational count is a JSON number, like a tally: the integer column never
    // sees a client string.
    requireWholeNumberCounts(votesYes, votesNo, votesAbstain)
    // Any edit of a declared (not withdrawn) decision needs a quorate meeting, and an
    // informational count has to fit the members present (mirror of the POST gate).
    assertResolutionFitsMeeting(
      {
        required_majority: requiredMajority,
        adoption_mode: 'acclamation',
        votes_yes: providedVotes === 3 ? votesYes : null,
        votes_no: providedVotes === 3 ? votesNo : null,
        votes_abstain: providedVotes === 3 ? votesAbstain : null,
      },
      await getQuorumContext(current.protocol_id),
    )
    const resolution = await refusePublished(() => updateResolution(event.params.resId!, {
      text,
      ...(providedVotes === 3 ? { votesYes, votesNo, votesAbstain } : {}),
      ...(declaredResult !== undefined ? { result: declaredResult } : {}),
      requiredMajority,
    }))
    return json({ resolution })
  }

  const votesYes = body.votes_yes ?? body.votesYes ?? current.votes_yes ?? 0
  const votesNo = body.votes_no ?? body.votesNo ?? current.votes_no ?? 0
  const votesAbstain = body.votes_abstain ?? body.votesAbstain ?? current.votes_abstain ?? 0

  // Fraction range guard (mirror of the POST boundary): a support_threshold row
  // recomputes against its STORED fraction. Should that fraction ever be out of
  // (0, 1] or NaN (e.g. a legacy/corrupt row), return a clean 400 rather than
  // letting the engine throw InvalidDecisionRuleParamsError → 500.
  if (requiredMajority === 'support_threshold') {
    const fraction = current.decision_rule_params?.fraction
    if (typeof fraction !== 'number' || Number.isNaN(fraction) || fraction <= 0 || fraction > 1) {
      throw error(400, m['api.storedDecisionRuleParams']())
    }
  }

  // INV-5: recompute the binding result server-side from the (possibly patched)
  // tallies + the fixed rule. The engine is asked without its own quorum throw
  // (enforceQuorum: false): a row nobody has voted on yet is a placeholder a
  // not-yet-quorate meeting may hold. Every other decision is checked below
  // against the quorum context the engine read, as on POST; publish enforces
  // quorum again at adoption.
  const decision = await decideResolution({
    protocolId: current.protocol_id,
    votesYes,
    votesNo,
    votesAbstain,
    requiredMajority,
    // T4↔T3 seam: a support_threshold row recomputes against the params FIXED
    // at creation (stored on the row), never a client-supplied fraction — the
    // rule and its params are immutable post-creation (INV-5).
    params: current.decision_rule_params ?? undefined,
    withdrawn: body.result === 'withdrawn',
    enforceQuorum: false,
  }).catch((err: unknown) => {
    // A malformed patched tally, or a stored rule id the engine no longer
    // knows, is answered with a 400 (mirror of the POST boundary), not a 500.
    if (isDecisionRuleInputError(err)) throw error(400, m['api.invalidVotingData']({ message: err.message }))
    throw err
  })

  // quorum is null only for a withdrawn resolution, which is no vote.
  if (decision.quorum) {
    assertResolutionFitsMeeting(
      {
        required_majority: requiredMajority,
        adoption_mode: 'tally',
        votes_yes: votesYes,
        votes_no: votesNo,
        votes_abstain: votesAbstain,
      },
      decision.quorum,
    )
  }

  const resolution = await refusePublished(() => updateResolution(event.params.resId!, {
    text,
    votesYes,
    votesNo,
    votesAbstain,
    result: decision.result,
    requiredMajority,
  }))
  return json({ resolution })
}

export async function DELETE(event: RequestEvent) {
  requireAdmin(event)
  requireUuidParams(event, 'id', 'resId')
  await loadEditableResolution(event)
  const signInAgain = requireRecentSignIn(event.locals)
  if (signInAgain) return signInAgain
  await refusePublished(() => deleteResolution(event.params.resId!))
  return new Response(null, { status: 204 })
}
