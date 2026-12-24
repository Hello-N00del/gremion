import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { z } from 'zod'
import { requireTenant } from '$lib/server/tenant/context'
import { ConfigUnreadableError } from '$lib/server/config-unreadable'
// WP3-modules-dynamic: the registered module set is the single source of the
// toggleable module ids that seed defaultModulesConfig(). Cycle-safe — registry
// → manifests barrel → manifest files only import $lib/auth/types + a type-only
// NavItem; none import this config module (verified), so this static edge has no
// init cycle (registry.test.ts carries the cycle smoke).
import { MODULE_MANIFESTS } from '$lib/modules/registry'
import { HELD_OFF_MODULE_IDS } from '$lib/modules/held-off'
// The modules the platform record holds off for a tenant (process-local; the reconciler fills it). Imports only
// the tenant context, which this file already does, so no cycle.
import { platformHeldOffModules } from '$lib/server/module-switch/platform-held'
// gremion#22: read-time mapping of the DEPRECATED freeform brand.accent onto
// the curated palette registry (pure, client-safe module — no cycle:
// instance-theme imports nothing).
import { legacyAccentToPalette } from '$lib/theme/instance-theme'
// The semester start months (pure, client-safe; the label is computed in brand.ts).
import type { TermMonths } from '$lib/semester'
// R29-RETENTION-30-K [D R29-I6]: log-retention defaults, caps and the clamp
// live in one pure module so the settings API, the Settings tab and the generated
// Löschkonzept cannot drift from this file. No purge reads these fields (TASK-033-a).
import {
  OPERATOR_CEILING_DAYS,
  RETENTION_CAPS,
  RETENTION_DEFAULTS,
  RETENTION_FIELDS,
  clampRetentionDays,
} from '$lib/retention-tiers'

/** The narrow slice of TenantContext this module consumes. */
export interface ConfigTenant {
  id: string
  configPath: string
}

export interface GremionConfig {
  setup_complete: boolean
  wizard_steps: {
    health_check: 'pending' | 'complete'
    org_info: 'pending' | 'complete'
    admin_accounts: 'pending' | 'complete'
    smtp: 'pending' | 'complete'
  }
  org: {
    name: string
    domain: string
    logo_path: string | null
    portal_sections: Record<string, boolean>
  }
  // Tenant branding — the single source for institution-specific UI strings
  // (v4 re-audit slice 10). `org.name`/`org.domain` already carry the long
  // name + domain; these complete the handoff BRAND model. P2.1c (T15,
  // §6-P2.2): the DEFAULT_CONFIG values below are NEUTRAL placeholders — the
  // real per-tenant identity lives only in each tenant's materialized
  // config.json (written by `tenant-provision materialize-config <slug>`).
  // resolveBrand()/requireBrand() read
  // them; no institution literal is hardcoded in source.
  brand: {
    product: string           // e.g. 'Musterrat' (per-tenant; neutral default)
    logo_letter: string       // e.g. 'S'
    org_short: string         // per-tenant; neutral default
    term: string              // static label, e.g. 'SoSe 26'; the default dash. Used only when term_months is absent.
    // The months (1 to 12, different) in which the winter and the summer semester
    // start at this institution, chosen when the customer is created. The sidebar
    // label ("WiSe 26/27", "SoSe 27") is COMPUTED from them and the current date at
    // read time (lib/server/brand.ts brandFromConfig; $lib/semester) — the label
    // itself is never stored. Absent (every config that predates it) = the static
    // `term` string above, unchanged.
    term_months?: TermMonths
    version: string           // e.g. 'v2.4'
    // per-tenant accent color + logo, shipped through the existing
    // config→brand→layout SSR path. NULL (the default — StuRa tenant #1 and
    // every existing config file) = today's rendering: app.css tokens + the
    // logo_letter mark, byte-identical.
    // gremion#22 (theming parity, supersedes the #288 freeform `accent`
    // field): the per-tenant CURATED palette id, shipped through the existing
    // config→brand→layout SSR path. NULL (the default — every existing config
    // file) = today's rendering: app.css tokens + the logo_letter mark,
    // byte-identical. Structural gate only (string) — registry validation
    // lives in lib/server/brand.ts brandFromConfig (resolvePaletteId).
    // Unknown values resolve to null with a server log. The pre-#288-followup
    // freeform `accent` key (a bare OKLCH hue or oklch()/hsl() string) is
    // DEPRECATED: it stays in brandSchema below (not in this type) purely so
    // mergeStoredBrand can migrate a stored legacy value onto `palette` on
    // read (legacyAccentToPalette) — see $lib/theme/instance-theme.
    palette: string | null    // curated palette id (NOT a raw hex/hue)
    // An address on the same host as the page (a path such as /brand/logo.png): pages load no picture
    // from another host. brand.ts gives the letter mark for anything else and says so once in the log.
    logo_url: string | null   // logo image URL; null = letter mark
  }
  // P2.2-data (design §3.5(e)): per-tenant DISPLAY-LABEL overrides keyed by
  // stable internal IDs (e.g. 'role.council-admin' → 'Bürgermeister').
  // Optional — omitted means no overrides (StuRa tenant #1: internal IDs are
  // stable, labels fall back via $lib/terms.termFor). Consumption at the
  // role-filter sites rides P2.2-auth (after the P2.1b merge).
  terms?: Record<string, string>
  // P2.2-auth (D-VOCAB): per-tenant role-vocabulary override — the tenant's
  // valid realm-role keys. Optional — omitted (EVERY existing config, pinned)
  // means the default vocabulary `Object.values(Role)`, byte-identical to
  // today. Consumed via $lib/server/tenant/role-vocabulary.ts; P2.3's
  // municipal blueprint supplies real overrides. No storage change.
  roles?: string[]
  // Finance-vocabulary seam (labels only): per-tenant DISPLAY-LABEL override for
  // the two finance roles (kv/hv). Optional — omitted (EVERY existing config,
  // pinned) means the frozen KV/HV defaults, byte-identical to today. Whole-value
  // replace-or-absent like `terms`/`roles` (no partial merge: a present object
  // must carry BOTH labels, zod-gated). Consumed via
  // $lib/server/tenant/role-vocabulary.ts (financeRoleLabelsForTenant). DISPLAY
  // ONLY — required_group / KC-group values are infrastructure and never route
  // through this vocabulary. No storage change — config-only.
  financeRoles?: { kv: string; hv: string }
  admin_accounts: { it_admin_created: boolean; council_admin_created: boolean }
  smtp: { configured: boolean; host: string; port: number; from_address: string; from_name: string }
  // WP3-modules-dynamic: a DYNAMIC open record so a net-new toggleable module
  // needs ZERO edits here — its id flows in from MODULE_MANIFESTS via
  // defaultModulesConfig(). The core/required set (REQUIRED_MODULES) is the
  // runtime source of truth: writeConfig's force-pin loop re-pins every required
  // key to `true` at write time, so a config can never persist a disabled core
  // module even though the type no longer encodes the literal `true`.
  modules: Record<string, boolean>
  // A core-only customer (one on a secondary host, SECONDARY_TENANT_HOSTS): the module ids that stay OFF whatever
  // `modules` says. Written once by the host's create handler, never by a config update (configUpdateSchema
  // leaves it out), and pinned false on every read and write of `modules` exactly like HELD_OFF_MODULE_IDS. Absent
  // (every other customer) pins nothing.
  pinned_off_modules?: string[]
  // TASK-205a: the calendar module's settings (re-applied from the source; the carve removed them).
  // TASK-205b: the elections module's tracked Helios election ids (re-applied from the source).
  elections?: { tracked_uuids: string[] }
  calendar?: {
    shared_event_color: string
    german_state: string // 'DE' for federal, or 'BY', 'BE', etc. for a Bundesland
  }
  legal: { datenschutz_html: string; impressum_html: string; barrierefreiheit_html: string }
  backups: { retention_days: number; last_backup_at: string | null; encryption_key_path: string }
  retention: {
    // Defaults and hard caps: `$lib/retention-tiers` ([D R29-I6]: nothing is kept
    // longer than 30 days; 29-day caps where a daily purge would enforce). Nothing
    // deletes by these fields (TASK-033-a); audit_log is a governance record they do not govern.
    access_logs_days: number          // Tier 1 default 14, hard cap 29
    app_logs_days: number             // Tier 2 default 28, hard cap 29
    security_logs_days: number        // Tier 3 default 27, hard cap 29
    security_nopii_logs_days: number  // Tier 4 default 27, hard cap 30
  }
  compliance: {
    dpo_name: string
    dpo_email: string
    controller_name: string
    controller_address: string
    purpose_description: string
    // TRD-162: per-tenant admin overrides of the record of processing
    // activities, keyed by module id. Stored (and merged) exactly like the
    // other compliance fields; kept while a module is disabled so a later
    // re-enable regenerates the same text. Absent = no overrides.
    processing_overrides?: Record<string, ProcessingOverride>
  }
}

// WP3-modules-dynamic: the core/always-on modules. Now that
// GremionConfig.modules is a Record<string, boolean> there is no literal-`true`
// key type to derive from — these ids are typed as a plain readonly string[].
// They stay the runtime source of truth: writeConfig force-pins each to `true`.
// The governance-only kernel ships no always-on feature modules — feature
// modules contribute their own required ids when present.
const REQUIRED_MODULES: readonly string[] = []

/**
 * Pilot surface (operator ruling 2026-11-09): modules pinned OFF on every read and every write of
 * config.modules, the mirror of REQUIRED_MODULES. A stored `true` is read as `false` and a settings write
 * cannot widen it, so the rail, the pages and the api of a held-off module stay answered by the
 * module-disabled surface (module-gate.ts). Elections only: the Helios election path is not part of the
 * pilot. The board is NOT held off (it is a pilot key feature, served in-process). This is the surface
 * pin; level 1 per request (module-gate.ts, module-level1.ts) and the enable gate are separate and unchanged.
 */
function pinHeldOff(modules: Record<string, boolean>, pinnedOff: readonly string[] = []): Record<string, boolean> {
  const out = { ...modules }
  for (const id of HELD_OFF_MODULE_IDS) out[id] = false
  // the customer's own pinned-off list (core-only customer): same pin, per tenant instead of per build
  for (const id of pinnedOff) out[id] = false
  return out
}

/**
 * WP3-modules-dynamic: the derived default module-toggle map. Every core
 * (REQUIRED_MODULES) id defaults to `true`; every toggleable manifest id (sourced
 * from MODULE_MANIFESTS) defaults to `true` unless its manifest declares
 * `defaultEnabled: false`. A net-new toggleable module is on by default with
 * ZERO edits to this file — its id and default flow in from its manifest.
 *
 * In the governance-only kernel there are no always-on (REQUIRED_MODULES) ids
 * and the kept manifests (core, governance) are non-toggleable, so this is `{}`
 * by default — pinned by the WP3 suite in config.test.ts.
 */
export function defaultModulesConfig(): Record<string, boolean> {
  const modules: Record<string, boolean> = {}
  for (const id of REQUIRED_MODULES) modules[id] = true
  for (const m of MODULE_MANIFESTS) {
    if (m.toggleable) modules[m.id] = m.defaultEnabled !== false
  }
  return modules
}

// v5 Task 4.7 — default statutory copy so the /legal/* pages are non-empty out
// of the box. P2.1c (T15 / §6-P2.2): these defaults are now institution-NEUTRAL
// placeholders carrying a `<!-- per-tenant: set via config -->` marker — the
// real, institution-specific legal copy lives only in each tenant's
// materialized config.json (`config.legal.*_html`), edited by it-admins via
// Settings → Rechtliches. The LegalDoc page always renders the
// "Entwurf — juristisch zu prüfen" notice above it, so an un-materialized
// tenant shows a clearly-provisional placeholder, never one institution's text.
// t291-setup-brand-legal: EXPORTED so the go-live readiness predicate
// ($lib/server/setup-readiness.isGoLiveReady) and its test share this one
// source of the marker — a legal text still carrying it means the per-tenant
// Rechtstext is an un-edited placeholder and the tenant is not go-live ready.
export const PLACEHOLDER_MARKER = '<!-- per-tenant: set via config -->'

const DEFAULT_IMPRESSUM_HTML = `${PLACEHOLDER_MARKER}
<h3>Impressum</h3>
<p>Für dieses Portal ist noch kein Impressum hinterlegt. Die verantwortliche Stelle hinterlegt die Pflichtangaben (§ 5 DDG, § 18 Abs. 2 MStV) unter <em>Einstellungen → Rechtliches</em>.</p>`

const DEFAULT_DATENSCHUTZ_HTML = `${PLACEHOLDER_MARKER}
<h3>Datenschutzerklärung</h3>
<p>Für dieses Portal ist noch keine Datenschutzerklärung hinterlegt. Die verantwortliche Stelle hinterlegt die Angaben gemäß Art. 13/14 DSGVO unter <em>Einstellungen → Rechtliches</em>.</p>`

const DEFAULT_BARRIEREFREIHEIT_HTML = `${PLACEHOLDER_MARKER}
<h3>Erklärung zur Barrierefreiheit</h3>
<p>Für dieses Portal ist noch keine Erklärung zur Barrierefreiheit hinterlegt. Die verantwortliche Stelle hinterlegt die Angaben gemäß BITV 2.0 / § 12b BGG unter <em>Einstellungen → Rechtliches</em>.</p>`

const DEFAULT_CONFIG: GremionConfig = {
  setup_complete: false,
  wizard_steps: {
    health_check: 'pending',
    org_info: 'pending',
    admin_accounts: 'pending',
    smtp: 'pending',
  },
  org: {
    name: '',
    domain: '',
    logo_path: null,
    portal_sections: {
      news: true,
      board: true,
      committees: true,
      votes: false,
      meetings: true,
      budget: false,
      antrag: true,
    },
  },
  // P2.1c (T15 / §6-P2.2): NEUTRAL defaults — institution identity is per-tenant
  // and lives only in the materialized config.json (`materialize-config`), never
  // inline. `product`/`org_short` default to empty so an un-materialized config
  // resolves to the DEFAULT_BRAND placeholders via resolveBrand/brandFromConfig
  // rather than silently rendering one institution. `logo_letter`/`term`/
  // `version` keep institution-NEUTRAL placeholders.
  brand: {
    product: '',
    logo_letter: 'P',
    org_short: '',
    term: '—',
    version: 'v0',
    palette: null,
    logo_url: null,
  },
  admin_accounts: { it_admin_created: false, council_admin_created: false },
  smtp: { configured: false, host: '', port: 587, from_address: '', from_name: '' },
  // WP3-modules-dynamic: derive the default toggle map from the manifests so a
  // net-new toggleable module is on-by-default with zero edits here.
  modules: defaultModulesConfig(),
  elections: { tracked_uuids: [] },
  calendar: { shared_event_color: '#94a3b8', german_state: 'DE' },
  legal: {
    datenschutz_html: DEFAULT_DATENSCHUTZ_HTML,
    impressum_html: DEFAULT_IMPRESSUM_HTML,
    barrierefreiheit_html: DEFAULT_BARRIEREFREIHEIT_HTML,
  },
  backups: { retention_days: 30, last_backup_at: null, encryption_key_path: '/app/config/backup.key' },
  retention: { ...RETENTION_DEFAULTS },
  compliance: {
    dpo_name: '',
    dpo_email: '',
    controller_name: '',
    controller_address: '',
    purpose_description: '',
  },
}

// ── Zod schemas (G-067, G-074, G-098) ────────────────────────────────────
//
// G-067: `readConfig()` previously parsed `JSON.parse` straight into
// `Partial<GremionConfig>` via an unsound `as` cast — a hand-edited config
// file with `setup_complete: "yes"` (string) instead of `boolean` would
// be silently accepted and propagate through the rest of the system. We
// now validate the parsed object against `gremionConfigSchema.partial()`
// and fall back to defaults on shape mismatch (same recovery path G-016
// added for JSON.parse errors).
//
// G-074 + G-098: both route handlers (`/api/setup/config`, `/api/settings`)
// and `writeConfig()` itself now run incoming bodies through
// `configUpdateSchema` (`.strict()` — unknown top-level keys are rejected).
// Previously `/api/setup/config` accepted arbitrary keys and silently
// merged them, and `/api/settings` validated some shapes but not all.
// `writeConfig()` is the load-bearing chokepoint — even direct internal
// callers can no longer slip past validation.
//
// Schema is intentionally permissive on nested types where the JSON
// container already constrains the type (e.g. portal_sections is
// `Record<string, boolean>`). The route-level `settingsPatchSchema` adds
// tighter per-field constraints (length caps, email format) on top of
// this baseline; this schema is just the structural gate.

const wizardStepStatus = z.enum(['pending', 'complete'])

const portalSectionsSchema = z.record(z.string(), z.boolean())

const orgSchema = z
  .object({
    name: z.string(),
    domain: z.string(),
    logo_path: z.string().nullable(),
    portal_sections: portalSectionsSchema,
  })
  .partial()

const brandSchema = z
  .object({
    product: z.string(),
    logo_letter: z.string(),
    org_short: z.string(),
    term: z.string(),
    // The two semester start months: both integers 1 to 12 and different (the
    // same rule as $lib/semester isTermMonths, which the panel and the request
    // verifier apply as well). Absent = the static `term` label.
    term_months: z
      .object({ winter: z.number().int().min(1).max(12), summer: z.number().int().min(1).max(12) })
      .refine((m) => m.winter !== m.summer, { message: 'winter and summer must start in different months' })
      .optional(),
    version: z.string(),
    // gremion#22: nullable curated palette id. `.optional()` is implied by
    // `.partial()` but kept explicit — absent keys are normalized to null in
    // mergeStoredBrand's back-fill. Structural gate only (string); registry
    // validation lives in lib/server/brand.ts brandFromConfig.
    palette: z.string().nullable().optional(),
    // DEPRECATED — the pre-#288-followup freeform accent. It MUST stay in
    // this schema (zod strips unknown keys) so mergeStoredBrand can still SEE
    // a stored legacy value and map it onto `palette` on read
    // (legacyAccentToPalette); GremionConfig no longer carries the key, so the
    // next writeConfig persists palette-only.
    accent: z.string().nullable().optional(),
    logo_url: z.string().nullable().optional(),
  })
  .partial()

const wizardStepsSchema = z
  .object({
    health_check: wizardStepStatus,
    org_info: wizardStepStatus,
    admin_accounts: wizardStepStatus,
    smtp: wizardStepStatus,
  })
  .partial()

// TASK-042: the P2.1c single/multi deployment toggle (the D-WIZARD gate) is
// gone with the default tenant. A stored `deployment` key is dropped on
// read (the read schema strips unknown keys) and REFUSED on write (the strict
// update schema below).

const adminAccountsSchema = z
  .object({
    it_admin_created: z.boolean(),
    council_admin_created: z.boolean(),
  })
  .partial()

const smtpSchema = z
  .object({
    configured: z.boolean(),
    host: z.string(),
    port: z.number().int(),
    from_address: z.string(),
    from_name: z.string(),
  })
  .partial()

// WP3-modules-dynamic: an OPEN string→boolean record (mirrors
// portalSectionsSchema) so a net-new toggleable module's id validates with zero
// schema edits. The four core modules are no longer pinned as literal `true`
// here — writeConfig's force-pin loop is the runtime guarantee that core
// modules can never persist disabled (and REQUIRED_MODULES is its source).
const modulesSchema = z.record(z.string(), z.boolean())

const electionsSchema = z
  .object({
    tracked_uuids: z.array(z.string()),
  })
  .partial()

const calendarSchema = z
  .object({
    shared_event_color: z.string(),
    german_state: z.string(),
  })
  .partial()

const legalSchema = z
  .object({
    datenschutz_html: z.string(),
    impressum_html: z.string(),
    barrierefreiheit_html: z.string(),
  })
  .partial()

const backupsSchema = z
  .object({
    retention_days: z.number(),
    last_backup_at: z.string().nullable(),
    encryption_key_path: z.string(),
  })
  .partial()

const retentionSchema = z
  .object({
    access_logs_days: z.number(),
    app_logs_days: z.number(),
    security_logs_days: z.number(),
    security_nopii_logs_days: z.number(),
  })
  .partial()

export const processingOverrideSchema = z
  .object({
    activity: z.string().max(300),
    purpose: z.string().max(2000),
    data_categories: z.array(z.string().max(300)).max(50),
    data_subjects: z.array(z.string().max(300)).max(50),
    recipients: z.array(z.string().max(300)).max(50),
    retention: z.string().max(1000),
  })
  .partial()

export type ProcessingOverride = z.infer<typeof processingOverrideSchema>

const complianceSchema = z
  .object({
    dpo_name: z.string(),
    dpo_email: z.string(),
    controller_name: z.string(),
    controller_address: z.string(),
    purpose_description: z.string(),
    processing_overrides: z.record(z.string(), processingOverrideSchema),
  })
  .partial()

/**
 * G-067: structural validator for a parsed config.json. Used by
 * `readConfig()` to reject malformed-typed values (e.g.
 * `setup_complete: "yes"`) and fall back to defaults rather than
 * propagating an unsound cast.
 */
export const gremionConfigSchema = z
  .object({
    setup_complete: z.boolean(),
    wizard_steps: wizardStepsSchema,
    org: orgSchema,
    brand: brandSchema,
    // P2.2-data: tenant term-map — flat string→string record of display-label
    // overrides. Lives in BOTH this schema and the derived `configUpdateSchema`
    // (`.strict()` below keeps rejecting unknown top-level keys; `terms` is now
    // a known key). `.optional()` is implied by `.partial()` but kept explicit:
    // an absent map means "no overrides", never `{}`.
    terms: z.record(z.string(), z.string()).optional(),
    // P2.2-auth (D-VOCAB): optional per-tenant role vocabulary. Same
    // explicit-`.optional()` convention as `terms`: absent means "default
    // vocabulary", never `[]`. Known to the `.strict()` update schema below.
    roles: z.array(z.string()).optional(),
    // Finance-vocabulary seam (labels only): optional per-tenant finance-role
    // label pair. Same explicit-`.optional()` convention as `terms`/`roles`:
    // absent means the frozen KV/HV defaults, never `{}`. NOT `.partial()` — the
    // value is whole-value replace-or-absent, so a present object must carry
    // BOTH labels. Known to the `.strict()` update schema below.
    financeRoles: z.object({ kv: z.string(), hv: z.string() }).optional(),
    admin_accounts: adminAccountsSchema,
    smtp: smtpSchema,
    modules: modulesSchema,
    // Stored only: the update schema below leaves it out, so no settings request can write, empty or shorten it.
    pinned_off_modules: z.array(z.string()).optional(),
    elections: electionsSchema,
    calendar: calendarSchema,
    legal: legalSchema,
    backups: backupsSchema,
    retention: retentionSchema,
    compliance: complianceSchema,
  })
  .partial()

/**
 * G-074 + G-098: structural validator for partial config updates. Used
 * by both `writeConfig()` and the two PATCH route handlers. `.strict()`
 * rejects unknown top-level keys so a typo in a setup-wizard step
 * (`{ orgg: {...} }`) surfaces as a 4xx instead of silently no-oping.
 *
 * Mirrors the `ConfigUpdate` TS type below — keep them in sync. The
 * setup wizard posts exactly the shapes covered here:
 *   Step1 → `{ wizard_steps: {...} }`
 *   Step2 → `{ org: {...}, wizard_steps: {...} }`
 *   Step3 → `{ admin_accounts: {...}, wizard_steps: {...} }`
 *   Step4 → `{ smtp: {...}, wizard_steps: {...} }`
 *   Step5 → `{ setup_complete: true }`
 *   StepBrandLegal → `{ brand: {...}, legal: {...} }`
 * (wizard-submit-schema.test.ts drives every step's submit against this schema.)
 */
export const configUpdateSchema = gremionConfigSchema.omit({ pinned_off_modules: true }).strict()

function getConfigPath(tenant: ConfigTenant): string {
  // §8.1 / D-CONFIGPATH: trust tenant.configPath UNCONDITIONALLY. The slug→path
  // derivation lives once in registry.ts (configPathForTenant:
  // TENANT_DATA_ROOT/<slug>/config.json for EVERY slug, TASK-042); config.ts
  // special-cases no id and reads no env.
  return tenant.configPath
}

type StoredConfig = z.infer<typeof gremionConfigSchema>

/**
 * gremion#22: back-fill + migrate the brand block. Brand config lives in
 * per-tenant config.json FILES (no SQL migration), so the "migration" for the
 * retired freeform `accent` key IS this read-time mapping: a stored legacy
 * accent that names a curated palette id or one of its hues maps onto
 * `palette` (legacyAccentToPalette; an unmapped/absent legacy value stays
 * null → the default rendering at render time). The deprecated key is
 * DESTRUCTURED OUT of the merged result, so the returned config never carries
 * it and the next writeConfig persists palette-only. A stored `palette`
 * always wins over a stored legacy `accent`.
 */
function mergeStoredBrand(storedBrand: StoredConfig['brand']): GremionConfig['brand'] {
  const { accent: legacyAccent, ...rest } = storedBrand ?? {}
  return {
    ...DEFAULT_CONFIG.brand,
    ...rest,
    palette: rest.palette ?? legacyAccentToPalette(legacyAccent),
    logo_url: rest.logo_url ?? null,
  }
}

/**
 * Deep-merge a validated (partial) stored config onto DEFAULT_CONFIG. Shared
 * by `readConfig()` and `parseConfig()` so both surface identical defaults for
 * fields a persisted config predates. Nested object fields are merged one
 * level deeper so a config persisted before a schema extension still picks up
 * the new defaults (e.g. org.portal_sections, brand.*).
 */
function mergeStored(stored: StoredConfig): GremionConfig {
  return {
    ...DEFAULT_CONFIG,
    ...stored,
    // #248: every nested object block is deep-merged ONE level onto its default
    // so a config persisted before a schema extension — or a hand-edited file
    // carrying only a subset of a block's keys (the schema's `.partial()` lets a
    // partial block validate) — keeps the sibling defaults instead of having the
    // whole block shallow-replaced. Dropping a numeric default this way (e.g.
    // backups.retention_days) later poisons the file: writeConfig's Math.min/max
    // clamps on the now-undefined field produce NaN, which JSON.stringify writes
    // as null. Flat scalar maps (terms, roles) are intentionally NOT deep-merged
    // — they are whole-value replace-or-absent.
    wizard_steps: { ...DEFAULT_CONFIG.wizard_steps, ...stored.wizard_steps },
    org: {
      ...DEFAULT_CONFIG.org,
      ...stored.org,
      portal_sections: {
        ...DEFAULT_CONFIG.org.portal_sections,
        ...stored.org?.portal_sections,
      },
    },
    // Back-fill brand defaults so configs persisted before slice 10 surface
    // the canonical values on read (UI never renders blank), and migrate a
    // deprecated legacy `accent` value onto the curated `palette` field
    // (gremion#22 — see mergeStoredBrand). Normalize an absent/undefined
    // palette/logo_url to null so the rest of the system only ever sees
    // `string | null`.
    brand: mergeStoredBrand(stored.brand),
    admin_accounts: { ...DEFAULT_CONFIG.admin_accounts, ...stored.admin_accounts },
    smtp: { ...DEFAULT_CONFIG.smtp, ...stored.smtp },
    modules: pinHeldOff({ ...DEFAULT_CONFIG.modules, ...stored.modules }, stored.pinned_off_modules),
    elections: { ...DEFAULT_CONFIG.elections, ...stored.elections },
    calendar: { ...DEFAULT_CONFIG.calendar, ...stored.calendar },
    legal: { ...DEFAULT_CONFIG.legal, ...stored.legal },
    backups: { ...DEFAULT_CONFIG.backups, ...stored.backups },
    // [D R29-I6]: clamp on READ as well as on write. A config persisted before
    // the 30-day ceiling carries 90 / 180 / 365; the Settings tab and the config API
    // read this block directly, so a stored 90 must not survive until somebody re-saves it.
    retention: clampStoredRetention(stored.retention),
    compliance: { ...DEFAULT_CONFIG.compliance, ...stored.compliance },
  } as GremionConfig
}

/** Fields already warned about in this process (once per process and field). */
const warnedRetentionClamps = new Set<string>()

/**
 * Clamp the stored retention block on read and say so when that shortens a
 * stored value, so the operator sees in the logs that the file no longer says
 * what the product shows. The clamp deletes nothing: no purge reads these fields
 * and `audit_log` is a governance record that no timer purges (TASK-033-a).
 *
 * Type-invalid stored values (string, NaN, null) never get here: the schema
 * rejects them first (`parseConfig` throws, `readConfig` warns and falls back).
 */
function clampStoredRetention(storedRetention: StoredConfig['retention']): GremionConfig['retention'] {
  const clamped = clampRetention({ ...DEFAULT_CONFIG.retention, ...storedRetention })
  for (const field of RETENTION_FIELDS) {
    const stored = storedRetention?.[field]
    if (stored === undefined || stored === clamped[field] || warnedRetentionClamps.has(field)) continue
    warnedRetentionClamps.add(field)
    console.warn(
      `[config] retention.${field}: stored value ${stored} is outside the allowed range 1..${RETENTION_CAPS[field]} ` +
        `(operator ceiling ${OPERATOR_CEILING_DAYS} days, R29-I6) and is clamped to ${clamped[field]}`,
    )
  }
  return clamped
}

/** Clamp every retention tier into 1..cap (see `$lib/retention-tiers`). */
function clampRetention(retention: GremionConfig['retention']): GremionConfig['retention'] {
  const out = { ...retention }
  for (const field of RETENTION_FIELDS) out[field] = clampRetentionDays(field, out[field])
  return out
}

/**
 * Strict parse of a raw (already JSON-parsed) config object into a full
 * `GremionConfig`. Unlike `readConfig()`, this THROWS on a schema mismatch
 * instead of falling back to defaults — use it where an invalid config must
 * surface loudly (e.g. validating a committed example vertical fixture, or any
 * caller that wants the guarantee that the input genuinely conforms). The
 * validated partial is merged onto DEFAULT_CONFIG via the same `mergeStored`
 * path `readConfig()` uses, so the returned object is always a complete config.
 */
export function parseConfig(raw: unknown): GremionConfig {
  const stored = gremionConfigSchema.parse(raw)
  return mergeStored(stored)
}

/** Thrown by writeConfig for a file that cannot be read (see config-unreadable.ts). */
export { ConfigUnreadableError }

/**
 * How the config file of a tenant read: `ok` (parsed and valid), `missing` (no file: a fresh install, or one
 * that was removed) or `unreadable` (the file is there but is not valid JSON or fails the schema).
 */
export type ConfigReadState = 'ok' | 'missing' | 'unreadable'

/**
 * A config that did not come from a readable file: the defaults, except that every module the platform
 * record holds off for this tenant (module-switch/platform-held.ts) stays off. The defaults turn modules on,
 * and a file that cannot be read says nothing against the platform's own record, so a module the platform
 * switched off must not come back on because its file broke. A module without such a hold reads as its
 * default, so the app stays usable on a broken file (G-016) and a fresh install works.
 */
function fallbackConfig(tenant: ConfigTenant): GremionConfig {
  const held = platformHeldOffModules(tenant.id)
  const config = mergeStored({})
  return held.length === 0 ? config : { ...config, modules: pinHeldOff(config.modules, held) }
}

// Per-tenant readConfig — reads tenant.configPath unconditionally (§8.1 /
// D-CONFIGPATH; registry-derived for every slug alike, TASK-042). Composed with
// P0.2's mergeStored/parseConfig extraction.
export function readConfig(tenant: ConfigTenant = requireTenant()): GremionConfig {
  return readConfigWithState(tenant).config
}

/**
 * readConfig() plus how the file read. A caller that must tell "the module is on in the file" from "the
 * file could not be read, so the defaults say on" (the Karenz restored mark, the module reconciler) asks
 * for the state; every other caller keeps using readConfig().
 */
export function readConfigWithState(tenant: ConfigTenant = requireTenant()): { config: GremionConfig; state: ConfigReadState } {
  const path = getConfigPath(tenant)
  if (!existsSync(path)) return { config: fallbackConfig(tenant), state: 'missing' }

  // G-016: corrupt JSON used to bubble out of readConfig and 500 the entire
  // server (every request reads config via hooks). Fall back to defaults so a
  // half-written or hand-edited file never takes the portal offline; the
  // warning surfaces the corruption in container logs / journalctl so an
  // operator can repair it.
  //
  // G-067: in addition to JSON.parse errors, also validate the parsed object
  // structurally via `gremionConfigSchema`. The previous code path used an
  // unsound cast on the parsed JSON that let a hand-edited file with a
  // type-confused value (e.g. setup_complete as a string) flow into the
  // rest of the app. We now schema-validate first and fall back to defaults
  // on either parse error or shape mismatch.
  //
  // Either way the fallback keeps off every module the platform holds off (fallbackConfig).
  try {
    const raw = readFileSync(path, 'utf-8')
    const parsed = JSON.parse(raw) as unknown
    const validated = gremionConfigSchema.safeParse(parsed)
    if (!validated.success) {
      console.warn(
        `[config] ${path} failed schema validation, falling back to defaults:`,
        validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      )
      return { config: fallbackConfig(tenant), state: 'unreadable' }
    }
    // Deep-merge nested object fields so configs persisted before a schema
    // extension still surface the new defaults on read.
    return { config: mergeStored(validated.data), state: 'ok' }
  } catch (err) {
    console.warn(
      `[config] failed to parse ${path}, falling back to defaults:`,
      err instanceof Error ? err.message : err,
    )
    return { config: fallbackConfig(tenant), state: 'unreadable' }
  }
}

// Two-level partial — top-level keys are optional, and within each top-level
// object key its own fields are optional. Matches the shallow-merge depth of
// writeConfig: callers can patch e.g. `{ org: { domain: 'x.de' } }` without
// having to supply every org sibling. Records inside nested objects (like
// `org.portal_sections`) accept any key shape because Record<string, boolean>
// is index-typed — partial-of-Record is identical to Record itself for the
// purpose of merging.
type ConfigUpdate = {
  [K in Exclude<keyof GremionConfig, 'pinned_off_modules'>]?: NonNullable<GremionConfig[K]> extends object
    ? Partial<NonNullable<GremionConfig[K]>>
    : GremionConfig[K]
}

export function writeConfig(update: ConfigUpdate, tenant: ConfigTenant = requireTenant()): GremionConfig {
  // G-074 + G-098: validate at the load-bearing chokepoint. Route handlers
  // also pre-validate (for richer error responses), but any direct internal
  // caller that bypasses the routes still gets the same gate here. `.strict()`
  // rejects unknown top-level keys — e.g. `{ orgg: {...} }` (typo) now throws
  // instead of being silently merged and forgotten.
  const validated = configUpdateSchema.safeParse(update)
  if (!validated.success) {
    const summary = validated.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ')
    throw new Error(`writeConfig: invalid update — ${summary}`)
  }
  // A file that is there but cannot be read has only a fallback behind readConfig: building the next file from it
  // would replace every setting of the customer with the defaults. Refuse, and leave the file as it is. A missing
  // file (a fresh install) is still created.
  const { config: current, state: readState } = readConfigWithState(tenant)
  if (readState === 'unreadable') throw new ConfigUnreadableError(getConfigPath(tenant))

  // Enforce required modules cannot be disabled
  const mergedModules = { ...current.modules, ...update.modules }
  for (const mod of REQUIRED_MODULES) {
    ;(mergedModules as Record<string, boolean>)[mod] = true
  }
  // ... and the held-off set cannot be turned on (HELD_OFF_MODULE_IDS)
  for (const mod of HELD_OFF_MODULE_IDS) {
    ;(mergedModules as Record<string, boolean>)[mod] = false
  }
  // ... and so is the customer's own pinned-off list (a core-only customer's shared-service modules): the
  // list is read from the stored config, never from the update, which cannot carry it
  for (const mod of current.pinned_off_modules ?? []) {
    ;(mergedModules as Record<string, boolean>)[mod] = false
  }

  // Clamp backup retention to minimum 7 days
  const mergedBackups = { ...current.backups, ...update.backups }
  mergedBackups.retention_days = Math.max(7, mergedBackups.retention_days)

  // Merge and enforce the hard caps on log retention tiers ([D R29-I6]; the
  // numbers live in `$lib/retention-tiers`).
  const mergedRetention = clampRetention({ ...current.retention, ...update.retention })

  const mergedCompliance = { ...current.compliance, ...update.compliance }

  // setup_complete is append-only (true → false is not allowed)
  const setupComplete = current.setup_complete || update.setup_complete === true

  // Shallow-merge nested object fields so partial PATCHes don't drop sibling keys.
  // org.portal_sections is itself a record — merge one level deeper so partial
  // toggle updates preserve untouched sections.
  const next: GremionConfig = {
    ...current,
    ...update,
    org: {
      ...current.org,
      ...update.org,
      // DeepPartial widens record values to `boolean | undefined`. The spread
      // preserves runtime semantics (omitted keys keep current value), but the
      // result type loses the boolean-only guarantee — assert it back.
      portal_sections: {
        ...current.org.portal_sections,
        ...update.org?.portal_sections,
      } as Record<string, boolean>,
    },
    brand: { ...current.brand, ...update.brand },
    // P2.2-data: terms is an optional flat record — an update carrying `terms`
    // replaces the whole map (overrides can be removed by omission); an update
    // without it keeps the current one. No `{...}` merge: that would
    // materialize an empty `{}` on every write and the default config must
    // stay free of the key (StuRa = no overrides).
    terms: (update.terms ?? current.terms) as GremionConfig['terms'],
    // P2.2-auth (D-VOCAB): roles mirrors terms — an update carrying `roles`
    // replaces the whole vocabulary; one without it keeps the current one. No
    // `{...}` merge, and the default config stays free of the key (StuRa
    // tenant #1 = the Role enum).
    roles: (update.roles ?? current.roles) as GremionConfig['roles'],
    // Finance-vocabulary seam: financeRoles mirrors terms/roles — an update
    // carrying `financeRoles` replaces the whole label pair (the zod gate above
    // requires BOTH labels when present); one without it keeps the current one.
    // No `{...}` merge, and the default config stays free of the key (absent =
    // the frozen KV/HV defaults).
    financeRoles: (update.financeRoles ?? current.financeRoles) as GremionConfig['financeRoles'],
    smtp: { ...current.smtp, ...update.smtp },
    legal: { ...current.legal, ...update.legal },
    elections: { ...current.elections, ...update.elections } as GremionConfig['elections'],
    calendar: { ...current.calendar, ...update.calendar } as GremionConfig['calendar'],
    modules: mergedModules as GremionConfig['modules'],
    backups: mergedBackups,
    retention: mergedRetention,
    compliance: mergedCompliance,
    setup_complete: setupComplete,
    // wizard_steps and admin_accounts are not surfaced via the public PATCH
    // endpoint, but internal callers (setup wizard) may patch a single field —
    // deep-merge so partial updates don't drop siblings.
    wizard_steps: { ...current.wizard_steps, ...update.wizard_steps },
    admin_accounts: { ...current.admin_accounts, ...update.admin_accounts },
  }

  // G-016: atomic write — write to a sibling tmp file first then rename. A
  // crash mid-`writeFileSync` would otherwise leave a half-written JSON blob
  // that subsequent reads can't parse. `renameSync` is atomic on the same
  // filesystem (POSIX rename(2) / NTFS MoveFileEx), so a reader either sees
  // the old file or the fully-written new one — never a partial.
  persistConfig(next, tenant)
  return next
}

/** The atomic write of a whole config (G-016): a sibling tmp file, then a rename. */
function persistConfig(next: GremionConfig, tenant: ConfigTenant): void {
  const target = getConfigPath(tenant)
  const tmp = `${target}.tmp`
  writeFileSync(tmp, JSON.stringify(next, null, 2))
  renameSync(tmp, target)
}

/**
 * Frees ONE module id from the customer's stored pinned_off_modules and returns whether it was there. For the
 * module reconciler only (module-switch/reconciler.ts), and only for a platform-followed module the platform has
 * just enabled for this customer: the host admits that enable for a customer created core-only (a secondary host)
 * only when its install opted the module in, so the platform row is the install's say-so. A config update cannot do
 * this (configUpdateSchema leaves the list out) and no settings route calls it. A config that is missing or cannot
 * be read is not written. The list is dropped when it becomes empty (absent pins nothing).
 *
 * What guards the enable: the host's guard is the only check of SECONDARY_TENANT_MODULES. It does nothing when
 * SECONDARY_TENANT_HOSTS is empty, and this function itself checks neither list. Removing the module from
 * SECONDARY_TENANT_MODULES later does not re-pin customers that already have it enabled: their pin is gone and stays gone.
 */
export function releaseModulePin(manifestId: string, tenant: ConfigTenant = requireTenant()): boolean {
  const { config, state } = readConfigWithState(tenant)
  if (state !== 'ok') return false
  const pinned = config.pinned_off_modules ?? []
  if (!pinned.includes(manifestId)) return false
  const left = pinned.filter((id) => id !== manifestId)
  const next: GremionConfig = { ...config }
  if (left.length > 0) next.pinned_off_modules = left
  else delete next.pinned_off_modules
  persistConfig(next, tenant)
  return true
}
