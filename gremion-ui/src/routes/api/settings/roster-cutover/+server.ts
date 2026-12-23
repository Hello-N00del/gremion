import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { LOA, evaluateStepUp } from '$lib/auth/step-up'
import { Role } from '$lib/auth/types'
import { checkRight, rightDenied } from '$lib/rights/check'
import { getKeycloakAdminClientForCurrentTenant } from '$lib/server/keycloak-admin'
import { cutoverStatus, flipCutover, previewCutover, rollbackCutover, runCutover, type CutoverAction, type CutoverOutcome } from '$lib/server/roster/cutover'
import { logFailure } from '$lib/server/roster/diagnostics'
import { KernelRosterUnavailableError } from '$lib/server/roster/types'
import { env } from '$env/dynamic/private'

// User management (U7): the roster cutover of one customer. GET answers the state (the source, the last run's counts, the modules that decide
// from the kernel); POST { action } runs one of preview | run | flip | rollback | force-rollback ({ action: 'force-rollback', confirm: 'restored' }).
//
// It-admin (the old ladder: before the backfill the kernel model holds no grant, so a grant could not open the way in), and POST needs a
// fresh second factor. Every action is audited by the cutover itself (`roster.cutover.<action>`, `<administration body id>:<run id>:<result>`).
// Bodies carry counts, ids and codes only, never a name or an address.
//
// 200 ok | forced; 400 BAD_INPUT; 401 STEP_UP_REQUIRED; 403 not allowed; 409 blocked, or refused with a code (already_flipped, run_in_progress,
// catalogue_not_synced, kinds_missing, no_council_admin, not_flipped, no_snapshot, rollback_blocked); 503 cutover_failed (nothing is claimed).
const SITE_GET = 'gremion-ui/src/routes/api/settings/roster-cutover/+server.ts#GET:GET:1'
const SITE_POST = 'gremion-ui/src/routes/api/settings/roster-cutover/+server.ts#POST:POST:1'
const ACTIONS: readonly string[] = ['preview', 'run', 'flip', 'rollback', 'force-rollback']

function stepUpFreshnessSeconds(): number {
  const n = Number(env.STEPUP_FRESHNESS_SECONDS ?? '300')
  return Number.isFinite(n) && n > 0 ? n : 300
}

/** The outcome as a response: the subjects of the admin holders stay on the server. */
function respond(o: CutoverOutcome): Response {
  const report = o.report ? { ...o.report, adminSubjects: undefined } : undefined
  const body = { ...o, report }
  if (o.result === 'ok' || o.result === 'forced') return json({ success: true, ...body })
  return json({ success: false, ...body }, { status: 409 })
}

export const GET: RequestHandler = async (event) => {
  const user = event.locals.user
  if (!user || !(await checkRight(event, user, { right: 'idt.settings.manage', scope: 'customer', legacy: Role.ITAdmin, site: SITE_GET, module: 'kernel' }))) {
    return rightDenied()
  }
  try {
    return json({ success: true, ...(await cutoverStatus()) })
  } catch (err) {
    logFailure('the state could not be read', err)
    return json({ success: false, code: 'cutover_failed', error: 'the cutover state could not be read' }, { status: 503 })
  }
}

export const POST: RequestHandler = async (event) => {
  const user = event.locals.user
  if (!user || !(await checkRight(event, user, { right: 'idt.settings.manage', scope: 'customer', legacy: Role.ITAdmin, site: SITE_POST, module: 'kernel' }))) {
    return rightDenied()
  }
  const decision = evaluateStepUp({ loa: user.loa, authTime: user.authTime }, LOA.STEP_UP, { nowMs: Date.now(), freshnessSeconds: stepUpFreshnessSeconds() })
  if (!decision.ok) return json({ error: 'STEP_UP_REQUIRED', requiredLoa: LOA.STEP_UP }, { status: 401 })

  const body = (await event.request.json().catch(() => null)) as { action?: unknown; confirm?: unknown } | null
  if (typeof body !== 'object' || body === null || typeof body.action !== 'string' || !ACTIONS.includes(body.action)) {
    return json({ success: false, code: 'BAD_INPUT', error: 'action is one of preview, run, flip, rollback, force-rollback' }, { status: 400 })
  }
  const action = body.action as CutoverAction
  if (action === 'force-rollback' && body.confirm !== 'restored') {
    return json({ success: false, code: 'BAD_INPUT', error: "force-rollback needs confirm: 'restored'" }, { status: 400 })
  }

  const deps = { kc: getKeycloakAdminClientForCurrentTenant(), actorId: user.id }
  try {
    switch (action) {
      case 'preview':
        return respond(await previewCutover(deps))
      case 'run':
        return respond(await runCutover(deps))
      case 'flip':
        return respond(await flipCutover(deps))
      case 'rollback':
        return respond(await rollbackCutover(deps))
      case 'force-rollback':
        return respond(await rollbackCutover(deps, { force: true, confirm: 'restored' }))
    }
  } catch (err) {
    // nothing is claimed. The cutover has logged and audited the failure by its codes (never a message, which may carry an address)
    const code = err instanceof KernelRosterUnavailableError ? 'roster_unreadable' : 'cutover_failed'
    return json({ success: false, code, error: 'the cutover could not be completed' }, { status: 503 })
  }
}
