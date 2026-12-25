// @gremion/service-auth: the customer check of a signed-in request that came
// through the proxy (the EDGE / BFF path), the same for every service behind it.
//
//   1. x-proxy-trust constant-time equals the proxy secret, else 403 -- before
//      any registry read (Q8; with no secret or platform domain nothing is
//      served: 503);
//   2. X-Forwarded-Host normalises (tenancy-core, the ONE normaliser) and Host
//      names the same host, else 404, no registry read (TASK-041 Q2; RFC 7239
//      s8.1); a reserved platform name is 404, no registry read;
//   3. exactly ONE lookup of the WHOLE host in the control registry (Q1; TRD-082
//      pinned exemption 1): none -> 404 unbound; provisioning, deleting,
//      deleted -> 404 inactive; suspended -> 503, no data; the control DB down
//      -> 503, nothing cached (Q9 caches nothing at all);
//   4. a Bearer access token of THAT customer's realm (Q7), else 401; an
//      identity provider that cannot be reached is 503.
//
// What the service does with the customer after that (its database, its own
// rules) is the service's. Every 404 on the host path emits ONE
// tenant.host.rejected event (TRD-076) through the bounded emitter; a 503 never
// does. Problem bodies name no customer, no host and no file (details go to the
// log).
import { createHash, timingSafeEqual } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { errors } from 'jose'
import { sendProblem } from '@gremion/fastify-service-template'
import { isReservedPlatformHost, normaliseHost, type HostRejectReason } from '@gremion/tenancy-core'
import type { TenancyStore, TenantRow, TokenVerifier } from './types.ts'

export const PROBLEM = {
  forbidden: 'urn:gremion:problem:forbidden',
  unauthorized: 'urn:gremion:problem:unauthorized',
  notFound: 'urn:gremion:problem:not-found',
  customerUnavailable: 'urn:gremion:problem:customer-unavailable',
  registryUnavailable: 'urn:gremion:problem:registry-unavailable',
  identityUnavailable: 'urn:gremion:problem:identity-unavailable',
  notConfigured: 'urn:gremion:problem:not-configured',
} as const

/** Retry-After of a suspended customer and of a registry outage. */
export const RETRY_AFTER_SUSPENDED = 30
export const RETRY_AFTER_REGISTRY = 5

/**
 * A verifier failure that says the TOKEN is bad (-> 401). Everything else
 * (JWKS timeout, fetch/network error, unknown throw) is an identity-provider
 * outage (-> 503, fail closed): the caller should retry, not re-authenticate.
 */
export function isTokenRefusal(err: unknown): boolean {
  return (
    err instanceof errors.JWTExpired ||
    err instanceof errors.JWTClaimValidationFailed ||
    err instanceof errors.JWSSignatureVerificationFailed ||
    err instanceof errors.JWSInvalid ||
    err instanceof errors.JWTInvalid ||
    err instanceof errors.JOSEAlgNotAllowed ||
    err instanceof errors.JWKSNoMatchingKey
  )
}

/** Constant-time comparison of two secrets of any length (hash first, so lengths never leak). */
export function constantTimeEqual(supplied: string, expected: string): boolean {
  const a = createHash('sha256').update(supplied, 'utf8').digest()
  const b = createHash('sha256').update(expected, 'utf8').digest()
  return timingSafeEqual(a, b) && supplied.length === expected.length
}

/** A request header that has exactly one value; undefined when absent or repeated. */
export function singleHeader(request: FastifyRequest, name: string): string | undefined {
  const v = request.headers[name]
  if (Array.isArray(v)) return v.length === 1 ? v[0] : undefined
  return v
}

export function forbidden(reply: FastifyReply, detail: string): FastifyReply {
  return sendProblem(reply, { type: PROBLEM.forbidden, title: 'Forbidden', status: 403, detail })
}

export function unauthorized(reply: FastifyReply, detail: string): FastifyReply {
  reply.header('www-authenticate', 'Bearer')
  return sendProblem(reply, { type: PROBLEM.unauthorized, title: 'Unauthorized', status: 401, detail })
}

export function notFound(reply: FastifyReply): FastifyReply {
  return sendProblem(reply, { type: PROBLEM.notFound, title: 'Not Found', status: 404, detail: 'No customer is served at this address.' })
}

export function unavailable(reply: FastifyReply, type: string, retryAfterSeconds: number, detail: string): FastifyReply {
  reply.header('retry-after', String(retryAfterSeconds)).header('cache-control', 'no-store')
  return sendProblem(reply, { type, title: 'Service Unavailable', status: 503, detail })
}

/** The status table of a customer row: null = served, else the refusal already sent. */
export function statusRefusal(reply: FastifyReply, tenant: TenantRow, onInactive: () => FastifyReply): FastifyReply | null {
  if (tenant.status === 'active') return null
  if (tenant.status === 'suspended') {
    return unavailable(reply, PROBLEM.customerUnavailable, RETRY_AFTER_SUSPENDED, 'This customer is suspended.')
  }
  // provisioning, deleting, deleted: not served, indistinguishable from unbound
  return onInactive()
}

/** What the check needs from the service. */
export interface EdgeCheckDeps {
  /** Q8: required for every request; unset = nothing is served (503). */
  proxySecret: string | undefined
  /** PLATFORM_DOMAIN: the reserved platform names never resolve. */
  platformDomain: string | undefined
  tenancy: Pick<TenancyStore, 'lookupHost'>
  tokens: TokenVerifier
  /** The bounded tenant.host.rejected emitter (TRD-076). */
  hostRejection: (reason: HostRejectReason, host: string | null | undefined) => void
  log: {
    warn(msg: string, fields?: Record<string, unknown>): void
    error(msg: string, fields?: Record<string, unknown>): void
  }
}

/** Accepted: the customer and the token's claims, nothing sent. Refused: the refusal has been sent. */
export type EdgeCheck = { ok: true; tenant: TenantRow; claims: Record<string, unknown> } | { ok: false; reply: FastifyReply }

const refusal = (reply: FastifyReply): EdgeCheck => ({ ok: false, reply })

/** Steps 1 to 4 above. `serviceName` starts every log line. */
export async function checkEdgeRequest(request: FastifyRequest, reply: FastifyReply, deps: EdgeCheckDeps, serviceName: string): Promise<EdgeCheck> {
  const rejectHost = (reason: HostRejectReason, host: string | null | undefined): FastifyReply => {
    // Decide first, then the event, then answer; the emitter never throws.
    try {
      deps.hostRejection(reason, host ?? '')
    } catch {
      // a logging failure never turns a 404 into a 500
    }
    return notFound(reply)
  }

  if (!deps.proxySecret || !deps.platformDomain) {
    return refusal(unavailable(reply, PROBLEM.notConfigured, RETRY_AFTER_REGISTRY, 'The kernel API is not configured.'))
  }
  const trust = singleHeader(request, 'x-proxy-trust')
  if (!trust || !constantTimeEqual(trust, deps.proxySecret)) return refusal(forbidden(reply, 'The request did not come through the proxy.'))

  const rawForwarded = singleHeader(request, 'x-forwarded-host')
  const host = normaliseHost(rawForwarded)
  if (!host) return refusal(rejectHost('unparseable', rawForwarded))
  if (normaliseHost(singleHeader(request, 'host')) !== host) return refusal(rejectHost('forged', host))
  if (isReservedPlatformHost(host, deps.platformDomain)) return refusal(rejectHost('unbound', host))

  let tenant: TenantRow | null
  try {
    tenant = await deps.tenancy.lookupHost(host)
  } catch (err) {
    deps.log.error(`${serviceName}: control registry lookup failed`, { host, err: (err as Error).message })
    return refusal(unavailable(reply, PROBLEM.registryUnavailable, RETRY_AFTER_REGISTRY, 'The customer registry is unavailable.'))
  }
  if (!tenant) return refusal(rejectHost('unbound', host))
  const refused = statusRefusal(reply, tenant, () => rejectHost('inactive', host))
  if (refused) return refusal(refused)

  const auth = singleHeader(request, 'authorization')
  const m = auth ? /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(auth) : null
  if (!m) return refusal(unauthorized(reply, 'A bearer access token of this customer is required.'))
  let claims: Record<string, unknown>
  try {
    claims = await deps.tokens.verify(m[1]!, tenant)
  } catch (err) {
    const errorClass = err instanceof Error ? err.constructor.name : typeof err
    if (!isTokenRefusal(err)) {
      deps.log.error(`${serviceName}: identity provider unavailable`, { customerId: tenant.customerId, errorClass, err: err instanceof Error ? err.message : String(err) })
      return refusal(unavailable(reply, PROBLEM.identityUnavailable, RETRY_AFTER_REGISTRY, 'The identity provider of this customer is unavailable.'))
    }
    deps.log.warn(`${serviceName}: token refused`, { customerId: tenant.customerId, errorClass, err: (err as Error).message })
    return refusal(unauthorized(reply, 'The access token is not valid for this customer.'))
  }
  return { ok: true, tenant, claims }
}
