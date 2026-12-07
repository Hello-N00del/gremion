import { Role } from '$lib/auth/types'
import type { ModuleManifest } from '../types'

// Calendar is a toggleable module that owns the /calendar page segment and its
// route prefixes. Split out of core.ts (Task 0) so the calendar data plane can
// be extracted to the leaf service (feat/calendar-service-l4). toggleable:true
// allows per-tenant calendar disable; the flag defaults ON (defaultModulesConfig
// sources toggleable ids from MODULE_MANIFESTS and sets each true by default).
//
// GUARD (R33 F6): gremion-ui/src/lib/modules/migration-ownership.ts crossCuttingViolations() fails if any manifest claims this file;
// gremion-ui/scripts/fresh-init-proof.sh --module-off calendar proves the OFF fresh init in a real Postgres.
// DELIBERATELY no `migrations` key (#372): calendar_events
// (migrations/0003_calendar_schema.sql) stays KERNEL-applied. 0008_public_portal.sql
// is a cross-cutting kernel migration (attributed to no manifest, therefore
// always applied) that UNCONDITIONALLY runs
// `ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS is_public ...`, so gating
// 003 behind the calendar toggle breaks a FRESH calendar-OFF init (relation
// "calendar_events" does not exist → migration txn aborts → the stack cannot
// boot). Re-gating is pinned OFF by calendar.test.ts, module-migrations.test.ts
// and migration-ownership.test.ts.
export const calendarManifest: ModuleManifest = {
  id: 'calendar',
  order: 70,
  toggleable: true,
  // Display name: the Systemstatus catalog and the council module switch (its confirmation phrase) read it.
  status: { label: 'Kalender' },
  pages: [{ segment: 'calendar', minRole: Role.Guest }],
  routePrefixes: ['/calendar', '/api/calendar'],
  // What a handover takes from the calendar: the units' events of the next six months ('calendar:handover-section').
  handover: {
    sectionTypes: ['upcoming_events'],
    requiredSteps: [],
    dataCategories: ['event titles', 'event locations'],
    retentionProfile: 'rp-cal-module-data',
  },
}
