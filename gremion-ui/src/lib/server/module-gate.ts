// src/lib/server/module-gate.ts
// #256-1: the module-disable gate, extracted from hooks.server.ts so EVERY
// auth method enforces it. The cookie-session path always had this check; the
// Bearer branch used to `return resolve(event)` before reaching it, leaving a
// disabled module's /api prefix reachable to token clients — undermining
// per-tenant module deselection (a load-bearing primitive of the governance
// framework). Server helper by design (NOT lib/modules/registry.ts): the gate
// reads the CURRENT tenant's live config via readConfig(), which resolves the
// ALS tenant scope — registry.ts stays a pure manifest composition layer.
//
// TASK-044-b: the gate also consults level 1 (the platform enablement, module-level1.ts). Every branch
// goes through effectiveModuleState below; level 2 (config.modules) never widens level 1.
import { readConfig, type GremionConfig } from '$lib/server/config'
import { moduleRoutePrefixes } from '$lib/modules/registry'
import { MODULE_MANIFESTS } from '$lib/modules/manifests'
import { DENIED_BY_NAME, HELD_BACK_MANIFEST_IDS, SWITCHABLE_CATALOGUE_IDS } from '$lib/modules/catalogue-map'
import { getLevel1ForRequest, level1Enforced, type Level1Result } from '$lib/server/module-level1'
import { getTenant } from '$lib/server/tenant/context'

/**
 * F5 r2: routes that stay reachable although their owning module is OFF. A former
 * subscriber must always be able to opt out, so BOTH the unsubscribe page and its
 * API are exempt (exact match; every other newsletter route stays gated). The content
 * e-mail footer links to its own opt-out page, which is exempt on the same grounds.
 */
export const MODULE_GATE_EXEMPT: readonly string[] = Object.freeze([
  '/newsletter/unsubscribe',
  '/api/newsletter/unsubscribe',
  '/content/unsubscribe',
])

/**
 * F5 r2: public (session-less) paths that still belong to a toggleable module.
 * They return before the session guard, so the hook consults this list first.
 * The embedded video client is public by design but is a messages feature.
 */
const PUBLIC_MODULE_PATHS: readonly { prefix: string; moduleId: string }[] = Object.freeze([
  { prefix: '/livekit', moduleId: 'messages' },
  { prefix: '/element-call', moduleId: 'messages' },
])

/**
 * Gate-only hardening on top of the decoded path: an encoded slash (%2F) is not
 * decoded by the router, but folding it to '/' here can only make a prefix gate
 * stricter, so `/api/finance%2Fx` can never slip past a disabled `/api/finance`.
 */
const foldEncodedSlash = (pathname: string): string => pathname.replace(/%2f/gi, '/')

// ---------------------------------------------------------------------------------------------------------
// The effective-module rule. Two levels decide whether a module is served: level 1 is the platform
// enablement (module-level1.ts), level 2 the customer's own config.modules. Level 2 never widens level 1
// (TRD-063, FLOW-OPS-003). Everything that decides "is this module on" goes through effectiveModuleState;
// the static guard (module-gate.level2-reads.test.ts) fails when a file reads config.modules for a serving
// decision on its own.
// ---------------------------------------------------------------------------------------------------------

/** Why a module is not served. */
export type ModuleOffReason =
  /** no toggleable manifest owns the id */
  | 'no-manifest'
  /** the customer's own switch (level 2) is off */
  | 'level2-off'
  /** the platform has not enabled it for this customer (level 1), or the id has no catalogue entry */
  | 'level1-off'
  /** refused by name (the deny set: vault only) */
  | 'denied'
  /** level 1 could not be read: every toggleable module is off until it can */
  | 'unavailable'

export type ModuleState = { readonly served: true } | { readonly served: false; readonly reason: ModuleOffReason }

export interface EffectiveModuleInput {
  /** A toggleable manifest owns the id. */
  readonly hasManifest: boolean
  /** The platform catalogue id of the module (plt.module.module_key), null when it has none. */
  readonly catalogueId: string | null
  /** The platform answer; null where level 1 is not enforced (an install without a platform database). */
  readonly level1: Level1Result | null
  /** The customer's switch. Only an explicit false switches off here; callers decide what an absent key means. */
  readonly level2: boolean | undefined
}

/**
 * The one effective-module rule: served iff level 1 enabled AND not in the deny set AND has a manifest AND
 * level 2 is not false. With level 1 unreadable every toggleable module is off, reason 'unavailable'.
 * Where level 1 is not enforced (null) only the manifest and level 2 decide, as before.
 *
 * The order of the checks fixes the reason only: a module without a manifest, or one the customer switched
 * off itself, says so (a 403 is not worth a retry hint); an unreadable level 1 is reported for every other
 * module.
 */
export function effectiveModuleState(input: EffectiveModuleInput): ModuleState {
  if (!input.hasManifest) return { served: false, reason: 'no-manifest' }
  if (input.level2 === false) return { served: false, reason: 'level2-off' }
  if (input.level1 === null) return { served: true }
  if (!input.level1.ok) return { served: false, reason: 'unavailable' }
  if (input.catalogueId !== null && DENIED_BY_NAME.has(input.catalogueId)) return { served: false, reason: 'denied' }
  if (input.catalogueId === null || !input.level1.enabled.has(input.catalogueId)) return { served: false, reason: 'level1-off' }
  return { served: true }
}

/**
 * Manifest id (config.modules key) -> platform catalogue id (plt.module.module_key). The two differ for
 * messages (messaging) and newsletter (publishing). Built from catalogue-map.ts, the only place the two
 * vocabularies are related: the council-switchable ids map to themselves, the held-back ones through
 * HELD_BACK_MANIFEST_IDS, and a denied id (vault) to itself so it reads 'denied' and not 'level1-off'.
 * A wrong entry here would switch a live module off, so the test pins every shipped toggleable manifest.
 */
const CATALOGUE_OF_MANIFEST: ReadonlyMap<string, string> = new Map<string, string>([
  ...[...SWITCHABLE_CATALOGUE_IDS].map((id): [string, string] => [id, id]),
  ...Object.entries(HELD_BACK_MANIFEST_IDS).map(([catalogueId, manifestId]): [string, string] => [manifestId, catalogueId]),
  ...[...DENIED_BY_NAME].map((id): [string, string] => [id, id]),
])

/** The catalogue id of a manifest id, null when the module has none. */
export function catalogueIdOfManifest(manifestId: string): string | null {
  return CATALOGUE_OF_MANIFEST.get(manifestId) ?? null
}

/** The toggleable manifest ids this install ships. */
function toggleableManifestIds(): string[] {
  return MODULE_MANIFESTS.filter((m) => m.toggleable).map((m) => m.id)
}

/**
 * The level-1 answer for the current request, or null where level 1 is not enforced. A request outside a
 * tenant scope cannot be told whose enablement to read: that is unreadable, not "enabled".
 */
async function level1ForRequest(memo: object): Promise<Level1Result | null> {
  if (!level1Enforced()) return null
  let customerId: string
  try {
    customerId = getTenant().id
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
  return getLevel1ForRequest(memo, customerId)
}

/** The level-1 answer for a NAMED customer, for callers that run outside a request (the Karenz engine, workers). */
async function level1ForCustomer(memo: object, customerId: string): Promise<Level1Result | null> {
  if (!level1Enforced()) return null
  return getLevel1ForRequest(memo, customerId)
}

/**
 * The effective state of one toggleable module for the current request. `level2` is what config.modules
 * holds for the id (undefined when it holds nothing). Level 1 is read only when level 2 does not already
 * switch the module off.
 */
export async function moduleStateFor(moduleId: string, memo: object, level2: boolean | undefined): Promise<ModuleState> {
  const catalogueId = catalogueIdOfManifest(moduleId)
  if (level2 === false) return effectiveModuleState({ hasManifest: true, catalogueId, level1: null, level2 })
  const level1 = await level1ForRequest(memo)
  return effectiveModuleState({ hasManifest: true, catalogueId, level1, level2 })
}

/**
 * Whether a module is served to the current tenant, for server code that is not a route and has no config at hand
 * (a module asking another module for data). Same answer as the route gate: a toggleable module is on only when its
 * own switch is on (a key that is absent reads as off, as in disabledModuleForPath) and level 1 allows it; a module
 * that is not toggleable (kernel core) is always served; a config that cannot be read, which is a call outside a
 * tenant scope, is 'unavailable' and never "on".
 */
export async function moduleStateForCurrentTenant(moduleId: string, memo: object = {}): Promise<ModuleState> {
  if (!toggleableManifestIds().includes(moduleId)) return { served: true }
  let level2: boolean
  try {
    level2 = readConfig().modules[moduleId] === true
  } catch {
    return { served: false, reason: 'unavailable' }
  }
  return moduleStateFor(moduleId, memo, level2)
}

/** True when the module is served to the current request. An absent level-2 key reads as on (the votes page, search). */
export async function isModuleServed(
  moduleId: string,
  memo: object,
  modules: Readonly<Record<string, boolean>> | undefined,
): Promise<boolean> {
  return (await moduleStateFor(moduleId, memo, modules?.[moduleId])).served
}

/**
 * config.modules as the request may use it: every toggleable module that is not served is false, every other
 * entry (including ids no manifest owns, e.g. a vertical's own switch) is as stored. Where level 1 is not
 * enforced the result equals the input. One level-1 read at most.
 */
export async function effectiveModules(
  memo: object,
  modules: Readonly<Record<string, boolean>>,
  customerId?: string,
): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = { ...modules }
  if (!level1Enforced()) return out
  const level1 = customerId === undefined ? await level1ForRequest(memo) : await level1ForCustomer(memo, customerId)
  for (const id of toggleableManifestIds()) {
    const state = effectiveModuleState({ hasManifest: true, catalogueId: catalogueIdOfManifest(id), level1, level2: modules[id] })
    if (!state.served) out[id] = false
  }
  return out
}

/**
 * True when the module is served to a NAMED customer, for callers that have no request (the Karenz engine and
 * its sinks). `level2` is the customer's own switch as the caller reads it; the callers that treat an absent
 * key as off pass `=== true`. Level 1 is not read when level 2 already says off. One level-1 read per `memo`.
 */
export async function isModuleServedForTenant(
  moduleId: string,
  customerId: string,
  level2: boolean | undefined,
  memo: object = {},
): Promise<boolean> {
  return (await moduleStateForTenant(moduleId, customerId, level2, memo)).served
}

/** The full state behind isModuleServedForTenant: callers that must tell "off" from "unreadable" read the reason. */
export async function moduleStateForTenant(
  moduleId: string,
  customerId: string,
  level2: boolean | undefined,
  memo: object = {},
): Promise<ModuleState> {
  if (level2 === false) return { served: false, reason: 'level2-off' }
  const level1 = await level1ForCustomer(memo, customerId)
  return effectiveModuleState({ hasManifest: true, catalogueId: catalogueIdOfManifest(moduleId), level1, level2 })
}

/**
 * The current tenant's config.modules as the shared services may use it: level 2 narrowed by level 1, as the
 * layout reads it. undefined when the config cannot be read (no tenant scope), which the provisioning callers
 * read as "do not filter", as before. Without a request there is no memo: one level-1 read per call.
 */
export async function effectiveModulesForCurrentTenant(memo: object = {}): Promise<Record<string, boolean> | undefined> {
  let modules: Record<string, boolean> | undefined
  try {
    modules = readConfig().modules
  } catch {
    return undefined
  }
  if (!modules) return undefined
  return effectiveModules(memo, modules)
}

/**
 * The modules a unit's Matrix room and Nextcloud folder are ENQUEUED for: level 2 narrowed by level 1 where the
 * platform answers, and level 2 alone where it cannot be read. Enqueueing only writes a due ledger row; nothing
 * is made in the shared services. Leaving the row out while level 1 is unreadable would lose the room or folder
 * for good (nothing enqueues it later), whereas a due row is retried by the provisioning pass, which refuses to
 * make anything until level 1 can be read (effectiveModulesForCurrentTenant, fail closed) and skips only when
 * level 1 really says off. undefined when the config cannot be read (no tenant scope), as above.
 */
export async function enqueueModulesForCurrentTenant(memo: object = {}): Promise<Record<string, boolean> | undefined> {
  let modules: Record<string, boolean> | undefined
  try {
    modules = readConfig().modules
  } catch {
    return undefined
  }
  if (!modules) return undefined
  if (!level1Enforced()) return { ...modules }
  const level1 = await level1ForRequest(memo)
  if (level1 !== null && !level1.ok) return { ...modules }
  return effectiveModules(memo, modules)
}

/** What a direct write of config.modules may be refused for. */
export type EnableRefusal =
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'not-enabled'; readonly ids: readonly string[] }

/**
 * PATCH /api/settings: the modules an update sets to true although the platform does not serve them
 * (level 2 never widens level 1). Setting false is always allowed and is not looked at. Null when nothing is
 * refused or level 1 is not enforced; 'unavailable' when something is set true and level 1 cannot be read.
 */
export async function level1EnableRefusal(
  memo: object,
  update: Readonly<Record<string, boolean>> | undefined,
): Promise<EnableRefusal | null> {
  if (!update || !level1Enforced()) return null
  const toggleable = new Set(toggleableManifestIds())
  const wanted = Object.entries(update)
    .filter(([id, on]) => on === true && toggleable.has(id))
    .map(([id]) => id)
  if (wanted.length === 0) return null
  const level1 = await level1ForRequest(memo)
  if (level1 !== null && !level1.ok) return { kind: 'unavailable' }
  const refused = wanted.filter(
    (id) => !effectiveModuleState({ hasManifest: true, catalogueId: catalogueIdOfManifest(id), level1, level2: true }).served,
  )
  return refused.length > 0 ? { kind: 'not-enabled', ids: refused } : null
}

/** A module the request may not reach, and why. */
export interface GateVerdict {
  readonly moduleId: string
  /** 'disabled': off (403). 'unavailable': level 1 could not be read (503, retry). */
  readonly reason: 'disabled' | 'unavailable'
}

/** The 503 every machine-readable branch answers while level 1 is unreadable. */
export const MODULE_STATE_UNAVAILABLE_BODY = 'Module state unavailable'
export const MODULE_STATE_RETRY_AFTER_SECONDS = 30

function verdictOf(moduleId: string, state: ModuleState): GateVerdict | null {
  if (state.served) return null
  return { moduleId, reason: state.reason === 'unavailable' ? 'unavailable' : 'disabled' }
}

/** The 403 or 503 response of a verdict, for the machine-readable branches. */
export function verdictResponse(verdict: GateVerdict): Response {
  if (verdict.reason === 'unavailable') {
    return new Response(MODULE_STATE_UNAVAILABLE_BODY, {
      status: 503,
      headers: { 'retry-after': String(MODULE_STATE_RETRY_AFTER_SECONDS), 'cache-control': 'no-store' },
    })
  }
  return new Response('Module disabled', { status: 403 })
}

/**
 * The gate verdict for a PUBLIC path (session-less, still a module's): null when the path belongs to no
 * toggleable module or the module is served. `memo` is the request's locals (one level-1 read per request).
 */
export async function disabledModuleForPublicPath(
  pathname: string,
  config: GremionConfig = readConfig(),
  memo: object = {},
): Promise<GateVerdict | null> {
  pathname = foldEncodedSlash(pathname)
  for (const { prefix, moduleId } of PUBLIC_MODULE_PATHS) {
    if (pathname === prefix || pathname.startsWith(prefix + '/')) {
      // An absent key is off here, as it always was.
      return verdictOf(moduleId, await moduleStateFor(moduleId, memo, config.modules[moduleId] === true))
    }
  }
  return null
}

/**
 * The toggleable module that owns `pathname` AND is not served to this request (the customer switched it
 * off, the platform has not enabled it, or the platform state could not be read) — null otherwise. Route map
 * is composed from the module manifests (P0.1). Shared by the machine-readable gate (moduleGateResponse) and
 * the styled page surface (#290): hooks.server.ts renders the "Modul nicht aktiv" surface for a
 * disabled-module PAGE deep link by naming this module, while /api/* prefixes keep the bare 403.
 * Level 1 is read only for a path that owns a module prefix, and at most once per `memo`.
 */
export async function disabledModuleForPath(
  pathname: string,
  config: GremionConfig = readConfig(),
  memo: object = {},
): Promise<GateVerdict | null> {
  pathname = foldEncodedSlash(pathname)
  if (MODULE_GATE_EXEMPT.some((p) => pathname === p)) return null
  for (const { prefix, moduleId } of moduleRoutePrefixes()) {
    // Segment-boundary match (design v11): a prefix owns exactly itself and its
    // sub-paths. A naive startsWith would let e.g. a '/finance' gate swallow a
    // sibling module's '/financex' prefix — 403ing a path no module toggle was
    // meant to cover (and, symmetrically, letting a disabled '/finance' escape
    // via a lookalike prefix on a future module).
    if (pathname === prefix || pathname.startsWith(prefix + '/')) {
      // WP3-modules-dynamic: config.modules is Record<string, boolean>, so the string moduleId indexes
      // directly. An absent key is off here, as it always was (readConfig fills every manifest default).
      const verdict = verdictOf(moduleId, await moduleStateFor(moduleId, memo, config.modules[moduleId] === true))
      if (verdict) return verdict
    }
  }
  return null
}

/**
 * The route-prefix answer when `pathname` belongs to a toggleable module that is not served to this
 * request — null otherwise. Off answers 403 'Module disabled' (unchanged); an unreadable level 1 answers
 * 503 'Module state unavailable' with Retry-After. This is the machine-readable path (every /api/* caller,
 * plus Bearer clients).
 */
export async function moduleGateResponse(
  pathname: string,
  config: GremionConfig = readConfig(),
  memo: object = {},
): Promise<Response | null> {
  const verdict = await disabledModuleForPath(pathname, config, memo)
  return verdict ? verdictResponse(verdict) : null
}
