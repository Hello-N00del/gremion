// The rights WRITE client of the app (user management, U17): roles, per-person grants and their revocation, as the SIGNED-IN PERSON.
//
// The same wire as the roster client (kernel-writes.ts), not a second copy of it: the configuration is `resolveKernelWritesConfig` (the
// caller's token from the request store, the tenant host as `host` AND `x-forwarded-host`, the proxy trust, the address), the transport is
// `nodeHttpTransport`, the timeout is `KERNEL_WRITE_TIMEOUT_MS`, and a failed call is turned into a KernelWriteError by the very `classify`
// of that file (one problem table, one set of failure classes). What is this file's own is the six operations of the `authz` tag of
// services/kernel-api/openapi/kernel-core.json (createRole, updateRole, retireRole, issueAuthzGrant, revokeAuthzGrant, revokeAllAuthzGrants),
// the strict reading of their answers, and the path guard of a role KEY (a key is `^[a-z][a-z0-9_]{1,39}$`, not a uuid).
//
//   * NO RETRY on a write, here or anywhere above this file: createRole repeated could make a second role. A 2xx whose body is not what the
//     document declares, a lost answer and a 5xx carry `outcomeUnknown`: the caller tells it to ITS caller and never repeats the call.
//   * retireRole, revokeAuthzGrant and revokeAllAuthzGrants declare no request body: they send none and no content-type (a JSON content-type
//     with an empty body is a 400 at the kernel).
//   * Every call goes through `rosterWrite` of write-fence.ts (the fence of the roster port) in the routes of members-admin: the fence
//     reads `roster.source` under the shared roster lock, so a customer that is not cut over never reaches the kernel.
//   * Nothing here logs or returns the token, the trust value, a name or an address: a log line carries the operation, the code and the status.
import {
  KERNEL_WRITE_TIMEOUT_MS,
  KernelWriteError,
  classify,
  isId,
  isObj,
  isVersion,
  logFailure,
  nodeHttpTransport,
  pathId,
  resolveKernelWritesConfig,
  type KernelHttpResponse,
  type KernelWritesConfig,
} from './kernel-writes'

// ---- the operations ---------------------------------------------------------------------------------------------------

/** The operations, as the OpenAPI document names them (the contract test walks this table against the document). `body`: the document declares a request body. */
export const KERNEL_RIGHTS_OPERATIONS = {
  createRole: { method: 'POST', path: '/api/v1/roles', body: true },
  updateRole: { method: 'PATCH', path: '/api/v1/roles/{roleKey}', body: true },
  retireRole: { method: 'POST', path: '/api/v1/roles/{roleKey}/retire', body: false },
  issueAuthzGrant: { method: 'POST', path: '/api/v1/authz/grants', body: true },
  revokeAuthzGrant: { method: 'POST', path: '/api/v1/authz/grants/{grantId}/revoke', body: false },
  revokeAllAuthzGrants: { method: 'POST', path: '/api/v1/authz/persons/{personId}/revoke-all', body: false },
} as const

type OperationName = keyof typeof KERNEL_RIGHTS_OPERATIONS

const ROLE_KEY = /^[a-z][a-z0-9_]{1,39}$/

/** A role key that goes into a path must match the pattern of the document: a caller's string never makes a path of its own. */
function roleKeyInPath(v: string): string {
  if (!ROLE_KEY.test(v)) throw new KernelWriteError('bad_request', 400)
  return v
}

// ---- the shapes (kernel-core.json: Role, Grant, DerivedGrant, RevokeAllResult) -----------------------------------------

export interface RoleView {
  roleKey: string
  labelDe: string
  labelEn: string
  scopeLevel: 'body' | 'customer'
  privileged: boolean
  capabilityKeys: string[]
  origin: 'vendor_default' | 'customer_defined'
  state: 'active' | 'retired'
  /** the KERNEL org_unit id of the owning committee, or null for a customer-wide or vendor role */
  ownerOrgUnitId: string | null
  rowVersion: number
}

export interface GrantView {
  grantId: string
  bodyId: string
  subjectPersonId: string
  grantKind: 'role' | 'capability'
  key: string
  resourceKind: string | null
  resourceId: string | null
  validFrom: string
  validUntil: string | null
  granterKind: 'person' | 'operator' | 'system'
  source: string
  state: 'scheduled' | 'active' | 'expired' | 'revoked'
  revokedAt: string | null
  revokeReason: string | null
  rowVersion: number
}

export interface DerivedGrantView {
  grantId: string
  bodyId: string
  subjectPersonId: string
  key: string
  source: 'membership_default' | 'seat_tenure'
  originKind: 'membership' | 'tenure'
  originId: string
  resourceKind: string | null
  resourceId: string | null
  validFrom: string
  validUntil: string | null
  state: 'scheduled' | 'active'
}

export interface RevokeAllView {
  grants: GrantView[]
  remainingDerived: DerivedGrantView[]
}

const isStr = (v: unknown): v is string => typeof v === 'string'
const nullableStr = (v: unknown): v is string | null | undefined => v === undefined || v === null || typeof v === 'string'
const oneOf = <T extends string>(v: unknown, set: readonly T[]): v is T => typeof v === 'string' && (set as readonly string[]).includes(v)
const orNull = (v: string | null | undefined): string | null => v ?? null

function asRole(b: unknown): RoleView | null {
  if (!isObj(b) || !isStr(b.roleKey) || !isStr(b.labelDe) || !isStr(b.labelEn) || !oneOf(b.scopeLevel, ['body', 'customer'] as const)) return null
  if (typeof b.privileged !== 'boolean' || !Array.isArray(b.capabilityKeys) || !b.capabilityKeys.every(isStr)) return null
  if (!oneOf(b.origin, ['vendor_default', 'customer_defined'] as const) || !oneOf(b.state, ['active', 'retired'] as const)) return null
  if (!(b.ownerOrgUnitId === null || isStr(b.ownerOrgUnitId)) || !isVersion(b.rowVersion)) return null
  return {
    roleKey: b.roleKey,
    labelDe: b.labelDe,
    labelEn: b.labelEn,
    scopeLevel: b.scopeLevel,
    privileged: b.privileged,
    capabilityKeys: [...b.capabilityKeys],
    origin: b.origin,
    state: b.state,
    ownerOrgUnitId: b.ownerOrgUnitId as string | null,
    rowVersion: b.rowVersion,
  }
}

function asGrant(b: unknown): GrantView | null {
  if (!isObj(b) || !isId(b.grantId) || !isId(b.bodyId) || !isId(b.subjectPersonId) || !oneOf(b.grantKind, ['role', 'capability'] as const) || !isStr(b.key)) return null
  if (!isStr(b.validFrom) || !oneOf(b.granterKind, ['person', 'operator', 'system'] as const) || !isStr(b.source)) return null
  if (!oneOf(b.state, ['scheduled', 'active', 'expired', 'revoked'] as const) || !isVersion(b.rowVersion)) return null
  if (![b.resourceKind, b.resourceId, b.validUntil, b.revokedAt, b.revokeReason].every(nullableStr)) return null
  return {
    grantId: b.grantId,
    bodyId: b.bodyId,
    subjectPersonId: b.subjectPersonId,
    grantKind: b.grantKind,
    key: b.key,
    resourceKind: orNull(b.resourceKind as string | null | undefined),
    resourceId: orNull(b.resourceId as string | null | undefined),
    validFrom: b.validFrom,
    validUntil: orNull(b.validUntil as string | null | undefined),
    granterKind: b.granterKind,
    source: b.source,
    state: b.state,
    revokedAt: orNull(b.revokedAt as string | null | undefined),
    revokeReason: orNull(b.revokeReason as string | null | undefined),
    rowVersion: b.rowVersion,
  }
}

function asDerived(b: unknown): DerivedGrantView | null {
  if (!isObj(b) || !isId(b.grantId) || !isId(b.bodyId) || !isId(b.subjectPersonId) || !isStr(b.key) || !oneOf(b.source, ['membership_default', 'seat_tenure'] as const)) return null
  if (!oneOf(b.originKind, ['membership', 'tenure'] as const) || !isId(b.originId) || !isStr(b.validFrom) || !oneOf(b.state, ['scheduled', 'active'] as const)) return null
  if (![b.resourceKind, b.resourceId, b.validUntil].every(nullableStr)) return null
  return {
    grantId: b.grantId,
    bodyId: b.bodyId,
    subjectPersonId: b.subjectPersonId,
    key: b.key,
    source: b.source,
    originKind: b.originKind,
    originId: b.originId,
    resourceKind: orNull(b.resourceKind as string | null | undefined),
    resourceId: orNull(b.resourceId as string | null | undefined),
    validFrom: b.validFrom,
    validUntil: orNull(b.validUntil as string | null | undefined),
    state: b.state,
  }
}

function asRevokeAll(b: unknown): RevokeAllView | null {
  if (!isObj(b) || !Array.isArray(b.grants) || !Array.isArray(b.remainingDerived)) return null
  const grants: GrantView[] = []
  for (const g of b.grants) {
    const r = asGrant(g)
    if (r === null) return null
    grants.push(r)
  }
  const remainingDerived: DerivedGrantView[] = []
  for (const d of b.remainingDerived) {
    const r = asDerived(d)
    if (r === null) return null
    remainingDerived.push(r)
  }
  return { grants, remainingDerived }
}

// ---- the client -------------------------------------------------------------------------------------------------------

export interface CreateRoleInput {
  /** the KERNEL org_unit id of the committee that owns the role; absent = a customer-wide role */
  unitId?: string
  labelDe: string
  labelEn: string
  capabilityKeys: readonly string[]
}
export interface UpdateRoleInput {
  labelDe?: string
  labelEn?: string
  capabilityKeys?: readonly string[]
}
export interface IssueGrantInput {
  /** the KERNEL body id */
  bodyId: string
  subjectPersonId: string
  grantKind: 'role' | 'capability'
  key: string
  /** the vendor role the granter verifiably holds (the kernel checks it live) */
  granterRole: string
  /** a grant for one committee: the KERNEL org_unit id */
  resource?: { kind: string; id: string }
  validFrom?: string
  validUntil?: string | null
}

export interface KernelRightsWrites {
  createRole(i: CreateRoleInput): Promise<RoleView>
  updateRole(roleKey: string, i: UpdateRoleInput): Promise<RoleView>
  retireRole(roleKey: string): Promise<RoleView>
  issueAuthzGrant(i: IssueGrantInput): Promise<GrantView>
  revokeAuthzGrant(grantId: string): Promise<GrantView>
  revokeAllAuthzGrants(personId: string): Promise<RevokeAllView>
}

/** The client of one request. `cfg` is the test seam; without it the configuration of the current request is resolved (`no_request_context` outside one). */
export function kernelRightsWrites(cfg?: KernelWritesConfig): KernelRightsWrites {
  const c = cfg ?? resolveKernelWritesConfig()
  const transport = c.transport ?? nodeHttpTransport

  async function call<T>(op: OperationName, path: string, body: unknown, ok: number, parse: (b: unknown) => T | null): Promise<T> {
    const spec = KERNEL_RIGHTS_OPERATIONS[op]
    const headers: Record<string, string> = {
      host: c.host,
      'x-forwarded-host': c.host,
      'x-proxy-trust': c.proxyTrust,
      authorization: `Bearer ${c.token}`,
      accept: 'application/json, application/problem+json',
    }
    if (body !== undefined) headers['content-type'] = 'application/json'
    let res: KernelHttpResponse
    try {
      res = await transport(c.baseUrl, { method: spec.method, path, headers, body: body === undefined ? '' : JSON.stringify(body), timeoutMs: c.timeoutMs ?? KERNEL_WRITE_TIMEOUT_MS })
    } catch (err) {
      const e = err instanceof KernelWriteError ? err : new KernelWriteError('kernel_unreachable', 502, { outcomeUnknown: true })
      logFailure(op, e)
      throw e
    }
    if (res.status === ok) {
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
    createRole: async (i) => call('createRole', KERNEL_RIGHTS_OPERATIONS.createRole.path, i, 201, asRole),
    updateRole: async (key, i) => call('updateRole', KERNEL_RIGHTS_OPERATIONS.updateRole.path.replace('{roleKey}', roleKeyInPath(key)), i, 200, asRole),
    retireRole: async (key) => call('retireRole', KERNEL_RIGHTS_OPERATIONS.retireRole.path.replace('{roleKey}', roleKeyInPath(key)), undefined, 200, asRole),
    issueAuthzGrant: async (i) => call('issueAuthzGrant', KERNEL_RIGHTS_OPERATIONS.issueAuthzGrant.path, i, 201, asGrant),
    revokeAuthzGrant: async (id) => call('revokeAuthzGrant', KERNEL_RIGHTS_OPERATIONS.revokeAuthzGrant.path.replace('{grantId}', pathId(id)), undefined, 200, asGrant),
    revokeAllAuthzGrants: async (id) => call('revokeAllAuthzGrants', KERNEL_RIGHTS_OPERATIONS.revokeAllAuthzGrants.path.replace('{personId}', pathId(id)), undefined, 200, asRevokeAll),
  }
}
