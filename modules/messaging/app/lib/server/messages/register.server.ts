// src/lib/server/messages/register.server.ts
// Civitas Session-A inversion A1/A3a: the messages module self-registers its
// server-side contributions into the runtime-registry seam, so the kernel
// (tenant/registry.ts evict path + governance orchestrator + the shell layout
// load's unread badge) never imports messages internals. Loaded for its side
// effects by the generated server-init barrel (scripts/build-module-server-init.mjs).
import {
  registerTenantEvictHook,
  registerProvisioningSubsystem,
  registerDataProvider,
  registerSetupHealthProbe,
  registerErasureHook,
  registerServerInitHook,
} from '$lib/server/modules/runtime-registry'
import { forEachActiveTenant } from '$lib/server/tenant/worker-fleet'
import { runPollActions } from './poll-actions/worker'
import { registerKarenzParticipant } from '$lib/server/module-karenz/participants'
import { registerNoRetention } from '$lib/server/module-karenz/retained/extractors'
import { serviceEnv } from '$lib/server/env/service-env'
import { getTenant } from '$lib/server/tenant/context'
import { evictMatrixClient } from './matrix-client'
import { getMatrixClient } from './matrix-client'
import { evictSynapseAdmin } from './synapse-admin'
import { getSynapseAdmin } from './synapse-admin'
import { evictLivekitSettings } from './livekit-client'
import { evictServiceMatrixTokenCache } from './backend/service-client'
import { evictSenderNameResolver } from './sender-names'
import { createMatrixSubsystem } from './provisioning/matrix-subsystem'
import { matrixIdentityMode } from './matrix-namespace'
import { messagingErasureHook } from './erasure'
import { messagingKarenz } from './karenz'
import { isRoomArchived } from './admin/room-admin'
import { beginUnreadRead, getCachedUnread, setCachedUnread } from './unread-cache'

// Per-tenant runtime handles the messages module caches. The tenant registry's
// evictTenantRuntime runs these on the suspend/delete lifecycle seam.
registerTenantEvictHook(evictMatrixClient)
registerTenantEvictHook(evictSynapseAdmin)
registerTenantEvictHook(evictLivekitSettings)
// #389: the service-mode (MESSAGES_BACKEND=service) Matrix token cache — a no-op
// in inprocess mode (cache empty), evicted here for parity with evictMatrixClient.
registerTenantEvictHook(evictServiceMatrixTokenCache)
// The sender-name resolver holds the tenant's Keycloak admin client; drop it with that client.
registerTenantEvictHook(evictSenderNameResolver)

// The Matrix provisioning adapter. The factory captures the messages module's
// own Matrix/Synapse clients and per-tenant server name; the governance
// orchestrator passes the per-tenant KC-admin client at build time.
registerProvisioningSubsystem('matrix', (kc) =>
  createMatrixSubsystem(
    { matrix: getMatrixClient(), synapse: getSynapseAdmin(), kc, isRoomArchived },
    serviceEnv('SYNAPSE_SERVER_NAME') ?? 'localhost',
    // MATRIX_IDENTITY=namespaced: this customer's slug and id; legacy passes nothing (and reads no tenant).
    matrixIdentityMode() === 'namespaced' ? { slug: getTenant().slug, tenantId: getTenant().id } : undefined,
  ),
)

// Shell unread badge (was loadUnread in +layout.server): a single short `/sync`
// against Synapse, summing each room's notification_count. We reuse the Keycloak
// access token already on locals (G-006) to mint a cached Matrix token
// (matrix-client caches per user, so repeated navigations don't re-login). Caps
// the sync at 4 s so a slow homeserver can't stall a page navigation; degrades to
// 0 on any Matrix/auth error so a homeserver hiccup never blocks the shell.
function totalUnread(sync: { rooms: { unreadCount?: number }[] }): number {
  return sync.rooms.reduce((sum, r) => sum + (r.unreadCount ?? 0), 0)
}

registerDataProvider('messages:unread-count', async (accessToken) => {
  if (!accessToken) return 0
  // Short per-user cache (unread-cache.ts): a click right after a render does not wait for
  // another /sync. A failure below is returned as 0 and never stored; neither is a sync whose
  // /notifications read failed (its zeros are a fallback), nor one that a mark-as-read overtook.
  const cached = getCachedUnread(accessToken)
  if (cached !== null) return cached
  const began = beginUnreadRead()
  try {
    const mc = getMatrixClient()
    const matrixToken = await mc.getMatrixToken(accessToken)
    // An initial /sync (no `since`) returns the current state snapshot without
    // long-polling, but we cap it anyway so a slow homeserver can never stall a
    // page navigation — the badge degrades to 0 rather than hanging the shell.
    // The cache is filled from the sync itself, not from the race winner: a sync that is slower
    // than the cap still answers later, and that answer spares the next page another full /sync
    // (storing only from the winner would leave every navigation waiting the full cap again).
    const syncing = mc.sync(matrixToken).then((s) => {
      if (!s.countsDegraded) setCachedUnread(accessToken, totalUnread(s), began)
      return s
    })
    const sync = await Promise.race([
      syncing,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('matrix sync timeout')), 4000),
      ),
    ])
    return totalUnread(sync)
  } catch {
    return 0
  }
})

// D11 notification popover chat rows: the rooms with unread messages (display
// name + count + last activity), from the same capped short /sync the
// unread-count badge uses (sync() folds in the per-room unread *message* counts,
// so the rows are read fresh; the badge total may be up to UNREAD_CACHE_TTL_MS older). Room display names come
// from each room's m.room.name state, read through the SAME tenant-keyed client
// that minted the token (mc.getRoomName) — never a hand-built default-env URL,
// which would transmit a non-default tenant's per-user Matrix token to the
// DEFAULT tenant's homeserver (design v11 review). Degrades to [] on any
// Matrix/auth error so a homeserver hiccup never breaks the popover.
registerDataProvider('messages:unread-rooms', async (accessToken) => {
  if (!accessToken) return []
  try {
    const mc = getMatrixClient()
    const matrixToken = await mc.getMatrixToken(accessToken)
    const sync = await Promise.race([
      mc.sync(matrixToken),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('matrix sync timeout')), 4000),
      ),
    ])
    const unreadRooms = sync.rooms.filter((r) => (r.unreadCount ?? 0) > 0).slice(0, 10)
    return await Promise.all(
      unreadRooms.map(async (r) => {
        // getRoomName degrades to null on any error — keep the room id then.
        const name = (await mc.getRoomName(matrixToken, r.roomId)) ?? r.roomId
        const lastTs = r.events.reduce((max, e) => Math.max(max, e.ts), 0)
        return {
          roomId: r.roomId,
          name,
          unread: r.unreadCount ?? 0,
          lastTs: lastTs > 0 ? lastTs : null,
        }
      }),
    )
  } catch {
    return []
  }
})

// A3c S2: setup-wizard credential probe for Synapse (#191). The setup-health
// route iterates the registered probes instead of importing synapse-admin, so it
// reports `credentials.synapse` from this module's own admin client.
registerSetupHealthProbe({
  service: 'synapse',
  validate: () => getSynapseAdmin().validateCredentials(),
})

// Polls with an action (poll-actions/worker.ts): every minute, for every active customer, the first run a
// minute after boot. For a customer without a due row a run is one query.
const POLL_ACTION_INTERVAL_MS = 60_000
registerServerInitHook(() => {
  const tick = () => forEachActiveTenant('poll-actions', () => runPollActions())
  // .unref() so the timer never pins the process on shutdown.
  setInterval(tick, POLL_ACTION_INTERVAL_MS).unref()
})

// TRD-196: the messaging module's data-subject erasure step (the Matrix account,
// via the Synapse admin API).
registerErasureHook(messagingErasureHook)

// Module Karenz (phase 2, Task 15): archive the chat rooms at switch-off, unarchive them on
// restore, delete them on the final day (meeting-linked rooms excepted). The kernel's per-tenant
// pass drives the participant; a module switch-off that has no participant would leave the rooms
// writable.
registerKarenzParticipant(messagingKarenz)

// The rooms are the participant's job (RC-MSG-ROOM: archived at switch-off, deleted on day 30); the module
// keeps no sealed records of its own. Without this declaration the retained step fails closed on every pass
// and the rooms are never deleted.
registerNoRetention('messaging')
