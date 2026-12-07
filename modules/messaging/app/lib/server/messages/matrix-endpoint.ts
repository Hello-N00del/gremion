import { serviceEnv } from '$lib/server/env/service-env'
import { getTenant } from '$lib/server/tenant/context'

/**
 * The Matrix base URL for the CURRENT tenant, without a trailing slash: the tenant's own
 * `services.matrixUrl` first, then the deployment-wide `serviceEnv('MATRIX_URL')`, then the in-network
 * default. This is the one resolution every route and helper that talks to the homeserver shares, so a
 * per-user Matrix token is only ever sent to the homeserver the tenant's own configuration names.
 * Fail-closed: outside a runWithTenant scope getTenant() throws.
 */
export function matrixBaseUrl(): string {
  const svc = getTenant().services
  return (svc?.matrixUrl ?? serviceEnv('MATRIX_URL') ?? 'http://matrix:8008').replace(/\/$/, '')
}

/**
 * The Matrix server name (the part after the colon in a Matrix user id) for the CURRENT tenant: the tenant's
 * own `services.synapseServerName` first, then the deployment-wide `serviceEnv('SYNAPSE_SERVER_NAME')`, then
 * 'localhost'. Same field-by-field order as `getSynapseAdmin()`.
 */
export function matrixServerName(): string {
  const svc = getTenant().services
  return svc?.synapseServerName ?? serviceEnv('SYNAPSE_SERVER_NAME') ?? 'localhost'
}
