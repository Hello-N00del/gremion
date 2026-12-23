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
    { segment: 'members', minRole: Role.Member, right: 'idt.members.view', rightMode: 'legacy-or-can' },
    // A committee's own page: the old gate of the `members` segment admits as before, a committee admin with no realm role is admitted
    // by the right held in THAT committee (never in another one).
    { segment: 'members/committees/[id]', right: 'idt.membership.manage', rightMode: 'legacy-or-can', unitParam: 'id' },
    // The admin pages of the members section (user management). Path-level, no minRole and no rightMode: they are new pages with
    // no old gate, decided by the right alone once the roster is in the kernel and not served before (rights/page-guard).
    { segment: 'members/roles', right: 'idt.role.manage' },
    { segment: 'members/offices', right: 'idt.role.manage' },
    { segment: 'members/invite', right: 'idt.invite.send' },
    { segment: 'members/pending', right: 'idt.invite.send' },
    // v4: the whole GREMIEN section is guest-visible (council structure is
    // transparent to any logged-in member), matching protokolle/beschluesse.
    { segment: 'committees', minRole: Role.Guest, right: 'idt.public.read' },
    { segment: 'portal', minRole: Role.CouncilAdmin, right: 'idt.portal.manage' },
    { segment: 'protokolle', minRole: Role.Guest, right: 'idt.public.read' },
    { segment: 'beschluesse', minRole: Role.Guest, right: 'idt.public.read' },
  ],
  routePrefixes: [],
  // Rail entries of the admin pages. A right and no role: rights/nav shows them to whoever holds the right, and to nobody
  // while the roster is not in the kernel.
  nav: [
    { kind: 'item', href: '/members/roles', label: 'Rollen', icon: 'key', right: 'idt.role.manage' },
    { kind: 'item', href: '/members/offices', label: 'Ämter', icon: 'shield', right: 'idt.role.manage' },
    { kind: 'item', href: '/members/invite', label: 'Einladen', icon: 'send', right: 'idt.invite.send' },
    { kind: 'item', href: '/members/pending', label: 'Offene Einladungen', icon: 'clock', right: 'idt.invite.send' },
  ],
  // What a handover takes from the minutes ('minutes:handover-section'): open action items and the resolutions
  // passed in the term. Declared here because the minutes are kernel code with no module.json.
  handover: {
    sectionTypes: ['open_action_items', 'resolutions_in_term'],
    requiredSteps: [],
    dataCategories: ['action item texts', 'assignee ids', 'resolution texts'],
    retentionProfile: 'rp-gov-protocol-record',
  },
}
