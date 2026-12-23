// A stand-in for the kernel API's rights operations, over a real HTTP socket, for the route tests of the members admin API (user management, U17).
// Test code only.
//
// It does what the real kernel does to the kernel model (`idt.*`) for createRole, updateRole, retireRole, issueAuthzGrant, revokeAuthzGrant,
// revokeAllAuthzGrants, updateSeat, correctMembership and endTenuresBulk, so the app's own reads (and can()) see the result on the very next request. It does NOT
// re-implement the guardrails: a test SCRIPTS the refusal it wants (`script`, once, or `always`), and the route tests pin that the app passes each one
// on 1:1. It keeps two rules, because the real kernel keeps them at the same place (authz/grants.ts): issueGrant refuses a grant to a person whose
// account is not active `unknown-subject` (422), and revokeGrant refuses a grant that is closed already `not-open` (409).
//
// Every other operation (the roster ones) is forwarded to the stand-in of the roster port (roster/testing/fake-kernel-api.ts), whose recorded calls stay
// readable at `forwarded`. Every request body is checked against the schema of services/kernel-api/openapi/kernel-core.json before it is served.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { evictTenantPool, getPoolForTenant } from '../../db/pool-registry'
import { requireTenant } from '../../tenant/context'
import { kernelWrite, type KernelTx } from '../../roster/system-writer'
import { startFakeKernel, type FakeKernel } from '../../roster/testing/fake-kernel-api'

interface RecordedCall {
  op: string
  method: string
  path: string
  body: Record<string, unknown>
  headers: { host?: string; xForwardedHost?: string; xProxyTrust?: string; authorization?: string; contentType?: string }
}

type Fault =
  | { kind: 'problem'; status: number; type: string }
  | { kind: 'hang' }
  /** the write is committed, the connection is dropped: the answer is lost */
  | { kind: 'commit_then_drop' }
  /** a 2xx answer that is not what the document declares */
  | { kind: 'garbage' }

const REPO = resolve(import.meta.dirname, '../../../../../..')
type OpenApi = { paths: Record<string, Record<string, { operationId?: string; requestBody?: { content: { 'application/json': { schema: unknown } } } }>>; components: unknown }
let validators: Map<string, (body: unknown) => string | null> | undefined
function bodyValidator(op: string): (body: unknown) => string | null {
  if (!validators) {
    const spec = JSON.parse(readFileSync(resolve(REPO, 'services/kernel-api/openapi/kernel-core.json'), 'utf8')) as OpenApi
    const kernelRequire = createRequire(resolve(REPO, 'services/kernel-api/package.json'))
    const Ajv = kernelRequire('ajv').default ?? kernelRequire('ajv')
    const addFormats = kernelRequire('ajv-formats').default ?? kernelRequire('ajv-formats')
    const ajv = new Ajv({ strict: false, allErrors: true })
    addFormats(ajv)
    ajv.addSchema({ components: spec.components }, 'spec')
    validators = new Map()
    for (const methods of Object.values(spec.paths)) {
      for (const o of Object.values(methods)) {
        const schema = o.requestBody?.content['application/json'].schema
        if (!o.operationId || schema === undefined) continue
        const validate = ajv.compile(JSON.parse(JSON.stringify(schema).replaceAll('"#/components/', '"spec#/components/')))
        validators.set(o.operationId, (b) => (validate(b) ? null : JSON.stringify(validate.errors)))
      }
    }
  }
  return validators.get(op) ?? (() => null)
}

const OWN: { op: string; method: string; re: RegExp }[] = [
  { op: 'createRole', method: 'POST', re: /^\/api\/v1\/roles$/ },
  { op: 'updateRole', method: 'PATCH', re: /^\/api\/v1\/roles\/([a-z][a-z0-9_]{1,39})$/ },
  { op: 'retireRole', method: 'POST', re: /^\/api\/v1\/roles\/([a-z][a-z0-9_]{1,39})\/retire$/ },
  { op: 'issueAuthzGrant', method: 'POST', re: /^\/api\/v1\/authz\/grants$/ },
  { op: 'revokeAuthzGrant', method: 'POST', re: /^\/api\/v1\/authz\/grants\/([^/]+)\/revoke$/ },
  { op: 'revokeAllAuthzGrants', method: 'POST', re: /^\/api\/v1\/authz\/persons\/([^/]+)\/revoke-all$/ },
  { op: 'updateSeat', method: 'PATCH', re: /^\/api\/v1\/seats\/([^/]+)$/ },
  { op: 'correctMembership', method: 'PATCH', re: /^\/api\/v1\/memberships\/([^/]+)$/ },
  { op: 'endTenuresBulk', method: 'POST', re: /^\/api\/v1\/tenures\/end-bulk$/ },
]

const TITLES: Record<number, string> = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 422: 'Unprocessable Entity', 500: 'Internal Server Error', 503: 'Service Unavailable' }
const PRIVILEGED_RIGHTS = ['idt.membership.manage', 'idt.structure.manage', 'idt.person.manage', 'idt.role.manage', 'idt.grant.manage', 'fin.expense.approve']

export interface StandInKernel {
  url: string
  calls: RecordedCall[]
  /** the calls the roster port's stand-in served (forwarded operations) */
  forwarded: FakeKernel['calls']
  /** the roster port's stand-in itself: script a fault for a forwarded operation */
  fake: FakeKernel
  script(op: string, fault: Fault): void
  always(op: string, fault: Fault | null): void
  close(): Promise<void>
}

const one = async <T>(q: Promise<unknown>): Promise<T> => ((await q) as T[])[0] as T
const GRANT_COLS = `grant_id::text AS "grantId", body_id::text AS "bodyId", subject_person_id::text AS "subjectPersonId", grant_kind AS "grantKind", coalesce(role_key, capability_key) AS key,
  resource_kind AS "resourceKind", resource_id::text AS "resourceId", valid_from AS "validFrom", valid_until AS "validUntil", granter_kind AS "granterKind", source, state, revoked_at AS "revokedAt", revoke_reason AS "revokeReason", row_version::int AS "rowVersion"`
const iso = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string).toISOString())
const grantOut = (g: Record<string, unknown>) => ({ ...g, validFrom: iso(g.validFrom), validUntil: iso(g.validUntil), revokedAt: iso(g.revokedAt) })

export async function startStandInKernel(): Promise<StandInKernel> {
  const calls: RecordedCall[] = []
  const once = new Map<string, Fault[]>()
  const standing = new Map<string, Fault>()
  const fake = await startFakeKernel()
  const tenant = requireTenant()
  const poolId = `stand-in-kernel-${tenant.id}-${Math.random().toString(36).slice(2)}`
  const pool = getPoolForTenant({ id: poolId, dbUrl: tenant.dbUrl, dbMax: 8, dbPrepare: tenant.dbPrepare })

  const personOfToken = async (tx: KernelTx, authorization: string | undefined): Promise<string | null> => {
    const part = authorization?.replace(/^Bearer /, '').split('.')[1]
    if (!part) return null
    const sub = (JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { sub?: string }).sub
    const r = await tx`SELECT person_id::text AS person_id FROM idt.person WHERE idp_subject = ${sub ?? ''}`
    return (r as unknown as { person_id: string }[])[0]?.person_id ?? null
  }

  async function roleOut(tx: KernelTx, key: string) {
    return one<Record<string, unknown>>(tx`
      SELECT role_key AS "roleKey", label_de AS "labelDe", label_en AS "labelEn", scope_level AS "scopeLevel", privileged, capability_keys AS "capabilityKeys", origin, state, owner_org_unit_id::text AS "ownerOrgUnitId", row_version::int AS "rowVersion"
        FROM idt.role WHERE role_key = ${key}`)
  }
  const grantRow = async (tx: KernelTx, id: string) => grantOut(await one(tx.unsafe(`SELECT ${GRANT_COLS} FROM idt.authz_grant WHERE grant_id = '${id}'`)))

  async function serve(op: string, id: string | undefined, b: Record<string, unknown>, authorization: string | undefined, tx: KernelTx): Promise<{ status: number; body: unknown } | { problem: [number, string] }> {
    const actor = await personOfToken(tx, authorization)
    switch (op) {
      case 'createRole': {
        const keys = (b.capabilityKeys as string[]).slice().sort()
        const key = `cr_${randomUUID().replace(/-/g, '').slice(0, 12)}`
        const owner = (b.unitId as string | undefined) ?? null
        await tx`INSERT INTO idt.role (role_key, customer_id, label_de, label_en, scope_level, privileged, capability_keys, owner_org_unit_id, origin, state, created_by_kind, updated_by_kind)
                 VALUES (${key}, idt.current_customer_id(), ${String(b.labelDe)}, ${String(b.labelEn)}, ${owner === null ? 'customer' : 'body'}, ${keys.some((k) => PRIVILEGED_RIGHTS.includes(k))}, ${keys}::text[], ${owner}::uuid, 'customer_defined', 'active', 'system', 'system')`
        return { status: 201, body: await roleOut(tx, key) }
      }
      case 'updateRole': {
        if (typeof b.labelDe === 'string') await tx`UPDATE idt.role SET label_de = ${b.labelDe} WHERE role_key = ${id!}`
        if (typeof b.labelEn === 'string') await tx`UPDATE idt.role SET label_en = ${b.labelEn} WHERE role_key = ${id!}`
        if (Array.isArray(b.capabilityKeys)) await tx`UPDATE idt.role SET capability_keys = ${(b.capabilityKeys as string[]).slice().sort()}::text[] WHERE role_key = ${id!}`
        return { status: 200, body: await roleOut(tx, id!) }
      }
      case 'retireRole': {
        await tx`UPDATE idt.role SET state = 'retired' WHERE role_key = ${id!}`
        return { status: 200, body: await roleOut(tx, id!) }
      }
      case 'issueAuthzGrant': {
        const subject = String(b.subjectPersonId)
        const person = await tx`SELECT 1 FROM idt.person WHERE person_id = ${subject}::uuid AND account_state = 'active'`
        if ((person as unknown as unknown[]).length === 0) return { problem: [422, 'unknown-subject'] }
        const res = b.resource as { kind: string; id: string } | undefined
        const r = await one<{ grant_id: string }>(tx`
          INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, role_key, capability_key, resource_kind, resource_id, valid_from, valid_until, granter_kind, granted_by, source, state, created_by_kind, created_by, updated_by_kind, updated_by)
          VALUES (uuidv7(), idt.current_customer_id(), ${String(b.bodyId)}::uuid, ${subject}::uuid, ${String(b.grantKind)}, ${b.grantKind === 'role' ? String(b.key) : null}, ${b.grantKind === 'capability' ? String(b.key) : null},
                  ${res?.kind ?? null}, ${res?.id ?? null}::uuid, coalesce(${(b.validFrom as string | undefined) ?? null}::timestamptz, now()), ${(b.validUntil as string | null | undefined) ?? null}::timestamptz,
                  'person', ${actor}::uuid, 'customer_admin', 'active', 'person', ${actor}::uuid, 'person', ${actor}::uuid)
          RETURNING grant_id::text AS grant_id`)
        return { status: 201, body: await grantRow(tx, r.grant_id) }
      }
      case 'revokeAuthzGrant': {
        const open = await tx`SELECT 1 FROM idt.authz_grant WHERE grant_id = ${id!}::uuid AND state IN ('scheduled', 'active')`
        if ((open as unknown as unknown[]).length === 0) return { problem: [409, 'not-open'] }
        await tx`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'person', revoked_by = ${actor}::uuid, revoke_reason = 'manual' WHERE grant_id = ${id!}::uuid AND state IN ('scheduled', 'active')`
        return { status: 200, body: await grantRow(tx, id!) }
      }
      case 'revokeAllAuthzGrants': {
        const closed = (await tx`
          UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'person', revoked_by = ${actor}::uuid, revoke_reason = 'manual'
           WHERE subject_person_id = ${id!}::uuid AND state IN ('scheduled', 'active') AND source NOT IN ('membership_default', 'seat_tenure') RETURNING grant_id::text AS grant_id`) as unknown as { grant_id: string }[]
        const grants = []
        for (const c of closed) grants.push(await grantRow(tx, c.grant_id))
        return { status: 200, body: { grants, remainingDerived: [] } }
      }
      case 'updateSeat': {
        const seat = await one<{ conferred_role_key: string | null }>(tx`SELECT conferred_role_key FROM idt.seat WHERE seat_id = ${id!}::uuid`)
        if (Array.isArray(b.capabilityKeys) && seat.conferred_role_key) await tx`UPDATE idt.role SET capability_keys = ${(b.capabilityKeys as string[]).slice().sort()}::text[] WHERE role_key = ${seat.conferred_role_key}`
        if (typeof b.title === 'string') await tx`UPDATE idt.seat SET title = ${b.title} WHERE seat_id = ${id!}::uuid`
        if (typeof b.graceDays === 'number') await tx`UPDATE idt.seat SET grace_days = ${b.graceDays} WHERE seat_id = ${id!}::uuid`
        return { status: 200, body: { id: id!, rowVersion: 2, conferredRoleKey: seat.conferred_role_key } }
      }
      case 'correctMembership': {
        if ('voting' in b) {
          const m = await one<{ participation_kind: string }>(tx`SELECT participation_kind FROM idt.membership WHERE membership_id = ${id!}::uuid`)
          const kind = b.voting === true && m.participation_kind === 'non_voting_helper' ? 'initiative_member' : b.voting === false && m.participation_kind === 'initiative_member' ? 'non_voting_helper' : m.participation_kind
          await tx`UPDATE idt.membership SET voting = ${Boolean(b.voting)}, participation_kind = ${kind} WHERE membership_id = ${id!}::uuid`
        }
        // a statute-bound change names its roster ledger row
        return { status: 200, body: { id: id!, rowVersion: 2, changeId: randomUUID() } }
      }
      case 'endTenuresBulk': {
        const out: { tenureId: string; rowVersion: number; changeId: string }[] = []
        for (const t of b.tenureIds as string[]) {
          await tx`UPDATE idt.tenure SET ended_on = current_date, ended_at = now(), end_reason = ${(b.endReason as string | undefined) ?? 'removed'} WHERE tenure_id = ${t}::uuid AND ended_on IS NULL`
          out.push({ tenureId: t, rowVersion: 3, changeId: randomUUID() })
        }
        return { status: 200, body: { tenures: out } }
      }
      default:
        return { status: 404, body: { type: 'urn:gremion:problem:not-found', title: 'Not Found', status: 404 } }
    }
  }

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      void (async () => {
        const raw = Buffer.concat(chunks)
        const path = (req.url ?? '').split('?')[0]!
        const route = OWN.map((r) => ({ r, m: r.re.exec(path) })).find((x) => x.m !== null && x.r.method === req.method)
        if (!route) {
          // not one of ours: the roster port's stand-in serves it
          const fwd = http.request(`${fake.url}${req.url}`, { method: req.method, headers: req.headers }, (r2) => {
            res.writeHead(r2.statusCode ?? 502, r2.headers)
            r2.pipe(res)
          })
          fwd.on('error', () => res.destroy())
          fwd.end(raw)
          return
        }
        let body: Record<string, unknown> = {}
        try {
          body = JSON.parse(raw.toString('utf8') || '{}') as Record<string, unknown>
        } catch {
          /* an empty body */
        }
        const op = route.r.op
        calls.push({
          op,
          method: req.method!,
          path,
          body,
          headers: { host: req.headers.host, xForwardedHost: req.headers['x-forwarded-host'] as string | undefined, xProxyTrust: req.headers['x-proxy-trust'] as string | undefined, authorization: req.headers.authorization, contentType: req.headers['content-type'] },
        })
        const problem = (status: number, type: string) => {
          res.statusCode = status
          res.setHeader('content-type', 'application/problem+json')
          res.end(JSON.stringify({ type: `urn:gremion:problem:${type}`, title: TITLES[status] ?? 'Error', status, detail: 'scripted' }))
        }
        // a body that carries a content-type but no content is a 400 at the real service
        if (raw.length === 0 && req.headers['content-type']) return problem(400, 'validation-failed')
        const invalid = bodyValidator(op)(body)
        if (invalid !== null) return problem(400, 'validation-failed')
        const fault = once.get(op)?.shift() ?? standing.get(op)
        if (fault?.kind === 'problem') return problem(fault.status, fault.type)
        if (fault?.kind === 'hang') return
        try {
          const out = await kernelWrite((tx) => serve(op, route.m![1], body, req.headers.authorization, tx), { db: pool })
          if ('problem' in out) return problem(out.problem[0], out.problem[1])
          if (fault?.kind === 'commit_then_drop') {
            req.socket.destroy()
            return
          }
          res.statusCode = out.status
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify(fault?.kind === 'garbage' ? { nonsense: true } : out.body))
        } catch (err) {
          const code = (err as { code?: string }).code
          if (code !== undefined && /^(23|55)/.test(code)) return problem(422, 'constraint')
          problem(500, 'internal')
        }
      })()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    calls,
    forwarded: fake.calls,
    fake,
    script: (op, fault) => once.set(op, [...(once.get(op) ?? []), fault]),
    always: (op, fault) => (fault === null ? standing.delete(op) : standing.set(op, fault)),
    async close() {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
      await fake.close()
      evictTenantPool(poolId)
    },
  }
}
