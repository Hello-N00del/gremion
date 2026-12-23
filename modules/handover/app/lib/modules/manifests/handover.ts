import { Role } from '$lib/auth/types'
import type { ModuleManifest } from '../types'
// type-only: a VALUE import of NavItem would create an init cycle (nav-schema -> registry -> manifests ->
// nav-schema); see manifests/votes.ts.
import type { NavItem } from '$lib/components/layout/nav-schema'

// Handover (the transfer of an office to its successor: tracks, the handover event, the sealed snapshot) is a
// toggleable module that owns the /handover page segment and its route prefixes. Its data lives in the handover
// leaf (modules/handover, one database per customer); this app half holds the screens and the orchestration.
//
// defaultEnabled:false: a customer starts without it. It is not selectable when a customer is created
// (the create form lists it as not proven) and a council cannot switch it; the operator enables it for a
// customer afterwards, and the module-switch reconciler then sets config.modules.handover (it follows the
// platform, see PLATFORM_FOLLOWED_CATALOGUE_IDS in lib/modules/catalogue-map.ts). While it is off every
// /handover page and /api/handover route answers as for any disabled module, and no other module notices:
// the contributing modules register their section providers regardless, and handover only asks them.
//
// No schema file is attributed here: the leaf applies its own migrations (modules/handover/migrations).
export const handoverManifest: ModuleManifest = {
  id: 'handover',
  // Display name: the Systemstatus catalogue and the module switch read it (text of the page comes from the
  // catalogue by module id, see lib/modules/module-text.ts).
  status: { label: 'Übergabe' },
  order: 110,
  toggleable: true,
  defaultEnabled: false,
  pages: [{ segment: 'handover', minRole: Role.Member, right: 'handover.use' }],
  routePrefixes: ['/handover', '/api/handover'],
  // The rail entry sits in the Gremien section, woven in at its anchor by composeNavSchema; moduleId hides it
  // while the module is off.
  nav: [{ kind: 'item', href: '/handover', label: 'Übergabe', icon: 'sitemap', role: Role.Member, moduleId: 'handover' } satisfies NavItem],
}
