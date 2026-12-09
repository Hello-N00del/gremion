// modules/handover/app/lib/server/handover/register.server.ts
//
// The handover module's self-registration into the runtime-registry seam, loaded for its side effects by the
// generated server-init barrel.
//
//  - It registers no data provider. Handover is the consumer of the sections the other modules contribute
//    ('<module>:handover-section'); it asks them and never answers for itself.
//  - It registers the erasure hook (./erasure.ts): a person's name in a signed handover is redacted in place and
//    the commitment stays.
//  - It declares NO retention (no registerNoRetention, no extractor), so the app-side Karenz step of a disable
//    keeps failing closed. The platform keeps the export of the module for the time in EXPORT_KEEP_DAYS
//    (packages/provisioning/src/export-hold.ts). modules/handover/app is listed as an exception in
//    module-karenz/retention-declared.test.ts, which fails when this file gains a declaration unnoticed.
import { registerErasureHook } from '$lib/server/modules/runtime-registry'
import { handoverErasureHook } from './erasure'

registerErasureHook(handoverErasureHook)
