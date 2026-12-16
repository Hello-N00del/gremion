// services/kernel-api/src/handlers/write.ts -- the one wrapper of the HTTP writes of a signed-in PERSON (bodies and roster tags).
//
// A write runs as the active person the verified token subject belongs to, through the identity domain service, whose authorizer is
// asked before anything is written (the PDP in the served app; default deny otherwise). The wrapper maps what the domain refuses to
// problem+json with a STABLE type, never to a 5xx:
//   GrantError   its own code and status (self_grant, unit_scope, admin_reach, basis_required, same_day_restart, seat_bundle_invalid,
//                unit_member_role_invalid, statute_bound_refused, last_council_admin, role_owner_scope, insufficient_user_authentication, ...);
//   BodiesError  FORBIDDEN 403, NOT_FOUND 404, CONFLICT 409, a voting flag the kind refuses 422 voting_not_allowed, anything else INVALID 400;
//   anything else the store being unreachable (503) or a fault in this process (500, the cause goes to the log only).
import type { OperationHandler } from '@gremion/fastify-service-template'
import { sendProblem } from '@gremion/fastify-service-template'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { KernelApiDeps } from '../app/deps.ts'
import { GrantError } from '../authz/errors.ts'
import { isAvailabilityError, problem } from '../authz/http.ts'
import type { EnabledModules } from '../authz/pdp.ts'
import { AuthzInputError } from '../authz/tx.ts'
import { BodiesError } from '../bodies/errors.ts'
import { bodiesReads, type ReadCtx } from '../bodies/read.ts'
import { createBodiesService, type BodiesService, type OpCtx } from '../bodies/service.ts'
import { getContext } from '../tenancy/context.ts'
import { PROBLEM, RETRY_AFTER_REGISTRY } from '../tenancy/hook.ts'

export type WriteDeps = Pick<KernelApiDeps, 'tenantDb' | 'log' | 'authorizer' | 'registry'>

/** 403 whose type says WHY: the token is valid but belongs to no active person of this customer (a client may treat it as "no record"). */
export const NO_PERSON = 'urn:gremion:problem:no-person'
export const noPerson = (reply: FastifyReply) => sendProblem(reply, { type: NO_PERSON, title: 'Forbidden', status: 403, detail: 'The token belongs to no active person of this customer.' })
export const forbidden = (reply: FastifyReply, detail: string) => sendProblem(reply, { type: PROBLEM.forbidden, title: 'Forbidden', status: 403, detail })

/** The verified subject of a signed-in user, or null (a module caller has none). */
export function subjectOf(request: FastifyRequest): string | null {
  const { caller } = getContext(request)
  if (caller.kind !== 'user') return null
  const sub = caller.claims.sub
  return typeof sub === 'string' && sub.length > 0 && sub.length <= 255 ? sub : null
}

/** What a refusal of the domain is on the wire. */
export function writeProblem(deps: Pick<WriteDeps, 'log'>, request: FastifyRequest, reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof GrantError) return problem(reply, err.code, err.status, err.message)
  if (err instanceof AuthzInputError) return problem(reply, 'bad-request', 400, err.message)
  if (err instanceof BodiesError) {
    if (err.code === 'FORBIDDEN') return forbidden(reply, 'This is not permitted for this caller.')
    if (err.code === 'NOT_FOUND') return sendProblem(reply, { type: PROBLEM.notFound, title: 'Not Found', status: 404, detail: 'No such record for this customer.' })
    if (err.code === 'CONFLICT') return sendProblem(reply, { type: 'urn:gremion:problem:conflict', title: 'Conflict', status: 409, detail: 'The write conflicts with the current state.' })
    if (err.constraint === 'membership_voting_check') return problem(reply, 'voting_not_allowed', 422, 'A non-voting helper has no vote: give the vote and the standing together.')
    return sendProblem(reply, { type: 'urn:gremion:problem:validation-failed', title: 'Bad Request', status: 400, detail: 'The write is not accepted.' })
  }
  let customerId: string | null = null
  try {
    customerId = getContext(request).tenant.customerId
  } catch {
    // no resolved context: the log line says so with a null customer
  }
  const e = (err ?? {}) as { message?: unknown; code?: unknown; constraint_name?: unknown }
  const unavailable = isAvailabilityError(err)
  deps.log.error(unavailable ? 'kernel-api: identity store unavailable' : 'kernel-api: identity write failed', {
    customerId,
    err: typeof e.message === 'string' ? e.message : String(err),
    code: typeof e.code === 'string' ? e.code : null,
    constraint_name: typeof e.constraint_name === 'string' ? e.constraint_name : null,
  })
  if (!unavailable) return problem(reply, 'internal', 500, 'The request could not be completed.')
  reply.header('retry-after', String(RETRY_AFTER_REGISTRY)).header('cache-control', 'no-store')
  return sendProblem(reply, { type: PROBLEM.customerUnavailable, title: 'Service Unavailable', status: 503, detail: 'This customer is temporarily unavailable.' })
}

/**
 * Runs a domain write as the signed-in PERSON. `respond` shapes the body of the answer from what the operation returned; `status` is
 * 201 for a create and 200 for a change.
 */
export function personWrite<T>(
  deps: WriteDeps,
  shape: { status: 200 | 201 | ((out: T) => 200 | 201); respond: (out: T) => unknown },
  run: (svc: BodiesService, ctx: OpCtx, request: FastifyRequest) => Promise<T>,
): OperationHandler {
  return async (request, reply) => {
    const sub = subjectOf(request)
    if (sub === null) return forbidden(reply, 'A write belongs to a signed-in person.')
    const { tenant, caller } = getContext(request)
    try {
      const sql = await deps.tenantDb.sqlFor(tenant)
      const readCtx: ReadCtx = { sql, customerId: tenant.customerId }
      const personId = await bodiesReads.personIdOfSubject(readCtx, sub)
      if (personId === null) return noPerson(reply)
      const enabledModules: EnabledModules = async (customerId) => new Set((await deps.registry.listEnabled(customerId)).map((m) => m.moduleKey))
      const svc = createBodiesService({ authorizer: deps.authorizer })
      const out = await run(svc, { sql, customerId: tenant.customerId, actor: { kind: 'person', id: personId }, claims: caller.kind === 'user' ? caller.claims : {}, enabledModules }, request)
      return reply.code(typeof shape.status === 'function' ? shape.status(out) : shape.status).send(shape.respond(out))
    } catch (err) {
      return writeProblem(deps, request, reply, err)
    }
  }
}
