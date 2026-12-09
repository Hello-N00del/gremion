// modules/handover/app/lib/server/handover/signing.ts
//
// Signing a handover: only the designated signatory themself (the leaf checks the same), with a FRESH step-up:
// LoA 2 within the platform window (STEPUP_FRESHNESS_SECONDS, default 300, read as erasure/step-up.ts reads it).
// No fresh step-up is 401 { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }, and the page sends the person to the
// step-up and back. The leaf records the time of the authentication as `stepUpAt`, so the sealed snapshot says
// when the person last proved who they are, not when they clicked.
//
// Order of the checks: the event must be visible (404), the signatory must be the person (403: somebody else
// signing for them is refused before their step-up is even looked at), then the step-up (401). A signature that
// is already recorded is a repeat (a double click): it needs no new step-up and writes nothing.
//
// The last signature of the signing floor finishes the event (finish.ts): freeze, audit entry, finalize. The
// signature stands even when that cannot complete right now (the audit write failed, a section was emptied in
// between): the answer then shows the event as it is (`snapshotPending`), and POST /finish repeats the finish.
// audit_mismatch and every other failure is surfaced.
import { env } from '$env/dynamic/private'
import { LOA, evaluateStepUp } from '$lib/auth/step-up'
import { eventsClient, EventsServiceError, type EventsClient, type EventView } from './backend/events-client'
import { HandoverServiceError } from './backend/http'
import { finishEvent } from './finish'
import { authorizeEvent, type EventAccess } from './roles'

/** The person who signs: id, realm roles and the step-up facts of the session. */
export interface SignUser {
  id: string
  roles: readonly string[]
  loa: number
  /** auth_time, epoch seconds. */
  authTime: number
}

/** The platform-wide freshness window, as erasure/step-up.ts reads it (no off switch). */
function freshnessSeconds(): number {
  const n = Number(env.STEPUP_FRESHNESS_SECONDS ?? '300')
  return Number.isFinite(n) && n > 0 ? n : 300
}

// What a finish may refuse for a reason that is not the signature's: the gate or the floor, the state.
const FINISH_REFUSALS: ReadonlySet<string> = new Set(['gate_open', 'floor_not_met', 'wrong_state'])

export interface SignDeps {
  events: Pick<EventsClient, 'sign' | 'get'>
  access: Pick<EventAccess, 'authorize'>
  finish: (user: { id: string; roles: readonly string[] }, eventId: string) => Promise<EventView>
  now: () => number
}

export interface Signer {
  signEvent: (user: SignUser, eventId: string, signatoryId: string, capacity: string) => Promise<EventView>
}

export function createSigner(deps: SignDeps): Signer {
  return {
    async signEvent(user, eventId, signatoryId, capacity) {
      const actor = { id: user.id, roles: user.roles }
      const { view } = await deps.access.authorize(actor, eventId, 'read')
      const signatory = view.signatories.find((s) => s.id === signatoryId.toLowerCase() || s.id === signatoryId)
      if (!signatory) throw new EventsServiceError(404, 'not_found')
      if (signatory.userId !== user.id) throw new EventsServiceError(403, 'forbidden')

      if (signatory.signedAt === null) {
        const decision = evaluateStepUp({ loa: user.loa, authTime: user.authTime }, LOA.STEP_UP, { nowMs: deps.now(), freshnessSeconds: freshnessSeconds() })
        if (!decision.ok) throw new EventsServiceError(401, 'STEP_UP_REQUIRED', { requiredLoa: LOA.STEP_UP })
      }

      await deps.events.sign(user.id, view.id, signatory.id, { stepUpAt: new Date(user.authTime * 1000).toISOString(), capacity })

      const after = await deps.events.get(user.id, view.id)
      if (!after.floor.ok || after.state === 'SIGNED') return after
      try {
        return await deps.finish(actor, view.id)
      } catch (err) {
        const pending = err instanceof EventsServiceError && err.code === 'audit_pending'
        const refused = err instanceof HandoverServiceError && err.code !== undefined && FINISH_REFUSALS.has(err.code)
        if (!pending && !refused) throw err
        console.warn(`[handover] the last signature is recorded; the finish is waiting (${pending ? 'audit_pending' : (err as HandoverServiceError).code})`)
        return deps.events.get(user.id, view.id)
      }
    },
  }
}

const defaultSigner = createSigner({
  events: eventsClient,
  access: { authorize: authorizeEvent },
  finish: finishEvent,
  now: () => Date.now(),
})

/** See the file header. */
export const signEvent = defaultSigner.signEvent
