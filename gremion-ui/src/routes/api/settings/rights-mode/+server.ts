import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { LOA, evaluateStepUp } from '$lib/auth/step-up'
import { hasRole } from '$lib/auth'
import { Role } from '$lib/auth/types'
import { writeAuditEntry } from '$lib/server/audit-db'
import { getDb } from '$lib/server/db'
import { getRolloutFresh, setRollout, type RightsMode } from '$lib/server/rollout'
import { isRightsModule } from '$lib/rights/mode'
import { canStrict } from '$lib/rights/can'
import { checkRight, rightDenied } from '$lib/rights/check'
import { readAdministrationBodyId } from '$lib/rights/load'
import { reportOnce } from '$lib/rights/shadow'
import { NIL_UUID } from '$lib/server/roster/cutover'
import { takeRosterLock } from '$lib/server/roster/cutover-lock'
import { kernelRead } from '$lib/server/roster/kernel-read'
import { env } from '$env/dynamic/private'

// User management (U5, U15a): POST /api/settings/rights-mode { module, mode } sets whether the new rights check only runs beside the old
// one for that module (`shadow`) or decides (`decide`). It-admin only, with a fresh second factor; the flag write and its audit
// entry (`rights.mode.set`, `<verwaltung body id>:<module>:<mode>`: ids and keys, never an address) commit together.
//
// THE ONLY ROUTE WHERE THE OLD ROLE GATE OUTLIVES A FLIP. Switching back to `shadow` is decided by the old it-admin role alone (plus the
// step-up), never by can(): a customer whose rights cannot be read, or whose it-admin lost the settings right, must always be able to go
// back. Switching to `decide` goes through the shared check (the old gate while the kernel module is in shadow, can() once it decides) and,
// on top, is refused unless
//   (a) roster.source is `kernel`, read FRESH inside the writing transaction under the shared roster lock (an administration body alone
//       proves nothing: a finished run or a rollback leaves one) and
//   (b) for the module `kernel`, the caller would pass idt.settings.manage by can(): the flip makes can() the gate of the settings
//       routes, and a caller without the right would lock themselves out.
// 403 not allowed, 401 STEP_UP_REQUIRED, 400 BAD_INPUT, 409 roster_not_cut_over | settings_right_missing | no_administration_body,
// 503 roster_unreadable. For `shadow` the administration body is read when it can be: unreadable or missing, the audit entry names the
// nil scope (cutover.ts NIL_UUID) and the switch goes through.
const SITE = 'gremion-ui/src/routes/api/settings/rights-mode/+server.ts#POST:POST:1'
const MODES: readonly string[] = ['shadow', 'decide']

// the old gate: the ONE role test of this file (a check map site, see the note there)
const itAdminGate = (roles: Role[]): boolean => hasRole(roles, Role.ITAdmin)

function stepUpFreshnessSeconds(): number {
  const n = Number(env.STEPUP_FRESHNESS_SECONDS ?? '300')
  return Number.isFinite(n) && n > 0 ? n : 300
}

const unreadable = () => json({ success: false, code: 'roster_unreadable', error: 'the roster could not be read' }, { status: 503 })

export const POST: RequestHandler = async (event) => {
  const user = event.locals.user
  if (!user) return rightDenied()

  // the caller is judged by what they ask for: the way back never depends on can()
  const raw = (await event.request.json().catch(() => null)) as { module?: unknown; mode?: unknown } | null
  const wantsShadow = typeof raw === 'object' && raw !== null && raw.mode === 'shadow'
  const allowed = wantsShadow ? itAdminGate(user.roles) : await checkRight(event, user, { right: 'idt.settings.manage', scope: 'customer', legacy: itAdminGate, site: SITE, module: 'kernel' })
  if (!allowed) return rightDenied()

  const decision = evaluateStepUp({ loa: user.loa, authTime: user.authTime }, LOA.STEP_UP, { nowMs: Date.now(), freshnessSeconds: stepUpFreshnessSeconds() })
  if (!decision.ok) return json({ error: 'STEP_UP_REQUIRED', requiredLoa: LOA.STEP_UP }, { status: 401 })

  if (typeof raw !== 'object' || raw === null || !isRightsModule(raw.module) || typeof raw.mode !== 'string' || !MODES.includes(raw.mode)) {
    return json({ success: false, code: 'BAD_INPUT', error: 'module and mode are required' }, { status: 400 })
  }
  const module = raw.module
  const mode = raw.mode as RightsMode
  const key = `rights.mode.${module}` as const

  // the scope of the audit entry: the administration body; a switch back to shadow goes through when it cannot be had
  let bodyId: string | null = null
  let unread = false
  try {
    bodyId = await kernelRead((tx) => readAdministrationBodyId(tx))
  } catch (err) {
    // the kernel model cannot be read: the cause goes to the log, not to the caller
    reportOnce('rights-mode:body', 'the administration body could not be read', err)
    unread = true
  }
  if (mode === 'decide') {
    if (unread) return unreadable()
    if (bodyId === null) return json({ success: false, code: 'no_administration_body', error: 'the roster is not in the kernel yet' }, { status: 409 })
    if (module === 'kernel') {
      // (b) the flip hands the settings routes to can(): the caller must pass it, or they lock themselves out
      let holds: boolean
      try {
        holds = await canStrict(user, 'idt.settings.manage', 'customer')
      } catch (err) {
        reportOnce('rights-mode:self', 'the caller\'s own right could not be read', err)
        return unreadable()
      }
      if (!holds) return json({ success: false, code: 'settings_right_missing', error: 'the caller would lose the settings right' }, { status: 409 })
    }
  }
  const scope = bodyId ?? NIL_UUID

  const result = await getDb().begin(async (tx) => {
    if (mode === 'decide') {
      // (a) the shared roster lock, and the source read inside it: a cutover or a rollback that committed a moment ago is seen
      if ((await takeRosterLock(tx)) !== 'kernel') return { refused: true as const }
    }
    const was = await getRolloutFresh(key, tx)
    await setRollout(key, mode, user.id, tx)
    await writeAuditEntry({ userId: user.id, field: 'rights.mode.set', oldValue: was, newValue: `${scope}:${module}:${mode}` }, tx)
    return { refused: false as const, was }
  })
  if (result.refused) return json({ success: false, code: 'roster_not_cut_over', error: 'the roster is not in the kernel model: a mode cannot decide yet' }, { status: 409 })
  return json({ success: true, module, mode, previous: result.was })
}
