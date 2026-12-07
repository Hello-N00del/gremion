import { Role } from '$lib/auth/types'
import type { ModuleManifest } from '../types'

// The governance flagship. Always-on (toggleable:false) like core — the Gremion
// kernel IS a governance product, so these segments ship and cannot be disabled.
// Split out of the former `core` manifest during the open-core carve so `core`
// stays a minimal kernel shell (dashboard/settings/systemstatus) and the
// governance surface is an explicit, named module a vertical can reason about.
export const governanceManifest: ModuleManifest = {
  id: 'governance',
  order: 15,
  toggleable: false,
  status: {
    label: 'Gremien & Beschlüsse',
    service: 'governance.* · Postgres-Schema',
    note: 'Gremien, Mitglieder, Protokolle, Beschlüsse und das öffentliche Portal.',
  },
  processing: {
    activity: 'Gremienverwaltung und Beschlussdokumentation',
    purpose: 'Führung von Gremien, Mitgliedschaften, Protokollen und Beschlüssen sowie deren Veröffentlichung im Portal.',
    dataCategories: ['Stammdaten (Name, Funktion, Amtszeit)', 'Kontaktdaten', 'Protokoll- und Beschlussinhalte', 'Abstimmungsergebnisse'],
    dataSubjects: ['Gremienmitglieder', 'Teilnehmende von Sitzungen'],
    retention: 'Protokolle und Beschlüsse gemäß Aufbewahrungsvorgaben des Trägers; Amtsdaten bis zum Ende der Aufbewahrungsfrist.',
  },
  pages: [
    { segment: 'members', minRole: Role.Member },
    // v4: the whole GREMIEN section is guest-visible (council structure is
    // transparent to any logged-in member), matching protokolle/beschluesse.
    { segment: 'committees', minRole: Role.Guest },
    { segment: 'portal', minRole: Role.CouncilAdmin },
    { segment: 'protokolle', minRole: Role.Guest },
    { segment: 'beschluesse', minRole: Role.Guest },
  ],
  routePrefixes: [],
  // What a handover takes from the minutes ('minutes:handover-section'): open action items and the resolutions
  // passed in the term. Declared here because the minutes are kernel code with no module.json.
  handover: {
    sectionTypes: ['open_action_items', 'resolutions_in_term'],
    requiredSteps: [],
    dataCategories: ['action item texts', 'assignee ids', 'resolution texts'],
    retentionProfile: 'rp-gov-protocol-record',
  },
}
