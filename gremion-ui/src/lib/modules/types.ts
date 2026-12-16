// Declarative per-module manifest (Pillar-1 P0.1 spine; seed of Pillar-3 #203).
// A module describes its own auth surface, owned routes, and toggle here —
// instead of being scattered across auth/index.ts, auth/capabilities.ts,
// hooks.server.ts, nav-schema.ts and realm-export.json.
import type { RightKey } from '@gremion/rights'
import type { Role } from '$lib/auth/types'
import type { NavItem } from '$lib/components/layout/nav-schema'

/** A right a module declares (user management): its catalogue key and the message key of its label (`rights.<key>`). */
export interface RightDecl {
  key: RightKey
  labelKey: string
}

export interface ModulePage {
  /** Top-level route segment, e.g. 'finance'. Becomes a PAGE_ACCESS key. A segment that holds a slash, e.g.
   *  'members/roles' or 'members/committees/[id]', is a PATH-level entry: it matches the route id by prefix, the
   *  longest entry first, decides before the segment entry of its first segment, and is no PAGE_ACCESS key. */
  segment: string
  /** Minimum role to access the page: the old gate. Absent on a path-level entry (a new page has no old gate; a
   *  `legacy-or-can` path entry keeps the gate of its first segment). */
  minRole?: Role
  /** The right that replaces the old gate (user management). A page without it is decided by `minRole` alone and, if it
   *  has a minRole, is listed in the module's pending-pages array until its unit converts it. */
  right?: RightKey
  /** `legacy-or-can`: the old gate admits as before and `can()` may admit more (committee admins), never fewer.
   *  Absent: with a minRole the rights mode of the module decides (shadow, then decide); without one `can()` decides. */
  rightMode?: 'legacy-or-can'
  /** The route parameter that names the committee the right is held in (a unit-scoped path entry), e.g. 'id'.
   *  Absent: the right is asked for the whole customer. */
  unitParam?: string
}

/** A Keycloak realm-export fragment a module owns (Pillar-1 P0.2). Injected
 *  into the generated realm-export only when the module is enabled. */
export interface ModuleRealmFragment {
  /** Realm groups this module owns (full KC group JSON: name + path). */
  groups: { name: string; path: string }[]
  /** Realm-roles this module owns (full KC realm-role JSON: name + description),
   *  so the generated realm-export keeps each role's exact description. */
  realmRoles?: { name: string; description?: string }[]
}

/** What a module processes, for the per-customer record of processing
 *  activities (GDPR Art. 30(1), TRD-162). Domain-neutral wording; a customer
 *  admin can override each field per tenant. */
export interface ModuleProcessing {
  /** Name of the processing activity. */
  activity: string
  /** Purpose of the processing. */
  purpose: string
  /** Categories of personal data. */
  dataCategories: string[]
  /** Categories of data subjects. */
  dataSubjects: string[]
  /** Recipients or categories of recipients, if any beyond the controller. */
  recipients?: string[]
  /** Envisaged erasure period, in words. */
  retention: string
}

/** A module's handover contribution, declared once (see ModuleManifest.handover). */
export interface ModuleHandoverDeclaration {
  /** The section types its provider answers with; distinct across all modules. */
  sectionTypes: string[]
  /** Steps a handover must complete for this module (id, and the catalogue key of its label). */
  requiredSteps: { id: string; labelKey: string }[]
  /** The personal-data categories its sections carry, in words. Never empty. */
  dataCategories: string[]
  /** The retention profile id (rp-...) from docs/compliance/retention-catalogue.md that covers them. */
  retentionProfile: string
}

export interface ModuleManifest {
  /** Stable id. For toggleable modules this MUST equal the config.modules key. */
  id: string
  /** Registration rank (WP2-1). The build-time codegen
   *  (scripts/build-module-manifest.mjs) scans manifests/*.ts and emits the
   *  MODULE_MANIFESTS array sorted by this field — so the registered order is a
   *  per-manifest declaration, not a hand-written array literal. Lower = earlier;
   *  ordering defines moduleRoutePrefixes() sequence (pinned by registry.test.ts).
   *  Filename sort is NOT the registration order (content.ts < core.ts), hence an
   *  explicit `order` rather than relying on the scan's alphabetical filenames.
   *
   *  Optional on the TYPE so the throwaway mock manifests in the test suites
   *  (add-a-module.proof, config, module-migrations) — which are injected
   *  directly into pure seams, never through the codegen — need not declare it.
   *  REAL registered manifests MUST set it: the codegen exits 1 on any
   *  manifests/*.ts file without an `order:` field, so the live registry order
   *  stays codegen-enforced. */
  order?: number
  /** Whether config.modules[id] can disable this module (core modules: false). */
  toggleable: boolean
  /** Initial value of config.modules[id] for a toggleable module. Absent = true (a toggleable module is on
   *  for a fresh tenant); `false` starts it OFF. Read by defaultModulesConfig() only: it is a default, not
   *  a pin (a module that must stay off also joins HELD_OFF_MODULE_IDS in held-off.ts). */
  defaultEnabled?: boolean
  /** Page segments this module owns (→ composed PAGE_ACCESS). */
  pages: ModulePage[]
  /** The rights this module adds to the catalogue of @gremion/rights; each key must be a catalogue key (registry.rights.test). */
  rights?: RightDecl[]
  /** Route prefixes gated by the module toggle, e.g. ['/finance','/api/finance']. */
  routePrefixes: string[]
  /** Keycloak group literals this module owns (de-literalization). */
  groups?: Record<string, string>
  /** Capability-id → groups-that-grant-it (any-of). */
  capabilities?: Record<string, readonly string[]>
  /** Migration basenames (no .sql) this module owns; skipped on a fresh
   *  finance-OFF init and gated by the migration-ownership guard test (P0.2). */
  /** NEVER list 0003 / 0004 / 0034 here: they stay kernel-applied (see migration-ownership.ts crossCuttingViolations). */
  migrations?: string[]
  /** Keycloak realm objects this module owns (P0.2 realm generator). */
  realm?: ModuleRealmFragment
  /** How the Systemstatus module catalog presents this module. Optional: a
   *  manifest without it falls back to its `id`, which is honest (an unlabelled
   *  module is shown by the name it registers under) rather than invented. This
   *  is the ONLY source of that catalog — the page must not carry a hardcoded
   *  list of modules, because a hardcoded list survives the module being
   *  removed and then advertises a surface the instance does not have. */
  status?: {
    /** Display name, e.g. 'Finanzen'. */
    label: string
    /** The technical surface the module owns, e.g. 'finance.* · Postgres-Schema'. */
    service?: string
    /** One-line explanation shown on the module's card. */
    note?: string
  }
  /** Processing declaration feeding the record of processing activities
   *  (TRD-162). A module without one is still listed, flagged "not recorded". */
  processing?: ModuleProcessing
  /** What this module contributes to a handover (the handover module's `<module>:handover-section` provider).
   *  Lives on the TypeScript manifest for every module, minutes (governance, kernel code) included, because
   *  only some modules have a module.json; gremion-ui/src/lib/modules/handover-declaration.test.ts validates
   *  every block. A module without one contributes nothing. */
  handover?: ModuleHandoverDeclaration
  /** Nav-rail fragments this module owns (P3-WP1). Woven back into the
   *  module-neutral baseNavSchema by composeNavSchema at each module's
   *  declared anchor slot; absent for modules with no rail entry. */
  nav?: NavItem[]
}
