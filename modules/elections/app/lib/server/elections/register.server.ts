// src/lib/server/elections/register.server.ts
// Civitas Session-A inversion A1: the elections module self-registers its
// per-tenant Helios session evictor into the runtime-registry seam, so the
// tenant registry never imports elections internals (this removes the
// no-deep-import-into-elections allow entry that named tenant/registry.ts).
// Loaded for its side effects by the generated server-init barrel.
//
// Module Karenz (phase 2, Task 14): the same seam carries the elections participant (pause and restore
// the Helios elections), its sealed election results and, while Helios offers no pause, the switch-off
// guard that keeps a running election from being left behind.
import { registerDataProvider, registerErasureHook, registerTenantEvictHook } from '$lib/server/modules/runtime-registry'
import { registerKarenzParticipant } from '$lib/server/module-karenz/participants'
import { registerRetentionExtractor } from '$lib/server/module-karenz/retained/extractors'
import { registerSwitchOffGuard } from '$lib/server/module-switch/guards'
import { ElectionDb } from './election-db'
import { electionsErasureHook } from './erasure'
import { evictHeliosSession } from './helios-client'
import { electionResultsExtractor, electionsKarenz, electionsPausePort, electionsSwitchOffGuard } from './karenz'

// The per-tenant Helios session the elections module caches. The tenant
// registry's evictTenantRuntime runs this on the suspend/delete lifecycle seam.
registerTenantEvictHook(evictHeliosSession)

// TRD-196: the elections module's data-subject erasure step.
registerErasureHook(electionsErasureHook)

// The committee API asks which unit a Helios election belongs to before an office assignment may name it as its basis.
registerDataProvider('elections:org-unit-of-election', async (heliosUuid) => (await ElectionDb.findByHeliosUuid(heliosUuid))?.org_unit_id ?? null)

registerKarenzParticipant(electionsKarenz)
registerRetentionExtractor(electionResultsExtractor)
// With no way to pause Helios (the declared mode is `unsupported`, or `extend` without an implementation behind it),
// a running election must keep the module on (Open Decision 11).
if (!electionsPausePort.canPause) registerSwitchOffGuard('elections', electionsSwitchOffGuard)
