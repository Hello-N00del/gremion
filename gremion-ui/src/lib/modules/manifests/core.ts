import { Role } from '$lib/auth/types'
import type { ModuleManifest } from '../types'

// Always-on segments that are not owned by a toggleable feature module.
export const coreManifest: ModuleManifest = {
  id: 'core',
  order: 10,
  toggleable: false,
  status: {
    label: 'Kern',
    service: 'Dashboard · Einstellungen · Systemstatus',
    note: 'Die Grundflächen jeder Instanz. Nicht abwählbar.',
  },
  processing: {
    activity: 'Betrieb der Plattform (Anmeldung, Einstellungen, Protokollierung)',
    purpose: 'Authentifizierung, Berechtigungsverwaltung, Betriebssicherheit und Nachvollziehbarkeit von Änderungen.',
    dataCategories: ['Kontodaten (Name, E-Mail, Rollen)', 'Zugriffs- und Sicherheitsprotokolle (pseudonymisiert)', 'Auditprotokoll'],
    dataSubjects: ['Nutzende der Plattform'],
    retention: 'Protokolle gemäß Löschkonzept (höchstens 30 Tage); Kontodaten bis zum Ende der Mitgliedschaft.',
  },
  // Platform-wide Keycloak group literals owned by the always-on core, not by any
  // toggleable feature module. PLATFORM_GROUPS ($lib/auth/capabilities) sources
  // admin/it-admin from here so the auth slice has no feature-module dependency.
  // These two ids are DUPLICATED in financeManifest.groups (the finance manifest
  // lists every group its capability map references, platform ones included); the
  // values are byte-identical and pinned by capabilities.test.ts + registry.test.ts.
  groups: { admin: 'admin', itAdmin: 'it-admin' },
  pages: [
    { segment: 'dashboard', minRole: Role.Guest, right: 'idt.public.read' },
    // The "Modul nicht aktiv" notice a disabled module's page request is answered with (hooks.server.ts ->
    // module-off-response.ts). Static, discloses nothing about the module beyond its display name.
    { segment: 'module-off', minRole: Role.Guest, right: 'idt.public.read' },
    // #167: /settings is reachable by every signed-in member (Konto sections);
    // the Verwaltung/System sections are gated INSIDE the page by isITAdmin and
    // each /api/settings* endpoint keeps its own it-admin gate. hooks.server.ts
    // gates the whole /settings/* subtree on this single `settings` segment.
    { segment: 'settings', minRole: Role.Member, right: 'idt.profile.edit' },
    // #264 (HANDOVER-v8 Part C): the provisioning-convergence Systemstatus page
    // (shared control-plane vs silo data-plane + active-module catalog). Read-only
    // surface gated to it-admin; retry/repair actions gate further inside the page.
    { segment: 'systemstatus', minRole: Role.ITAdmin, right: 'idt.system.read' },
  ],
  routePrefixes: [],
}
