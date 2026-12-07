// src/lib/server/files/register.server.ts
// Civitas Session-A inversion A1: the files module self-registers its Nextcloud
// provisioning adapter into the runtime-registry seam, so the governance
// orchestrator never imports files internals. Loaded for its side effects by the
// generated server-init barrel (scripts/build-module-server-init.mjs).
import {
  registerProvisioningSubsystem,
  registerProtocolDocumentPort,
  registerSetupHealthProbe,
  registerErasureHook,
  registerDataProvider,
} from '$lib/server/modules/runtime-registry'
import { filesHandoverSection } from './handover-section'
import { oidcProviderIdFor } from './oidc-provider'
import { createNextcloudClient } from './nextcloud-client'
import { createNextcloudSubsystem } from './provisioning/nextcloud-subsystem'
import { currentTenantKey } from './namespace'
import { protocolDocumentPort } from './protocol-documents'
import { filesErasureHook } from './erasure'
import { registerKarenzParticipant } from '$lib/server/module-karenz/participants'
import { registerNoRetention, registerRetainedSink } from '$lib/server/module-karenz/retained/extractors'
import { filesKarenz } from './karenz'
import { filesRetainedSink } from './retained-sink'

// The Nextcloud provisioning adapter. The factory captures the files module's
// own Nextcloud client; the governance orchestrator passes the per-tenant KC-admin
// client at build time, and the user_oidc provider id is the customer's own one
// (its registry row, else NEXTCLOUD_OIDC_PROVIDER_ID: oidc-provider.ts). The factory
// runs inside the customer's tenant scope.
registerProvisioningSubsystem('nextcloud', (kc) =>
  // the customer's namespace key: the Nextcloud is shared, so its folders and groups carry it (namespace.ts)
  createNextcloudSubsystem({ nc: createNextcloudClient(), kc }, oidcProviderIdFor(), { key: currentTenantKey }),
)

// A3a-2: the protocol document port (the Nextcloud draft/publish/PDF ops the
// protocol routes drive). Registering it here means the protocol routes resolve
// these ops via getProtocolDocumentPort() and never import $lib/server/files.
registerProtocolDocumentPort(protocolDocumentPort)

// A3c S2: setup-wizard credential probe for Nextcloud (#191). The setup-health
// route iterates the registered probes instead of importing nextcloud-client, so
// it reports `credentials.nextcloud` from this module's own admin client.
registerSetupHealthProbe({
  service: 'nextcloud',
  validate: () => createNextcloudClient().validateCredentials(),
})

// TRD-196: the files module's data-subject erasure step (the Nextcloud account).
registerErasureHook(filesErasureHook)

// The handover's files section: the address of each unit's folder, no file content. Absent (files module off)
// = the files module contributes nothing to a handover.
registerDataProvider('files:handover-section', filesHandoverSection)

// Module Karenz (phase 2, Task 16): a switch-off of the files module releases only the Gremion binding
// of each org unit (never a folder or a file), and restores the same folders on a switch-on. The kernel's
// per-tenant pass drives the participant.
registerKarenzParticipant(filesKarenz)

// The files module retains no records of its own: the files themselves are never deleted. Declared
// explicitly, because a catalogue id with neither an extractor nor this declaration fails its retained
// step (and with it the final deletion) as a missing registration.
registerNoRetention('files')

// Module Karenz (phase 2, Task 16): the per-tenant, read-only folder in which the retained copies of the
// OTHER modules are published for the people who may read them (while the files module is on).
registerRetainedSink(filesRetainedSink)
