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
