import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { LOA, evaluateStepUp } from '$lib/auth/step-up'
import { Role } from '$lib/auth/types'
import { writeAuditEntry } from '$lib/server/audit-db'
import { getDb } from '$lib/server/db'
import { getRolloutFresh, setRollout, type RightsMode } from '$lib/server/rollout'
import { isRightsModule } from '$lib/rights/mode'
import { checkRight, rightDenied } from '$lib/rights/check'
import { readAdministrationBodyId } from '$lib/rights/load'
import { kernelRead } from '$lib/server/roster/kernel-read'
import { env } from '$env/dynamic/private'

// User management (U5): POST /api/settings/rights-mode { module, mode } sets whether the new rights check only runs beside the old
// one for that module (`shadow`) or decides (`decide`). It-admin only, with a fresh second factor; the flag write and its audit
// entry (`rights.mode.set`, `<verwaltung body id>:<module>:<mode>`: ids and keys, never an address) commit together.
// 403 not allowed, 401 STEP_UP_REQUIRED, 400 BAD_INPUT, 409 no_administration_body (the roster is not in the kernel yet: there is no body
// to scope the entry to, and a mode is not set before the roster moved), 503 roster_unreadable.
const SITE = 'gremion-ui/src/routes/api/settings/rights-mode/+server.ts#POST:POST:1'
const MODES: readonly string[] = ['shadow', 'decide']

function stepUpFreshnessSeconds(): number {
  const n = Number(env.STEPUP_FRESHNESS_SECONDS ?? '300')
  return Number.isFinite(n) && n > 0 ? n : 300
}

export const POST: RequestHandler = async (event) => {
  const user = event.locals.user
  if (!user || !(await checkRight(event, user, { right: 'idt.settings.manage', scope: 'customer', legacy: Role.ITAdmin, site: SITE, module: 'kernel' }))) {
    return rightDenied()
  }
  const decision = evaluateStepUp({ loa: user.loa, authTime: user.authTime }, LOA.STEP_UP, { nowMs: Date.now(), freshnessSeconds: stepUpFreshnessSeconds() })
  if (!decision.ok) return json({ error: 'STEP_UP_REQUIRED', requiredLoa: LOA.STEP_UP }, { status: 401 })

  const body = (await event.request.json().catch(() => null)) as { module?: unknown; mode?: unknown } | null
  if (typeof body !== 'object' || body === null || !isRightsModule(body.module) || typeof body.mode !== 'string' || !MODES.includes(body.mode)) {
    return json({ success: false, code: 'BAD_INPUT', error: 'module and mode are required' }, { status: 400 })
  }
  const module = body.module
  const mode = body.mode as RightsMode

  let bodyId: string | null
  try {
    bodyId = await kernelRead((tx) => readAdministrationBodyId(tx))
  } catch (err) {
    // the kernel model cannot be read: nothing is written, and the cause goes to the log, not to the caller
    console.error('[rights-mode] the administration body could not be read:', err instanceof Error ? err.message.slice(0, 200) : 'unknown')
    return json({ success: false, code: 'roster_unreadable', error: 'the roster could not be read' }, { status: 503 })
  }
  if (bodyId === null) return json({ success: false, code: 'no_administration_body', error: 'the roster is not in the kernel yet' }, { status: 409 })

  const key = `rights.mode.${module}` as const
  const previous = await getDb().begin(async (tx) => {
    const was = await getRolloutFresh(key, tx)
    await setRollout(key, mode, user.id, tx)
    await writeAuditEntry({ userId: user.id, field: 'rights.mode.set', oldValue: was, newValue: `${bodyId}:${module}:${mode}` }, tx)
    return was
  })
  return json({ success: true, module, mode, previous })
}
