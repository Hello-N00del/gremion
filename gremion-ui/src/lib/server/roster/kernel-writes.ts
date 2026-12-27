// The roster WRITE client of the app (user management, U10a; design "the app READS idt, the kernel API WRITES").
//
// A user-facing roster change is made by the kernel API as the SIGNED-IN PERSON: the call carries that person's access token (the
// kernel verifies it, finds the person by `sub` and asks its write authorizer), so the authority checks, the guardrails, the fresh
// login for privileged offices and the actor identity are the kernel's own. This module is the wire: one method per operation of the
// `roster` tag of services/kernel-api/openapi/kernel-core.json (and createBody of `bodies`).
//
//   * The caller is read from the per-request store (rights/request-store.ts): its access token. A call made with no store (a worker,
//     a job, the seed, the member import, new-customer provisioning) or with no token throws `no_request_context` and makes NO
//     kernel call. It never falls back to the system writer.
//   * The tenant is named the way the kernel resolves it: `host` AND `x-forwarded-host` carry the customer's public host and must be
//     EQUAL, and `x-proxy-trust` carries the deployment secret. The transport is node:http, not fetch: fetch (undici) silently
//     replaces a caller-set Host with the host of the URL, which the kernel then refuses.
//   * 10 s timeout, NO retry on a write. A write that may have been done (a timeout, a lost answer, a 5xx, an unreadable answer)
//     carries `outcomeUnknown`: the caller decides how to find out, it never assumes "not done".
//   * Problems arrive as `urn:gremion:problem:<kebab>` and become stable codes (KernelWriteError). A 401 `insufficient-user-
//     authentication` is the one step-up type: it surfaces as STEP_UP_REQUIRED with status 401 and requiredLoa 2 (the shape of
//     routes/api/settings/rights-mode). A plain 401 (`unauthorized`, an expired token) is NOT a step-up. An unknown problem keeps its
//     status and is never turned into success.
//   * Nothing here logs or returns the token, the trust value, a name or an address: a log line carries the operation, the code and the status.
import http from 'node:http'
import https from 'node:https'
import { LOA } from '$lib/auth/step-up'
import { getRequestStore } from '$lib/rights/request-store'
import { readProxyTrustSecret } from '$lib/server/internal-fetch'
import { normaliseHost } from '$lib/server/tenant/host'
import { getTenantOrNull } from '$lib/server/tenant/context'

// ---- errors ---------------------------------------------------------------------------------------------------------

/** Problem types of the kernel API (the suffix after `urn:gremion:problem:`) -> the stable code the app speaks. */
const PROBLEM_CODES = {
  // authz/errors.ts GrantErrorCode, all of them (the roster routes answer them through the same wrapper)
  'bad-request': 'bad_request',
  'granter-role-mismatch': 'granter_role_mismatch',
  'self-grant': 'self_grant',
  forbidden: 'forbidden',
  'platform-level': 'platform_level',
  'unknown-subject': 'unknown_subject',
  'unknown-body': 'unknown_body',
  'unknown-key': 'unknown_key',
  'module-not-enabled': 'module_not_enabled',
  'role-scope': 'role_scope',
  'not-open': 'not_open',
  'derived-grant': 'derived_grant',
  'last-council-admin': 'last_council_admin',
  'admin-reach': 'admin_reach',
  'unit-scope': 'unit_scope',
  'statute-bound-refused': 'statute_bound_refused',
  'role-owner-scope': 'role_owner_scope',
  'role-vendor-immutable': 'role_vendor_immutable',
  'role-in-use': 'role_in_use',
  'seat-bundle-invalid': 'seat_bundle_invalid',
  'unit-member-role-invalid': 'unit_member_role_invalid',
  'basis-required': 'basis_required',
  'same-day-restart': 'same_day_restart',
  'voting-not-allowed': 'voting_not_allowed',
  'unit-required': 'unit_required',
  constraint: 'constraint',
  'sign-in-again': 'sign_in_again',
  // the wrapper's own types (handlers/write.ts, tenancy/hook.ts)
  'no-person': 'no_person',
  conflict: 'conflict',
  'not-found': 'not_found',
  'validation-failed': 'validation_failed',
  unauthorized: 'unauthorized',
  'customer-unavailable': 'kernel_unavailable',
  'identity-unavailable': 'kernel_unavailable',
  'registry-unavailable': 'kernel_unavailable',
  'not-configured': 'kernel_not_configured',
  internal: 'kernel_internal',
} as const

/**
 * The 503 problem types the kernel answers BEFORE its handler runs (tenancy/hook.ts: the customer is suspended or its circuit is open, the registry or
 * the identity provider is unreachable, the API is not configured) or when the store of the customer could not be reached. Nothing was written, so
 * these are definite failures, not "outcome unknown". The one wrinkle: the write handler answers `customer-unavailable` as well when its own database
 * connection broke, and a connection lost at the very COMMIT is ambiguous. A caller that removes something on a definite failure (createCommittee) asks the
 * kernel what it holds before it does.
 */
const NOTHING_WRITTEN_503 = new Set(['customer-unavailable', 'registry-unavailable', 'identity-unavailable', 'not-configured'])

/** The one step-up problem type: the kernel's checkStepUp. */
const STEP_UP_TYPE = 'insufficient-user-authentication'
const STEP_UP_REQUIRED = 'STEP_UP_REQUIRED'

const PROBLEM_URN = /^urn:gremion:problem:([a-z0-9-]+)$/

export type KernelWriteCode =
  | (typeof PROBLEM_CODES)[keyof typeof PROBLEM_CODES]
  | 'STEP_UP_REQUIRED'
  | 'no_request_context'
  | 'kernel_not_configured'
  | 'no_tenant_host'
  | 'kernel_unreachable'
  | 'kernel_timeout'
  | 'kernel_bad_response'
  | 'kernel_problem'

/**
 * A refusal or failure of a kernel write. `code` is stable and carries no personal data; `status` is what a caller shows (the
 * kernel's own for a problem; 502 for a failure to get an answer). `outcomeUnknown` is true when the write may have been done.
 */
export class KernelWriteError extends Error {
  override name = 'KernelWriteError'
  /** the problem type suffix as received (`self-grant`), for the log and the tests; null for a failure that had no problem body */
  readonly problem: string | null
  constructor(
    readonly code: KernelWriteCode,
    readonly status: number,
    opts: { problem?: string | null; outcomeUnknown?: boolean } = {},
  ) {
    super(code)
    this.problem = opts.problem ?? null
    this.outcomeUnknown = opts.outcomeUnknown ?? false
  }
  readonly outcomeUnknown: boolean
  /** The step-up required: the page asks for a fresh second factor and repeats. */
  get stepUp(): boolean {
    return this.code === STEP_UP_REQUIRED
  }
}

/**
 * The JSON body of a failure, in the shape of the settings routes: `{ error: 'STEP_UP_REQUIRED', requiredLoa }` for a step-up (the one body
 * that stays exactly that), else `{ success: false, code, error }` and, only when the write may have been done, `outcomeUnknown: true`: a page
 * then says "check the list before you repeat", never "nothing happened". A 503 `kernel_unavailable` does not exclude a connection that broke
 * during the commit (services/kernel-api/src/handlers/write.ts): a caller never repeats a create on it by itself.
 */
export function kernelWriteErrorBody(err: KernelWriteError): Record<string, unknown> {
  if (err.stepUp) return { error: STEP_UP_REQUIRED, requiredLoa: LOA.STEP_UP }
  // the same answer as the app's own check (lib/server/auth/recent-sign-in.ts): the page goes to /auth/confirm. A write done in part is told below.
  if (err.code === 'sign_in_again' && !err.outcomeUnknown) return { success: false, code: 'SIGN_IN_AGAIN', error: 'SIGN_IN_AGAIN' }
  return { success: false, code: err.code, error: err.code, ...(err.outcomeUnknown ? { outcomeUnknown: true } : {}) }
}

/** A Response for a KernelWriteError, for a route that catches it. */
export function kernelWriteErrorResponse(err: KernelWriteError): Response {
  return new Response(JSON.stringify(kernelWriteErrorBody(err)), { status: err.status, headers: { 'content-type': 'application/json' } })
}

// ---- transport ------------------------------------------------------------------------------------------------------

export interface KernelHttpRequest {
  method: 'POST' | 'PATCH'
  /** path and query, starting with `/api/v1/` */
  path: string
  headers: Record<string, string>
  body: string
  timeoutMs: number
}
export interface KernelHttpResponse {
  status: number
  body: string
}
export type KernelTransport = (baseUrl: string, req: KernelHttpRequest) => Promise<KernelHttpResponse>

const MAX_RESPONSE_BYTES = 1_000_000

/** Socket error codes of a connection that failed BEFORE it was made: no byte of the request reached the kernel. */
const NEVER_CONNECTED: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'])

/** node:http(s), so that `host` is sent as given (fetch replaces it). Rejects with a KernelWriteError carrying outcomeUnknown. */
export const nodeHttpTransport: KernelTransport = (baseUrl, req) =>
  new Promise<KernelHttpResponse>((resolve, reject) => {
    let url: URL
    try {
      url = new URL(req.path, baseUrl)
    } catch {
      reject(new KernelWriteError('kernel_not_configured', 503))
      return
    }
    const lib = url.protocol === 'https:' ? https : http
    const request = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: req.method,
        headers: { ...req.headers, 'content-length': String(Buffer.byteLength(req.body)) },
        signal: AbortSignal.timeout(req.timeoutMs),
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (c: Buffer) => {
          size += c.length
          if (size > MAX_RESPONSE_BYTES) {
            res.destroy()
            reject(new KernelWriteError('kernel_bad_response', 502, { outcomeUnknown: true }))
            return
          }
          chunks.push(c)
        })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
        res.on('error', () => reject(new KernelWriteError('kernel_unreachable', 502, { outcomeUnknown: true })))
      },
    )
    request.on('error', (e: Error & { name: string; code?: string; errors?: { code?: string }[] }) => {
      const timedOut = e.name === 'TimeoutError' || e.name === 'AbortError'
      // a connection that was never made carried nothing: the write was not done. (A reset or a hang-up after the request went out is another matter.)
      const neverConnected = !timedOut && [e, ...(e.errors ?? [])].every((x) => typeof x.code === 'string' && NEVER_CONNECTED.has(x.code))
      reject(new KernelWriteError(timedOut ? 'kernel_timeout' : 'kernel_unreachable', 502, { outcomeUnknown: !neverConnected }))
    })
    request.end(req.body)
  })

// ---- configuration --------------------------------------------------------------------------------------------------

export interface KernelWritesConfig {
  /** http://kernel-api-<colour>:3000 */
  baseUrl: string
  /** TENANT_PROXY_SHARED_SECRET */
  proxyTrust: string
  /** the customer's public host: sent as host AND x-forwarded-host */
  host: string
  /** the signed-in person's access token */
  token: string
  timeoutMs?: number
  /** test seam */
  transport?: KernelTransport
}

export const KERNEL_WRITE_TIMEOUT_MS = 10_000

function readEnv(name: string): string | undefined {
  const v = process.env[name]
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

/**
 * The configuration of the current request: the token from the request store, the host of the current tenant, the base URL and the
 * trust secret from the deployment environment. `no_request_context` BEFORE anything else: a call outside a request never reaches the kernel.
 */
export function resolveKernelWritesConfig(): KernelWritesConfig {
  const token = getRequestStore()?.accessToken
  if (typeof token !== 'string' || token.length === 0) {
    console.error('[kernel-writes] a kernel write was asked for outside a signed-in request (code no_request_context)')
    throw new KernelWriteError('no_request_context', 500)
  }
  const baseUrl = readEnv('KERNEL_API_URL')
  const proxyTrust = readProxyTrustSecret()
  if (baseUrl === undefined || proxyTrust === null) throw new KernelWriteError('kernel_not_configured', 503)
  const host = normaliseHost(getTenantOrNull()?.primaryHost ?? null)
  if (host === null) throw new KernelWriteError('no_tenant_host', 503)
  return { baseUrl, proxyTrust, host, token }
}

// ---- the client -----------------------------------------------------------------------------------------------------

/** What a voting or office change is based on (kernel Basis). */
export interface RosterBasis {
  kind: 'election' | 'decision' | 'paper'
  ref?: string
  note?: string
}

/** An end: now (today and the instant, every right ends on the next request) or a planned last day. */
type EndWhen = { now: true } | { endedOn: string }

export interface Written {
  id: string
  rowVersion: number
  changeId?: string
}
interface SeatWritten {
  id: string
  rowVersion: number
  conferredRoleKey: string | null
}
interface EnsuredPerson {
  personId: string
  accountState: 'invited' | 'active' | 'disabled'
  created: boolean
  rowVersion: number
}

export type ParticipationKind = 'elected_member' | 'non_voting_helper' | 'employee' | 'initiative_member' | 'initiative_lead'

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)
export const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1

function asWritten(b: unknown): Written | null {
  if (!isObj(b) || !isId(b.id) || !isVersion(b.rowVersion)) return null
  return { id: b.id, rowVersion: b.rowVersion, ...(isId(b.changeId) ? { changeId: b.changeId } : {}) }
}
function asSeatWritten(b: unknown): SeatWritten | null {
  if (!isObj(b) || !isId(b.id) || !isVersion(b.rowVersion)) return null
  const k = b.conferredRoleKey
  if (k !== null && typeof k !== 'string') return null
  return { id: b.id, rowVersion: b.rowVersion, conferredRoleKey: k }
}
function asEnsured(b: unknown): EnsuredPerson | null {
  if (!isObj(b) || !isId(b.personId) || !isVersion(b.rowVersion) || typeof b.created !== 'boolean') return null
  if (b.accountState !== 'invited' && b.accountState !== 'active' && b.accountState !== 'disabled') return null
  return { personId: b.personId, accountState: b.accountState, created: b.created, rowVersion: b.rowVersion }
}
function asEnded(b: unknown): { tenures: { tenureId: string; rowVersion: number; changeId: string }[] } | null {
  if (!isObj(b) || !Array.isArray(b.tenures)) return null
  const out: { tenureId: string; rowVersion: number; changeId: string }[] = []
  for (const t of b.tenures) {
    if (!isObj(t) || !isId(t.tenureId) || !isVersion(t.rowVersion) || !isId(t.changeId)) return null
    out.push({ tenureId: t.tenureId, rowVersion: t.rowVersion, changeId: t.changeId })
  }
  return { tenures: out }
}

export interface KernelWrites {
  createBody(i: { kindKey: string; name: string; shortName?: string | null; parentBodyId?: string | null }): Promise<Written>
  createOrgUnit(bodyId: string, i: { kindKey: string; name: string; appUnitId: string; orgUnitId?: string; parentOrgUnitId?: string | null }): Promise<Written>
  updateOrgUnit(orgUnitId: string, i: { name?: string; parentOrgUnitId?: string | null; state?: 'archived'; memberRoleKey?: string | null; expectedVersion?: number }): Promise<Written>
  createSeat(bodyId: string, i: { orgUnitId: string; title: string; seatKind: 'voting_member' | 'office' | 'advisory'; fillMode: 'direct_election' | 'delegation' | 'appointment'; voting: boolean; holderCardinality?: 'single' | 'multiple'; delegatingBodyId?: string | null; graceDays?: number; templateKey?: string }): Promise<SeatWritten>
  updateSeat(seatId: string, i: { title?: string; graceDays?: number; orgUnitId?: string; conferredRoleKey?: string | null; capabilityKeys?: string[]; expectedVersion?: number }): Promise<SeatWritten>
  startMembership(bodyId: string, i: { personId: string; orgUnitId?: string | null; participationKind: ParticipationKind; voting: boolean; validFrom: string; validUntil?: string | null; wahlperiodeId?: string | null; basis?: RosterBasis }): Promise<Written>
  correctMembership(membershipId: string, i: { voting?: boolean; validFrom?: string; validUntil?: string | null; wahlperiodeId?: string | null; basis?: RosterBasis; expectedVersion?: number }): Promise<Written>
  endMembership(membershipId: string, i: EndWhen & { endReason?: 'term_end' | 'resigned' | 'removed' | 'data_correction'; basis?: RosterBasis }): Promise<Written>
  startTenure(seatId: string, i: { personId: string; startsOn: string; plannedEndOn?: string | null; wahlperiodeId?: string | null; source: 'election' | 'delegation' | 'appointment'; mandateBeschlussRef?: string | null; succession?: boolean; basis?: RosterBasis }): Promise<Written>
  endTenure(tenureId: string, i: EndWhen & { endReason?: 'term_end' | 'resigned' | 'removed' | 'succeeded' | 'data_correction'; basis?: RosterBasis }): Promise<Written>
  endTenuresBulk(i: EndWhen & { tenureIds: string[]; endReason?: 'term_end' | 'resigned' | 'removed' | 'succeeded' | 'data_correction'; basis?: RosterBasis }): Promise<{ tenures: { tenureId: string; rowVersion: number; changeId: string }[] }>
  ensurePerson(i: { idpSubject: string; displayName: string; email: string; orgUnitId?: string }): Promise<EnsuredPerson>
}

/** The operations, as the OpenAPI document names them (the contract test walks this table against the document). */
export const KERNEL_WRITE_OPERATIONS = {
  createBody: { method: 'POST', path: '/api/v1/bodies' },
  createOrgUnit: { method: 'POST', path: '/api/v1/bodies/{bodyId}/org-units' },
  updateOrgUnit: { method: 'PATCH', path: '/api/v1/org-units/{orgUnitId}' },
  createSeat: { method: 'POST', path: '/api/v1/bodies/{bodyId}/seats' },
  updateSeat: { method: 'PATCH', path: '/api/v1/seats/{seatId}' },
  startMembership: { method: 'POST', path: '/api/v1/bodies/{bodyId}/memberships' },
  correctMembership: { method: 'PATCH', path: '/api/v1/memberships/{membershipId}' },
  endMembership: { method: 'POST', path: '/api/v1/memberships/{membershipId}/end' },
  startTenure: { method: 'POST', path: '/api/v1/seats/{seatId}/tenures' },
  endTenure: { method: 'POST', path: '/api/v1/tenures/{tenureId}/end' },
  endTenuresBulk: { method: 'POST', path: '/api/v1/tenures/end-bulk' },
  ensurePerson: { method: 'POST', path: '/api/v1/persons/ensure' },
} as const

type OperationName = keyof typeof KERNEL_WRITE_OPERATIONS

/** An id that goes into a path must be a uuid: a caller's string never makes a path of its own. */
export function pathId(v: string): string {
  if (!UUID.test(v)) throw new KernelWriteError('bad_request', 400)
  return v
}

/** A failed write as the caller's log may carry it: the operation, the code, the status. Never a message, a name or an address. */
export function logFailure(op: string, err: KernelWriteError): void {
  console.error(`[kernel-writes] ${op} failed: code=${err.code} status=${err.status}${err.outcomeUnknown ? ' outcome=unknown' : ''}`)
}

export function classify(status: number, text: string): KernelWriteError {
  let parsed: unknown = null
  try {
    parsed = JSON.parse(text)
  } catch {
    /* no JSON body */
  }
  const type = isObj(parsed) && typeof parsed.type === 'string' ? PROBLEM_URN.exec(parsed.type)?.[1] : undefined
  if (type === STEP_UP_TYPE) return new KernelWriteError(STEP_UP_REQUIRED, 401, { problem: type })
  const known = type !== undefined ? (PROBLEM_CODES as Readonly<Record<string, KernelWriteCode | undefined>>)[type] : undefined
  // a 5xx may have been done on the other side (the commit can be the thing that failed or was lost): the caller finds out
  const unknownOutcome = status >= 500 && !(status === 503 && type !== undefined && NOTHING_WRITTEN_503.has(type))
  if (known !== undefined) return new KernelWriteError(known, status, { problem: type ?? null, outcomeUnknown: unknownOutcome })
  // a status the contract does not declare, or a body that is no problem: it keeps its status and is a failure, whatever it says
  return new KernelWriteError('kernel_problem', status >= 400 && status < 600 ? status : 502, { problem: type ?? null, outcomeUnknown: unknownOutcome || status < 400 })
}

/** The client of one request. `cfg` is the test seam; without it the configuration of the current request is resolved. */
export function kernelWrites(cfg?: KernelWritesConfig): KernelWrites {
  const c = cfg ?? resolveKernelWritesConfig()
  const transport = c.transport ?? nodeHttpTransport

  async function call<T>(op: OperationName, ids: Record<string, string>, body: unknown, ok: readonly number[], parse: (b: unknown) => T | null): Promise<T> {
    const spec = KERNEL_WRITE_OPERATIONS[op]
    let path: string = spec.path
    for (const [k, v] of Object.entries(ids)) path = path.replace(`{${k}}`, pathId(v))
    let res: KernelHttpResponse
    try {
      res = await transport(c.baseUrl, {
        method: spec.method,
        path,
        headers: {
          host: c.host,
          'x-forwarded-host': c.host,
          'x-proxy-trust': c.proxyTrust,
          authorization: `Bearer ${c.token}`,
          accept: 'application/json, application/problem+json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        timeoutMs: c.timeoutMs ?? KERNEL_WRITE_TIMEOUT_MS,
      })
    } catch (err) {
      const e = err instanceof KernelWriteError ? err : new KernelWriteError('kernel_unreachable', 502, { outcomeUnknown: true })
      logFailure(op, e)
      throw e
    }
    if (ok.includes(res.status)) {
      let parsed: unknown = null
      try {
        parsed = JSON.parse(res.body)
      } catch {
        /* handled below */
      }
      const out = parse(parsed)
      if (out === null) {
        // the kernel said "done" and said something the contract does not declare: the write may well be done
        const e = new KernelWriteError('kernel_bad_response', 502, { outcomeUnknown: true })
        logFailure(op, e)
        throw e
      }
      return out
    }
    const e = classify(res.status, res.body)
    logFailure(op, e)
    throw e
  }

  return {
    createBody: (i) => call('createBody', {}, i, [201], asWritten),
    createOrgUnit: (bodyId, i) => call('createOrgUnit', { bodyId }, i, [201], asWritten),
    updateOrgUnit: (id, i) => call('updateOrgUnit', { orgUnitId: id }, i, [200], asWritten),
    createSeat: (bodyId, i) => call('createSeat', { bodyId }, i, [201], asSeatWritten),
    updateSeat: (id, i) => call('updateSeat', { seatId: id }, i, [200], asSeatWritten),
    startMembership: (bodyId, i) => call('startMembership', { bodyId }, i, [201], asWritten),
    correctMembership: (id, i) => call('correctMembership', { membershipId: id }, i, [200], asWritten),
    endMembership: (id, i) => call('endMembership', { membershipId: id }, i, [200], asWritten),
    startTenure: (seatId, i) => call('startTenure', { seatId }, i, [201], asWritten),
    endTenure: (id, i) => call('endTenure', { tenureId: id }, i, [200], asWritten),
    endTenuresBulk: (i) => call('endTenuresBulk', {}, i, [200], asEnded),
    ensurePerson: (i) => call('ensurePerson', {}, i, [200, 201], asEnsured),
  }
}
