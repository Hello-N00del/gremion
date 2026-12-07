import { Role } from '$lib/auth/types'
import type { ModuleManifest } from '../types'
// type-only: a VALUE import of NavItem would create an init cycle
// (nav-schema → registry → manifests → nav-schema); see handover.ts.
import type { NavItem } from '$lib/components/layout/nav-schema'

// Vault (shared passwords and secure notes per org unit) is a toggleable module owning the /vault
// page segment and its /vault + /api/vault route prefixes. It is the KERNEL half of the vault
// subsystem: the data plane (ciphertext, wrapped keys, public keys, the access log) lives in the
// vault leaf service over one database per customer (@gremion/tenant-store), reached through the
// tenant-scoped service client; the browser holds every key. toggleable:true allows per-tenant
// disable. The flag defaults OFF (defaultEnabled:false): defaultModulesConfig sources toggleable ids
// from MODULE_MANIFESTS and sets each true unless told otherwise, so without it the flip would
// turn the module on for every customer. It stays off until it is enabled for a customer.
//
// No migrations/realm attribution: the vault owns no gremion-ui-side schema (its tables live in
// the leaf DB) and no Keycloak groups. Access is org-unit scoped (membership plus a key grant,
// checked at request time) at Role.Member.
export const vaultManifest: ModuleManifest = {
  id: 'vault',
  // Display name: the Systemstatus catalog reads it (never the raw id).
  status: { label: 'Tresor', note: 'Gemeinsame Zugangsdaten je Organisationseinheit.' },
  // 115: between handover (110) and vaultwarden (120) — three modules landed the
  // same day; distinct orders keep the codegen sort deterministic.
  order: 115,
  toggleable: true,
  defaultEnabled: false,
  pages: [{ segment: 'vault', minRole: Role.Member }],
  routePrefixes: ['/vault', '/api/vault'],
  // #405 (design v11): the Verwaltung rail entry (chrome.jsx NAV_GROUPS: Tresor
  // sits between Übergabe and Systemstatus). Spliced in at baseNavSchema's vault
  // anchor by composeNavSchema; the moduleId tag makes the entry vanish on a
  // vault-OFF tenant (filterNavForSession module gate) — no dead rail.
  nav: [
    { kind: 'item', href: '/vault', label: 'Tresor', icon: 'lock', role: Role.Member, moduleId: 'vault' } satisfies NavItem,
  ],
}
