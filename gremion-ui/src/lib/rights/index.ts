// The rights core of the app (user management, U5; design 7.2). SERVER-ONLY: it reads the kernel model and the rollout flags.
// One question, one answer: can(user, right, scope). The wrapper checkRight/requireRight runs it beside an old check (shadow),
// or instead of it (decide), per module.
export { can, canStrict, holdsOffice, isVoting, type CheckScope } from './can'
export { checkRight, requireRight, rightDenied, type LegacyGate, type RightCheckUser, type RightEvent, type RightSpec } from './check'
export { loadFacts } from './load'
export { RIGHTS_MODULES, isRightsModule, rightsModeOf } from './mode'
export { getRequestStore, runWithRequestStore, type RequestStore } from './request-store'
export { shadowLog, type ShadowEntry, type ShadowTag } from './shadow'
export type { Facts, Scope } from './facts'
