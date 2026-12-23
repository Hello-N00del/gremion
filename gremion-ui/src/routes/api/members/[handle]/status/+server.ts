import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { writeAuditEntry } from '$lib/server/audit-db'
import { getDb } from '$lib/server/db'
import type { SqlRunner } from '$lib/server/db/tx'
import { getKeycloakAdminClient } from '$lib/server/keycloak-admin'
import { changeWithoutPerson, disableInKernel, enableInKernel, type StatusOutcome } from '$lib/server/members/account-status'
import { resolveHandle } from '$lib/server/members/resolve-handle'
import { parseJsonBody } from '$lib/server/parse-json-body'
import { getRolloutFresh, type RightsMode, type RosterSource } from '$lib/server/rollout'
import { readAdministrationBodyId, loadFacts } from '$lib/rights/load'
import { checkRight } from '$lib/rights/check'
import { reportOnce, shadowLog } from '$lib/rights/shadow'
import { targetRefusal, type TargetRefusal } from '$lib/rights/standing'
import { NIL_UUID } from '$lib/server/roster/cutover'
import { takeRosterLock } from '$lib/server/roster/cutover-lock'
import { personIdOf } from '$lib/server/roster/ids'
import { kernelRead } from '$lib/server/roster/kernel-read'
import { projectRealmRoles } from '$lib/server/roster/realm-projection'
import { kernelWrite, systemWriter } from '$lib/server/roster/system-writer'
import { m } from '$lib/i18n/paraglide/messages.js'

const RANKED_ROLES: ReadonlySet<Role> = new Set([Role.ITAdmin, Role.CouncilAdmin, Role.Finance, Role.Member, Role.Guest])

// The site id of the gate below, for the shadow log row of the rule beside the old one.
const TARGET_RULE_SITE = 'gremion-ui/src/routes/api/members/[handle]/status/+server.ts#PATCH:PATCH:1'

const refuse = (error: string, status = 403, extra: Record<string, unknown> = {}): Response => json({ success: false, error, ...extra }, { status })

/**
 * One audit entry per change that reached the account: `<scope>:<person>:<result>`, ids and codes only. Best effort and NAMED: a
 * failing audit write is logged (the class of the error) and never changes the answer, because the account already changed and a
 * retry of the same change is harmless.
 */
async function auditChange(actorId: string, enabled: boolean, scope: string, who: string, result: string): Promise<void> {
  try {
    await writeAuditEntry({ userId: actorId, field: enabled ? 'member.status.enable' : 'member.status.disable', oldValue: null, newValue: `${scope}:${who}:${result}` })
  } catch (err) {
    console.error(`[member-status] the audit entry could not be written (${err instanceof Error ? err.name : 'error'})`)
  }
}

const answerOf = (out: StatusOutcome): Response =>
  out.ok ? json({ ok: true, success: true }) : refuse(out.code, out.status, { code: out.code, step: out.step })
/** `partial:<code>`: an enable that stopped after the person was made active; `refused:<code>` and `failed:<step>` otherwise. */
const resultOf = (out: StatusOutcome): string => (out.ok ? 'ok' : out.partial ? `partial:${out.code}` : out.status === 409 ? `refused:${out.code}` : `failed:${out.step}`)

// WI-4B admin action: enable/disable a member's account by opaque handle.
//
// The handle is resolved to the internal Keycloak UUID server-side; the UUID never crosses the wire. Errors are JSON
// `{ success: false, error }` like the governance routes.
//
// WHO MAY CHANGE WHOM. The gate is idt.person.manage beside the old council-admin role (checkRight: the old gate decides while
// rights.mode.kernel is `shadow`). The target is judged on top:
//   - rights.mode.kernel `shadow` (and every customer whose roster is still in the app): the old rank loop decides, exactly as
//     before. Where the roster is in the kernel model the new rule (lib/rights/standing.ts) is computed beside it and a difference
//     is logged; it never changes the answer and a failure to compute it never refuses anyone.
//   - `decide` with the roster in the kernel model: the new rule decides (a target with a customer-scoped role needs an actor with
//     a customer-wide council_admin or it_admin grant; a target with it_admin needs an actor with it_admin), and a failure to read
//     it denies.
//
// WHAT HAPPENS. roster.source `app`: Keycloak enable or disable, no read or write of the kernel model by this route. `kernel`:
// members/account-status.ts (the kernel model first, then Keycloak, then the sessions and the realm roles). Both flags are read
// fresh: the answer to "where does the roster live" must not come from a cache.
export const PATCH: RequestHandler = async (event) => {
  const { params, request, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user || !(await checkRight(event, user, { right: 'idt.person.manage', scope: 'customer', legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/api/members/[handle]/status/+server.ts#PATCH:PATCH:1', module: 'kernel' }))) {
    return refuse(m['api.boardItOnly']())
  }

  const body = await parseJsonBody(request)
  const enabled = (body as { enabled?: unknown } | null)?.enabled
  if (typeof enabled !== 'boolean') return refuse(m['api.enabledMustBeBoolean'](), 400)

  const uuid = await resolveHandle(params.handle)
  if (!uuid) return refuse(m['api.memberNotFound'](), 404)

  const kc = getKeycloakAdminClient(locals.tenant)

  // Self-disable would lock the acting admin out.
  if (uuid === user.id || (user.preferredUsername && user.preferredUsername === params.handle)) {
    return refuse(m['api.ownAccountCannotBe']())
  }
  // Service accounts back the kernel's own Keycloak admin client.
  const target = await kc.getUser(uuid)
  if (target.username.startsWith('service-account-')) {
    return refuse(m['api.serviceAccountsCannotBe']())
  }

  let source: RosterSource
  let mode: RightsMode
  try {
    const db = getDb() as unknown as SqlRunner
    ;[source, mode] = await Promise.all([getRolloutFresh('roster.source', db), getRolloutFresh('rights.mode.kernel', db)])
  } catch (err) {
    reportOnce('member-status:flags', 'the rollout flags could not be read, nothing changed', err)
    return refuse('rollout_unreadable', 503, { code: 'rollout_unreadable' })
  }
  const inKernel = source === 'kernel'

  // the new rule: only where the roster is in the kernel model
  let newRefusal: TargetRefusal | null = null
  let newRuleUnread = false
  if (inKernel) {
    try {
      const [actorFacts, targetFacts] = await Promise.all([loadFacts({ id: user.id }), loadFacts({ id: uuid })])
      newRefusal = targetRefusal(actorFacts, targetFacts)
    } catch (err) {
      reportOnce('member-status:target-rule', 'the target rule could not be read', err)
      newRuleUnread = true
    }
  }

  // Role hierarchy: the caller must outrank-or-equal every ranked role the target holds.
  const rankRefuses = async (): Promise<boolean> => {
    const targetRoles = await kc.listUserRoles(uuid)
    for (const r of targetRoles) {
      if (RANKED_ROLES.has(r.name as Role) && !hasRole(user.roles, r.name as Role)) {
        return true
      }
    }
    return false
  }

  if (mode === 'decide' && inKernel) {
    if (newRuleUnread) return refuse('rights_unreadable', 503, { code: 'rights_unreadable' })
    if (newRefusal !== null) return refuse(m['api.noPermissionAccount']())
  } else {
    const oldRefuses = await rankRefuses()
    if (inKernel && !newRuleUnread && oldRefuses !== (newRefusal !== null)) {
      await shadowLog({ site: TARGET_RULE_SITE, module: 'kernel', right: 'idt.person.manage', scopeKind: 'customer', userId: user.id, oldAllow: !oldRefuses, newAllow: newRefusal === null, tag: 'target_rule' })
    }
    if (oldRefuses) return refuse(m['api.noPermissionAccount']())
  }

  if (!inKernel) {
    await kc.updateUser(uuid, { enabled })
    await auditChange(user.id, enabled, NIL_UUID, uuid, 'ok')
    return json({ ok: true, success: true })
  }

  // roster.source = kernel: the kernel model first (see members/account-status.ts)
  let personId: string | null
  try {
    personId = await personIdOf(uuid)
  } catch (err) {
    // the kernel model cannot be read: nothing was changed, and the answer says so in the JSON shape
    reportOnce('member-status:person', 'the person of the account could not be read, nothing changed', err)
    return refuse('roster_unreadable', 503, { code: 'roster_unreadable' })
  }
  const scope = (await kernelRead((tx) => readAdministrationBodyId(tx)).catch(() => null)) ?? NIL_UUID
  if (personId === null) {
    const out = await changeWithoutPerson(uuid, enabled, kc)
    await auditChange(user.id, enabled, scope, uuid, resultOf(out))
    return answerOf(out)
  }
  const deps = {
    kc,
    setPersonState: (id: string, state: 'active' | 'disabled') =>
      kernelWrite(async (tx) => {
        // a roster write: behind the shared roster lock, with the source read fresh inside it (a rollback that committed a moment ago)
        if ((await takeRosterLock(tx)) !== 'kernel') throw new Error('roster_changed')
        await systemWriter(tx).setPersonState(id, state)
      }),
    project: (id: string, opts?: { endSessions?: boolean }) => projectRealmRoles(id, { kc, mode, endSessions: opts?.endSessions }),
  }
  const out = enabled ? await enableInKernel(personId, uuid, deps) : await disableInKernel(personId, uuid, deps)
  await auditChange(user.id, enabled, scope, personId, resultOf(out))
  return answerOf(out)
}
