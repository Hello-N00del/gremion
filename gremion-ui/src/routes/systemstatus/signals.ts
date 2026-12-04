// E3 (finding 4): Systemstatus rows and headline from live probe results only.
//
// History: F1-FIX-10-K / K2#13 removed canned per-state snapshots; E3 removed the
// remaining dependence on the provisioning ledger, which a hand-wired tenant never
// updates and which therefore kept reporting "still converging". Here:
//   * the shared plane is the app itself (this page was served by it) and the
//     module registry (the manifests are loaded in this process);
//   * every other row is a probe result from ./probes.server.ts, or it is absent.
// Nothing here guesses, and no text names a component the app cannot see.
import type { ProbedKey, ProbeStatus } from './probes.server'
import { m } from '$lib/i18n/paraglide/messages.js'

export type RowStatus = ProbeStatus

export interface SystemService {
  key: 'app' | 'registry' | ProbedKey
  name: string
  plane: 'shared' | 'tenant'
  tech: string
  message: string
  status: RowStatus
}

export interface ProbedRow {
  key: ProbedKey
  status: ProbeStatus
}

export type HeadlineTone = 'success' | 'warn' | 'danger'

export interface SystemHeadline {
  label: string
  tone: HeadlineTone
  icon: string
  eyebrow: string
  headline: string
  sub: string
}

/** Pill per row status. The base `.pill` is neutral (`cls: ''`). */
export const ROW_PILL: Record<RowStatus, { cls: string; icon: string; label: string }> = {
  ok: { cls: 'pill-success', icon: 'check', get label() { return m['status.reachable']() } },
  unreachable: { cls: 'pill-danger', icon: 'alert-triangle', get label() { return m['status.notReachable']() } },
  off: { cls: '', icon: 'toggle-left', get label() { return m['status.off']() } },
}

const SHARED: readonly SystemService[] = [
  {
    key: 'app',
    get name() {
      return m['status.application']()
    },
    plane: 'shared',
    get tech() {
      return m['status.webApplication']()
    },
    get message() {
      return m['status.pageWasServedBy']()
    },
    status: 'ok',
  },
  {
    key: 'registry',
    get name() {
      return m['status.moduleRegistry']()
    },
    plane: 'shared',
    get tech() {
      return m['status.moduleManifests']()
    },
    get message() {
      return m['status.moduleManifestsLoaded']()
    },
    status: 'ok',
  },
]

interface ProbedCopy {
  name: string
  tech: string
  ok: string
  off: string
  down: string
}

const PROBED: Record<ProbedKey, ProbedCopy> = {
  db: {
    name: 'PostgreSQL',
    get tech() {
      return m['status.ownDatabase']()
    },
    get ok() {
      return m['status.tenantSDatabaseAnswering']()
    },
    off: '',
    get down() {
      return m['status.tenantSDatabaseNot']()
    },
  },
  keycloak: {
    get name() {
      return m['status.keycloakRealm']()
    },
    get tech() {
      return m['status.signRoles']()
    },
    get ok() {
      return m['status.tenantSRealmAnswering']()
    },
    off: '',
    get down() {
      return m['status.tenantSRealmNot']()
    },
  },
  nextcloud: {
    name: 'Nextcloud',
    get tech() {
      return m['status.filesCalendar']()
    },
    get ok() {
      return m['status.fileServiceAnswering']()
    },
    get off() {
      return m['status.filesModuleSwitchedOff']()
    },
    get down() {
      return m['status.fileServiceNotAnswering']()
    },
  },
  matrix: {
    get name() {
      return m['status.matrixHomeserver']()
    },
    tech: 'Synapse',
    get ok() {
      return m['status.chatServerAnswering']()
    },
    get off() {
      return m['status.chatModuleSwitchedOff']()
    },
    get down() {
      return m['status.chatServerNotAnswering']()
    },
  },
}

export function systemServices(probed: readonly ProbedRow[]): SystemService[] {
  const tenantRows = probed.map((p): SystemService => {
    const d = PROBED[p.key]
    return {
      key: p.key,
      name: d.name,
      plane: 'tenant',
      tech: d.tech,
      message: p.status === 'ok' ? d.ok : p.status === 'off' ? d.off : d.down,
      status: p.status,
    }
  })
  // Without a resolved tenant there is nothing to probe; the shared rows alone
  // would read like a health claim for a customer that does not exist.
  return probed.length === 0 ? [] : [...SHARED, ...tenantRows]
}

/** The tally "n / m erreichbar": only rows that were probed and are not switched off.
 *  The shared rows are true by construction and would pad the count. */
export function countReachable(services: readonly SystemService[]): { ok: number; total: number } {
  const counted = services.filter((s) => s.plane === 'tenant' && s.status !== 'off')
  return { ok: counted.filter((s) => s.status === 'ok').length, total: counted.length }
}

/** The overall banner. A healthy claim needs a probe result for every listed service. */
export function systemHeadline(tenantActive: boolean, services: readonly SystemService[]): SystemHeadline {
  if (!tenantActive) {
    return {
      label: m['status.unknown'](),
      tone: 'warn',
      icon: 'info',
      eyebrow: m['status.noTenant'](),
      headline: m['api.noTenantResolved'](),
      sub: m['status.noTenantWasFound'](),
    }
  }
  const down = services.filter((s) => s.status === 'unreachable')
  const core = down.filter((s) => s.key === 'db' || s.key === 'keycloak')
  if (core.length > 0) {
    return {
      label: m['messages.error'](),
      tone: 'danger',
      icon: 'alert-triangle',
      eyebrow: m['status.coreServiceNotReachable'](),
      headline: m['status.coreServiceInstanceNot'](),
      sub: m['status.affectedSignDataMay']({ names: core.map((s) => s.name).join(', ') }),
    }
  }
  if (down.length > 0) {
    return {
      label: m['status.limited'](),
      tone: 'warn',
      icon: 'alert-triangle',
      eyebrow: m['status.serviceNotReachable'](),
      headline: m['status.serviceInstanceNotAnswering'](),
      sub: m['status.affectedOtherFunctionsKeep']({ names: down.map((s) => s.name).join(', ') }),
    }
  }
  return {
    label: m['status.allGood'](),
    tone: 'success',
    icon: 'check',
    eyebrow: m['status.everythingReachable'](),
    headline: m['status.allCheckedServicesReachable'](),
    sub: m['status.applicationCheckedEveryService'](),
  }
}
