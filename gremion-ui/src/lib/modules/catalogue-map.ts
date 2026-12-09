// Catalogue id <-> manifest id map for the council module switch (Karenz phase 1).
//
// Two vocabularies meet here. The PLATFORM knows catalogue ids (plt.module,
// modules/<id>/module.json): `calendar`, `elections`, `votes`, `messaging`,
// `publishing`, ... The APP knows manifest ids (config.modules keys,
// MODULE_MANIFESTS): `calendar`, `elections`, `votes`, `messages`, `newsletter`, ...
// A switch request carries the catalogue id; applying the result flips the
// manifest id in config.modules. manifestIdOf / catalogueIdOf are the ONLY place
// the two are related.
//
// The council-switchable set is an explicit, pinned list, not "every toggleable
// manifest": files, messages and newsletter also carry toggleable manifests, but
// switching them off is a product decision with its own Karenz work (Open
// Decision 8 of the plan), so they are HELD BACK and refused MODULE_NOT_SWITCHABLE.
// catalogue-map.test.ts fails when a new toggleable manifest or shipped module is
// not classified as exactly one of the two.
//
// Client-safe: no server imports.
import { MODULE_MANIFESTS } from './manifests'

/**
 * Catalogue ids refused by name for every enable path: vault (stays off for the pilot).
 * Board was lifted from this list in the board wave of 2026-11-11 (its isolation case
 * gates it like every other module); it stays in HELD_BACK_CATALOGUE_IDS below, so a
 * council still cannot switch it. A copy of @gremion/provisioning
 * DEFAULT_DENY, kept local so client code never imports the provisioning library;
 * the unit test pins the two lists equal.
 */
export const DENIED_BY_NAME: ReadonlySet<string> = new Set(['vault'])

/**
 * Catalogue ids a council admin may switch. Each owns a toggleable manifest of
 * the same id (no renames in phase 1) and declares `status.label`.
 */
export const SWITCHABLE_CATALOGUE_IDS: ReadonlySet<string> = new Set(['calendar', 'elections', 'votes'])

/**
 * Shipped catalogue ids that a council admin may NOT switch, with the reason.
 * Together with SWITCHABLE_CATALOGUE_IDS this covers every shipped module; the
 * test pins it against modules/<id>/module.json.
 */
export const HELD_BACK_CATALOGUE_IDS: Readonly<Record<string, string>> = Object.freeze({
  board: 'held back: switching it off needs its own retention and Karenz work before a council may do it',
  content: 'held back: switching it off needs its own retention and Karenz work before a council may do it',
  files: 'held back: switching it off needs its own retention and Karenz work before a council may do it',
  messaging: 'held back: switching it off needs its own retention and Karenz work before a council may do it',
  publishing: 'held back: switching it off needs its own retention and Karenz work before a council may do it',
  handover: 'held back: only the operator enables it for a customer, after the isolation evidence of that customer; a council may not switch it',
})

/**
 * Catalogue ids that follow the PLATFORM enablement although a council may not switch them (they are in
 * HELD_BACK_CATALOGUE_IDS, never in SWITCHABLE_CATALOGUE_IDS, and no council request can name them).
 *
 * The board: it is served in-process on the tenant's kernel tables and owns no module database, so a
 * platform-level disable_module of it blocks nothing and, without this, left config.modules.board true
 * (the board stayed reachable). Following the platform hides it: config.modules.board false, and every
 * board page and api answers as for any disabled module. Nothing is deleted: the rows stay in the tenant
 * database, and an enable brings the board back with its data.
 *
 * The handover follows for the other reason: it starts OFF for a customer (defaultEnabled:false) and the operator
 * enables it per customer on the platform. A platform enable sets config.modules.handover, a platform disable
 * clears it; a customer with no platform row stays off. It owns a module database of its own, which the
 * platform's disable blocks as for the other database modules; this list only carries the on/off of the app.
 *
 * The reconciler (module-switch/reconciler.ts) is the only thing that follows, and it runs only where the council
 * requester role is wired (PLATFORM_MODULES_DATABASE_URL), so the host-side disable-module verb refuses these ids
 * where it is not (tenant-provision-gate.ts).
 */
export const PLATFORM_FOLLOWED_CATALOGUE_IDS: readonly string[] = Object.freeze(['board', 'handover'])

/**
 * The manifest id (config.modules key) each HELD-BACK catalogue id registers under; they differ for messaging
 * (messages) and publishing (newsletter). Display only: the settings page lists these modules as managed by the
 * operator. Nothing refuses or accepts a switch through this map: manifestIdOf and catalogueIdOf stay the only
 * pair the council switch trusts, and they know nothing of it.
 */
export const HELD_BACK_MANIFEST_IDS: Readonly<Record<string, string>> = Object.freeze({
  content: 'content',
  files: 'files',
  messaging: 'messages',
  publishing: 'newsletter',
  board: 'board',
  handover: 'handover',
})

/** The manifest id (config.modules key) of a switchable catalogue id, else null. */
export function manifestIdOf(catalogueId: string): string | null {
  if (!SWITCHABLE_CATALOGUE_IDS.has(catalogueId)) return null
  return MODULE_MANIFESTS.some((m) => m.id === catalogueId && m.toggleable) ? catalogueId : null
}

/** The catalogue id of a switchable manifest id, else null. Inverse of manifestIdOf. */
export function catalogueIdOf(manifestId: string): string | null {
  if (!SWITCHABLE_CATALOGUE_IDS.has(manifestId)) return null
  return manifestIdOf(manifestId) === manifestId ? manifestId : null
}

export interface TogglePair {
  catalogueId: string
  manifestId: string
  /** The module's own status.label: what the admin sees AND the confirmation phrase. */
  label: string
}

/**
 * One entry per switchable module, with the label its own manifest declares. A
 * switchable manifest without status.label is a build-time bug (the unit test
 * fails); here it would fall back to the raw id, which the test refuses.
 */
export const TOGGLEABLE_PAIRS: readonly TogglePair[] = MODULE_MANIFESTS.filter((m) => m.toggleable)
  .map((m) => ({ m, catalogueId: catalogueIdOf(m.id) }))
  .filter((x): x is { m: (typeof MODULE_MANIFESTS)[number]; catalogueId: string } => x.catalogueId !== null)
  .map(({ m, catalogueId }) => ({ catalogueId, manifestId: m.id, label: m.status?.label ?? m.id }))

/**
 * The typed-name confirmation rule (Tasks 11 and 12): NFC-exact. Case-sensitive,
 * no trimming, no folding of look-alikes. A decomposed umlaut equals the composed
 * one (a keyboard may produce either); everything else must match as typed.
 */
export function confirmationMatches(typed: unknown, label: string): boolean {
  if (typeof typed !== 'string' || typed.length === 0) return false
  return typed.normalize('NFC') === label.normalize('NFC')
}
