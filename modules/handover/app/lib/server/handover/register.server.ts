// modules/handover/app/lib/server/handover/register.server.ts
//
// The handover module's self-registration into the runtime-registry seam, loaded for its side effects by the
// generated server-init barrel.
//
//  - It registers no data provider. Handover is the consumer of the sections the other modules contribute
//    ('<module>:handover-section'); it asks them and never answers for itself.
//  - It registers the erasure hook (./erasure.ts): a person's name in a signed handover is redacted in place and
//    the commitment stays.
//  - It declares that it retains nothing app-side (registerNoRetention, like board): the record of a handover lives
//    in the module's own database, and the platform keeps the export of that database for the time in
//    EXPORT_KEEP_DAYS (packages/provisioning/src/export-hold.ts). Without the declaration the app-side Karenz step
//    of a switch-off fails closed on every pass and day 30 can never finalize.
import { registerErasureHook } from '$lib/server/modules/runtime-registry'
import { registerNoRetention } from '$lib/server/module-karenz/retained/extractors'
import { handoverErasureHook } from './erasure'

registerErasureHook(handoverErasureHook)
registerNoRetention('handover')
