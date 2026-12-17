// checkRight / requireRight / rightDenied: the one wrapper every converted check site calls (user management, U5; design 7.9).
//
// THREE FORMS, one rule: the old check must never lose an admission to a fault of the new one.
//
//  - with `legacy`, no `mode`: the module's rights mode (rights.mode.<module>) chooses. `shadow` (the default): the old gate
//    decides, can() runs beside it, and a disagreement is logged. `decide`: can() decides and a read failure denies. A mode
//    that cannot be read counts as `shadow`: the old gate keeps deciding.
//  - `legacy-or-can`: the pre-existing page and layout gates committee admins must also pass. Allowed when the old gate allows OR
//    can() allows; it never denies anyone the old gate admitted. While `roster.source` is `app` the roster is not in idt, so
//    can() is not asked at all and the old gate answers alone. Once it is `kernel`, every disagreement is logged (tag
//    legacy_or_can): an admission only can() gave, and an old admission can() would not have given (the evidence F1 needs to
//    remove the old half). Neither changes the answer.
//  - `with-roster`: the committee write routes that have two audiences. `roster.source = app`: the old gate decides; `kernel`:
//    can() decides; the other answer is logged (tag with_roster).
//  - WITHOUT `legacy` (a route or page this feature adds: there is no old behaviour to keep, and a committee admin has no realm
//    role) the mode is fixed to `decide`, whatever the rights-mode flag says.
//
// A throwing can(), a failing rollout read and a failing log write never change a decision that the old gate made; each is
// reported once a minute per site.
import { error, json } from '@sveltejs/kit'
import type { RightKey } from '@gremion/rights'
import { hasRole } from '$lib/auth'
import type { Role } from '$lib/auth/types'
import { getRollout, type RosterSource } from '$lib/server/rollout'
import { canStrict, type CheckScope } from './can'
import { rightsModeOf } from './mode'
import { reportOnce, shadowLog, type ShadowTag } from './shadow'

/** The old gate: one role (hierarchy applies), any of several roles, or a function over the roles and groups. */
export type LegacyGate = Role | readonly Role[] | ((roles: Role[], groups: string[]) => boolean)

export interface RightCheckUser {
  id: string
  roles: Role[]
  groups?: string[]
}

export interface RightSpec {
  right: RightKey
  scope: CheckScope
  /** The old gate. Absent on everything this feature adds: then can() decides, always. */
  legacy?: LegacyGate
  /** The check map site this spec stands for (`<path>#<kind>:<function>:<n>`); the shadow log names it. */
  site: string
  /** The module of the check map (`kernel`, `board`, ...); `rights.mode.<module>` is its flag. */
  module: string
  mode?: 'with-roster' | 'legacy-or-can'
}

/** The part of a request event the wrapper needs; a bare object is enough for a test. */
export interface RightEvent {
  locals?: unknown
  url?: URL
}

function oldDecision(user: RightCheckUser, legacy: LegacyGate): boolean {
  if (typeof legacy === 'function') return legacy(user.roles, user.groups ?? [])
  if (Array.isArray(legacy)) return (legacy as readonly Role[]).some((r) => hasRole(user.roles, r))
  return hasRole(user.roles, legacy as Role)
}

// the log column knows two kinds; 'any-unit' (not one committee) is logged as 'customer'
const scopeKindOf = (scope: CheckScope): 'unit' | 'customer' => (typeof scope === 'object' ? 'unit' : 'customer')

/** can(), asked as a check of this site: a failure is reported and answers deny. */
async function newDecision(user: RightCheckUser, spec: RightSpec): Promise<boolean> {
  try {
    return await canStrict(user, spec.right, spec.scope)
  } catch (err) {
    reportOnce(`check:${spec.site}`, `rights check failed at ${spec.site}, denying the new answer`, err)
    return false
  }
}

function log(user: RightCheckUser, spec: RightSpec, oldAllow: boolean, newAllow: boolean, tag: ShadowTag): Promise<void> {
  return shadowLog({ site: spec.site, module: spec.module, right: spec.right, scopeKind: scopeKindOf(spec.scope), userId: user.id, oldAllow, newAllow, tag })
}

export async function checkRight(_event: RightEvent, user: RightCheckUser, spec: RightSpec): Promise<boolean> {
  if (spec.legacy === undefined) return newDecision(user, spec)
  const old = oldDecision(user, spec.legacy)

  if (spec.mode === 'legacy-or-can') {
    let source: RosterSource
    try {
      source = await getRollout('roster.source')
    } catch (err) {
      reportOnce(`check:${spec.site}`, `roster source unreadable at ${spec.site}, the old gate decides`, err)
      return old
    }
    if (source === 'app') return old
    // the old gate alone decides while it admits; what can() says beside it is the evidence the old half may go (F1): an
    // admission only can() gave, and an old admission can() would not have given, are both logged and neither changes the answer
    const neu = await newDecision(user, spec)
    if (neu !== old) await log(user, spec, old, neu, 'legacy_or_can')
    return old || neu
  }

  if (spec.mode === 'with-roster') {
    let source: RosterSource
    try {
      source = await getRollout('roster.source')
    } catch (err) {
      reportOnce(`check:${spec.site}`, `roster source unreadable at ${spec.site}, denying`, err)
      return false
    }
    const neu = await newDecision(user, spec)
    if (neu !== old) await log(user, spec, old, neu, 'with_roster')
    return source === 'app' ? old : neu
  }

  let mode: 'shadow' | 'decide'
  try {
    mode = await rightsModeOf(spec.module)
  } catch (err) {
    reportOnce(`check:${spec.site}`, `rights mode unreadable at ${spec.site}, the old gate decides`, err)
    mode = 'shadow'
  }
  const neu = await newDecision(user, spec)
  if (mode === 'decide') return neu
  if (neu !== old) await log(user, spec, old, neu, 'shadow')
  return old
}

/** checkRight that throws a 403 (pages and handlers). */
export async function requireRight(event: RightEvent, user: RightCheckUser, spec: RightSpec): Promise<void> {
  if (!(await checkRight(event, user, spec))) error(403, 'Forbidden')
}

/** The 403 an API answers: `{ success: false, error }`. */
export function rightDenied(message = 'Forbidden'): Response {
  return json({ success: false, error: message }, { status: 403 })
}
