// services/kernel-api/src/tenancy/hook.ts — the ONE tenancy gate, an
// onRequest hook in front of every spec operation but getHealth (the route
// sweep test proves it covers every route the template registers, C18).
//
// Two ways in, and nothing else:
//
//   EDGE / BFF path (a request carrying no x-gremion-module):
//     1-4. proxy proof, host, customer, token: checkEdgeRequest of
//        @gremion/service-auth (packages/service-auth/src/edge.ts states each
//        step; one copy for every service behind the proxy);
//     5. the customer's kernel database is at the kernel-api manifest, else
//        503 for THIS customer only (B21; the gate caches nothing, A3).
//
//   MODULE CALLER path (Q8, gremion-ui leaf-trust's four clauses, B8):
//     1. the operation is on MODULE_CALLER_OPERATIONS (exact operationIds),
//        else 403;
//     2. x-internal-auth constant-time equals that module's own
//        KERNEL_API_MODULE_SECRET_<ID> (unset = no trust), else 401;
//     3. x-tenant-id is a canonical UUIDv7, else 401;
//     4. the module is enabled for that customer, else 403;
//     then the same status table and gate as above. No host is involved.
//
// Every 404 on the host path emits ONE tenant.host.rejected event (TRD-076)
// through the bounded emitter; a 503 never does. Problem bodies name no
// customer, no host and no file (details go to the log).
import type { FastifyReply, FastifyRequest } from 'fastify'
import {
  checkEdgeRequest,
  constantTimeEqual,
  forbidden,
  notFound,
  PROBLEM,
  RETRY_AFTER_REGISTRY,
  singleHeader,
  statusRefusal,
  unauthorized,
  unavailable,
} from '@gremion/service-auth'
import type { KernelApiDeps, TenantRow } from '../app/deps.ts'
import { setContext } from './context.ts'

export { constantTimeEqual, isTokenRefusal, PROBLEM, RETRY_AFTER_REGISTRY, RETRY_AFTER_SUSPENDED } from '@gremion/service-auth'

/** The operations a module caller may call (clause 1): exact operationIds, never a prefix. */
export const MODULE_CALLER_OPERATIONS: ReadonlySet<string> = new Set(['decideAuthz', 'getTenancySelf', 'listEnabledModules'])

/** RFC 9562 UUIDv7, canonical lower case (the control registry's customer id). */
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export interface TenancyHookOptions {
  /**
   * The spec operationId of the matched route; null when NO route matched
   * (the 404 handler answers). A matched route with no operation must throw
   * (fail closed: 500), never return null.
   */
  operationOf(request: FastifyRequest): string | null
  /** Operations served with no tenant (getHealth). */
  exempt: ReadonlySet<string>
}

export function createTenancyHook(deps: KernelApiDeps, opts: TenancyHookOptions) {
  /** The last step of both paths: is this customer's kernel database served? */
  const gate = async (reply: FastifyReply, tenant: TenantRow): Promise<FastifyReply | null> => {
    let verdict
    try {
      verdict = await deps.gate.check(tenant)
    } catch (err) {
      deps.log.error('kernel-api: schema gate failed', { customerId: tenant.customerId, err: (err as Error).message })
      verdict = { ok: false as const, reason: 'unavailable' as const, retryAfterSeconds: RETRY_AFTER_REGISTRY }
    }
    if (verdict.ok) return null
    deps.log.warn('kernel-api: customer database not served', { customerId: tenant.customerId, reason: verdict.reason })
    return unavailable(reply, PROBLEM.customerUnavailable, verdict.retryAfterSeconds, 'This customer is temporarily unavailable.')
  }

  const modulePath = async (request: FastifyRequest, reply: FastifyReply, operationId: string, moduleKey: string): Promise<FastifyReply | void> => {
    if (!MODULE_CALLER_OPERATIONS.has(operationId)) return forbidden(reply, 'A module may not call this operation.')
    const expected = deps.moduleSecrets.get(moduleKey)
    const supplied = singleHeader(request, 'x-internal-auth')
    if (!expected || !supplied || !constantTimeEqual(supplied, expected)) return unauthorized(reply, 'The module credential is missing or wrong.')
    const tenantId = singleHeader(request, 'x-tenant-id')
    if (!tenantId || !UUID_V7.test(tenantId)) return unauthorized(reply, 'x-tenant-id is not a customer id.')
    let tenant: TenantRow | null
    try {
      tenant = await deps.tenancy.lookupId(tenantId)
    } catch (err) {
      deps.log.error('kernel-api: control registry lookup failed', { err: (err as Error).message })
      return unavailable(reply, PROBLEM.registryUnavailable, RETRY_AFTER_REGISTRY, 'The customer registry is unavailable.')
    }
    if (!tenant) return notFound(reply)
    const refused = statusRefusal(reply, tenant, () => notFound(reply))
    if (refused) return refused
    let enabled: boolean
    try {
      enabled = await deps.registry.isEnabled(tenant.customerId, moduleKey)
    } catch (err) {
      deps.log.error('kernel-api: module registry lookup failed', { err: (err as Error).message })
      return unavailable(reply, PROBLEM.registryUnavailable, RETRY_AFTER_REGISTRY, 'The module registry is unavailable.')
    }
    if (!enabled) return forbidden(reply, 'This module is not enabled for this customer.')
    const closed = await gate(reply, tenant)
    if (closed) return closed
    setContext(request, { tenant, caller: { kind: 'module', moduleKey } })
  }

  const edgePath = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> => {
    const checked = await checkEdgeRequest(request, reply, deps, 'kernel-api')
    if (!checked.ok) return checked.reply
    const { tenant, claims } = checked
    const closed = await gate(reply, tenant)
    if (closed) return closed
    setContext(request, { tenant, caller: { kind: 'user', claims } })
  }

  return async function tenancyHook(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> {
    const operationId = opts.operationOf(request)
    // No route matched (the 404 handler answers it) or an exempt one: no tenant.
    if (operationId === null || opts.exempt.has(operationId)) return
    const moduleKey = singleHeader(request, 'x-gremion-module')
    if (moduleKey !== undefined) return modulePath(request, reply, operationId, moduleKey)
    return edgePath(request, reply)
  }
}
