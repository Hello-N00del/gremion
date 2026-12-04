// src/lib/instance-status.ts
//
// #264 — presentation contract for the overall instance state that the shell
// (topbar convergence badge, dashboard banner) shows while a tenant is not yet
// ready: labels, tones and icons for the four states. The SERVER maps the real
// per-tenant boot readiness onto these in $lib/server/tenant/instance-state.ts.
// NO server-only imports.
//
// E3: the Systemstatus page no longer reads from here. It shows live probe results
// (src/routes/systemstatus/), so the per-service snapshot, the canned per-state
// messages and the provisioning-ledger helpers that fed it were removed together
// with the claims they made.
import { MODULE_MANIFESTS } from '$lib/modules/registry'
import type { ModuleManifest } from '$lib/modules/types'
import { m } from '$lib/i18n/paraglide/messages.js'
import { moduleLabel, moduleNote, moduleService } from '$lib/modules/module-text'

/** The four overall states the backend convergence machine reports. */
export type InstanceState = 'provisioning' | 'ready' | 'degraded' | 'failed'

/** Overall-state presentation (tone drives pill colour + glyph). */
export interface InstanceStateMeta {
  label: string
  tone: 'success' | 'warn' | 'danger'
  icon: string
  eyebrow: string
  headline: string
  sub: string
}

// The wording is read from the catalogue when a field is read (getters), in the language of the page:
// a table of ready strings would be fixed in the language of whoever loaded the module first.
export const INSTANCE_STATE_META: Record<InstanceState, InstanceStateMeta> = {
  ready: {
    get label() { return m['instance.ready.label']() },
    tone: 'success',
    icon: 'check',
    get eyebrow() { return m['instance.ready.eyebrow']() },
    get headline() { return m['instance.ready.headline']() },
    get sub() { return m['instance.ready.sub']() },
  },
  provisioning: {
    get label() { return m['instance.provisioning.label']() },
    tone: 'warn',
    icon: 'clock',
    get eyebrow() { return m['instance.provisioning.eyebrow']() },
    get headline() { return m['instance.provisioning.headline']() },
    get sub() { return m['instance.provisioning.sub']() },
  },
  degraded: {
    get label() { return m['instance.degraded.label']() },
    tone: 'warn',
    icon: 'alert-triangle',
    get eyebrow() { return m['instance.degraded.eyebrow']() },
    get headline() { return m['instance.degraded.headline']() },
    get sub() { return m['instance.degraded.sub']() },
  },
  failed: {
    get label() { return m['instance.failed.label']() },
    tone: 'danger',
    icon: 'alert-triangle',
    get eyebrow() { return m['instance.failed.eyebrow']() },
    get headline() { return m['instance.failed.headline']() },
    get sub() { return m['instance.failed.sub']() },
  },
}

/** True when the instance is fully converged (badge/banner show only when not). */
export function instanceReady(state: InstanceState | null | undefined): boolean {
  return (state ?? 'ready') === 'ready'
}

// ── The Systemstatus "Aktive Module" catalog ─────────────────────────────────
// DERIVED from the registered manifests, never hand-listed. The hand-written
// version outlived the modules it described: it advertised finance, elections,
// Kalender, Dokumente, Matrix·Chat and Aufgaben as this instance's modules long
// after the open-core carve removed every one of them, so the status page —
// the page whose entire job is to say what is running — was the least accurate
// page in the app. An instance now shows exactly what it registers: a kernel
// with no feature modules shows an empty "Aktive Module" list, which is the
// true answer.
export interface PluggableModule {
  id: string
  label: string
  service: string
  note: string
}

// label, service and note are read through module-text.ts when asked for: the manifest's own German text
// is the fallback for a module the catalogue does not know.
function describe(manifest: ModuleManifest): PluggableModule {
  return {
    id: manifest.id,
    get label() { return moduleLabel(manifest.id, manifest.status?.label ?? manifest.id) },
    get service() { return moduleService(manifest.id, manifest.status?.service ?? '') },
    get note() { return moduleNote(manifest.id, manifest.status?.note ?? '') },
  }
}

/** Modules the tenant can switch off (manifests with `toggleable: true`). */
export const PLUGGABLE_MODULES: readonly PluggableModule[] = MODULE_MANIFESTS.filter(
  (m) => m.toggleable,
).map(describe)

/** Always-on modules (not abwählbar) — shown as the "Kernmodule" card. */
export const CORE_MODULES: readonly PluggableModule[] = MODULE_MANIFESTS.filter(
  (m) => !m.toggleable,
).map(describe)

/** Labels of the always-on modules, in registration order, in the language of the page. */
export function coreModuleLabels(): string[] {
  return CORE_MODULES.map((module) => module.label)
}
