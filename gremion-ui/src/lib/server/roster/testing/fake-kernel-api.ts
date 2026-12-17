// A stand-in for the kernel API, over a real HTTP socket, for the integration tests of the roster WRITE port (user management, U10a). Test code only.
//
// It answers the operations of kernel-writes.ts and does what the real kernel does to the kernel model (`idt.*`), through the system writer and
// plain SQL, so the port's own reads see the result. It does NOT re-implement the kernel's rights: a test scripts the refusals it wants
// (`script`), and `stepUp` makes every office write answer the fresh-login problem. It records every request (method, path, body, the headers
// the kernel looks at), and can: answer a problem, hang, delay behind a gate, or COMMIT AND DROP THE CONNECTION (the answer is lost).
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { evictTenantPool, getPoolForTenant } from '../../db/pool-registry'
import { requireTenant } from '../../tenant/context'
import { kernelWrite, systemWriter, type KernelTx } from '../system-writer'

export interface RecordedCall {
  op: string
  method: string
  path: string
  body: Record<string, unknown>
  headers: { host?: string; xForwardedHost?: string; xProxyTrust?: string; authorization?: string }
}

export type Fault =
  | { kind: 'problem'; status: number; type: string }
  /** the answer never comes */
  | { kind: 'hang' }
  /** this call is served normally (it only takes its place in the queue: a test that needs the SECOND call of an operation to meet a fault scripts `pass` first) */
  | { kind: 'pass' }
  /** the write is committed, the connection is dropped: the answer is lost */
  | { kind: 'commit_then_drop' }
  /** the write is committed and the answer is a problem anyway (the real wrapper answers `customer-unavailable` 503 when its connection broke AT the commit) */
  | { kind: 'commit_then_problem'; status: number; type: string }
  /** the request waits until the gate opens, then is served normally - or, with `afterGate`, meets that fault instead */
  | { kind: 'gate'; arrived: () => void; wait: Promise<void>; afterGate?: Fault }

// Every request body is checked against the schema of services/kernel-api/openapi/kernel-core.json, like the real service does (additionalProperties
// false): a body the port builds that the contract does not declare is a 400 here, so a test over the port proves the wire and not only the stand-in.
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

const ROUTES: { op: string; method: string; re: RegExp }[] = [
  { op: 'createBody', method: 'POST', re: /^\/api\/v1\/bodies$/ },
  { op: 'createOrgUnit', method: 'POST', re: /^\/api\/v1\/bodies\/([^/]+)\/org-units$/ },
  { op: 'updateOrgUnit', method: 'PATCH', re: /^\/api\/v1\/org-units\/([^/]+)$/ },
  { op: 'createSeat', method: 'POST', re: /^\/api\/v1\/bodies\/([^/]+)\/seats$/ },
  { op: 'updateSeat', method: 'PATCH', re: /^\/api\/v1\/seats\/([^/]+)$/ },
  { op: 'startMembership', method: 'POST', re: /^\/api\/v1\/bodies\/([^/]+)\/memberships$/ },
  { op: 'correctMembership', method: 'PATCH', re: /^\/api\/v1\/memberships\/([^/]+)$/ },
  { op: 'endMembership', method: 'POST', re: /^\/api\/v1\/memberships\/([^/]+)\/end$/ },
  { op: 'startTenure', method: 'POST', re: /^\/api\/v1\/seats\/([^/]+)\/tenures$/ },
  { op: 'endTenure', method: 'POST', re: /^\/api\/v1\/tenures\/([^/]+)\/end$/ },
  { op: 'endTenuresBulk', method: 'POST', re: /^\/api\/v1\/tenures\/end-bulk$/ },
  { op: 'ensurePerson', method: 'POST', re: /^\/api\/v1\/persons\/ensure$/ },
]

const PROBLEM_TITLES: Record<number, string> = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 422: 'Unprocessable Entity', 500: 'Internal Server Error', 503: 'Service Unavailable' }

export interface FakeKernel {
  url: string
  calls: RecordedCall[]
  /** the next call of `op` meets this fault (once) */
  script(op: string, fault: Fault): void
  /** every startTenure, endTenure and endTenuresBulk answers the fresh-login problem (a privileged office) while true */
  stepUp: boolean
  close(): Promise<void>
}

const one = async <T>(q: Promise<unknown>): Promise<T> => ((await q) as T[])[0] as T

export async function startFakeKernel(): Promise<FakeKernel> {
  const calls: RecordedCall[] = []
  const faults = new Map<string, Fault[]>()
  const state = { stepUp: false }
  // the real kernel has a pool of its own: on the app's pool a test that holds every app connection would starve the stand-in as well
  const tenant = requireTenant()
  const poolId = `fake-kernel-${tenant.id}-${Math.random().toString(36).slice(2)}`
  const pool = getPoolForTenant({ id: poolId, dbUrl: tenant.dbUrl, dbMax: 8, dbPrepare: tenant.dbPrepare })

  async function serve(op: string, id: string | undefined, b: Record<string, unknown>, tx: KernelTx): Promise<{ status: number; body: unknown }> {
    const w = systemWriter(tx)
    switch (op) {
      case 'ensurePerson': {
        const p = await w.ensurePersonDetailed(String(b.idpSubject), { name: String(b.displayName), email: String(b.email) })
        const row = await one<{ account_state: string; row_version: number }>(tx`SELECT account_state, row_version::int FROM idt.person WHERE person_id = ${p.personId}`)
        return { status: p.created ? 201 : 200, body: { personId: p.personId, accountState: row.account_state, created: p.created, rowVersion: row.row_version } }
      }
      case 'createBody': {
        const bodyId = await w.ensureBody({ appRootId: randomUUID(), kindKey: String(b.kindKey), name: String(b.name) })
        return { status: 201, body: { id: bodyId, rowVersion: 1 } }
      }
      case 'createOrgUnit': {
        const customerId = requireTenant().id
        const r = await one<{ org_unit_id: string }>(tx`
          INSERT INTO idt.org_unit (org_unit_id, customer_id, body_id, parent_org_unit_id, kind_key, name, app_unit_id, created_by_kind, updated_by_kind)
          VALUES (${(b.orgUnitId as string | undefined) ?? randomUUID()}, ${customerId}, ${id!}, ${(b.parentOrgUnitId as string | null | undefined) ?? null}, ${String(b.kindKey)}, ${String(b.name)}, ${String(b.appUnitId)}, 'system', 'system')
          RETURNING org_unit_id`)
        return { status: 201, body: { id: r.org_unit_id, rowVersion: 1 } }
      }
      case 'updateOrgUnit': {
        if (b.state === 'archived') {
          await tx`UPDATE idt.membership SET valid_until = current_date, ended_at = now(), end_reason = 'removed' WHERE org_unit_id = ${id!} AND idt.is_live(valid_from, valid_until, ended_at)`
          await tx`UPDATE idt.tenure t SET ended_on = current_date, ended_at = now(), end_reason = 'removed' FROM idt.seat s WHERE s.seat_id = t.seat_id AND s.org_unit_id = ${id!} AND t.ended_on IS NULL`
          await tx`UPDATE idt.seat SET state = 'retired', retired_at = now() WHERE org_unit_id = ${id!} AND state = 'active'`
          await tx`UPDATE idt.org_unit SET state = 'archived', archived_at = now() WHERE org_unit_id = ${id!}`
        }
        if (typeof b.name === 'string') await tx`UPDATE idt.org_unit SET name = ${b.name} WHERE org_unit_id = ${id!}`
        // the real kernel writes the parent as given; the database refuses a cycle and a parent of another body (a 422 `constraint` here)
        if ('parentOrgUnitId' in b) await tx`UPDATE idt.org_unit SET parent_org_unit_id = ${(b.parentOrgUnitId as string | null) ?? null} WHERE org_unit_id = ${id!}`
        if ('memberRoleKey' in b) await tx`UPDATE idt.org_unit SET member_role_key = ${(b.memberRoleKey as string | null) ?? null} WHERE org_unit_id = ${id!}`
        return { status: 200, body: { id: id!, rowVersion: 2 } }
      }
      case 'createSeat': {
        const roleKey = `ofc_${randomUUID().replace(/-/g, '').slice(0, 12)}`
        const s = await w.upsertSeat({ appSeatId: null, bodyId: id!, unitId: String(b.orgUnitId), title: String(b.title), fillMode: b.fillMode === 'direct_election' ? 'direct_election' : 'appointment', graceDays: Number(b.graceDays ?? 14), roleKey })
        return { status: 201, body: { id: s.seatId, rowVersion: 1, conferredRoleKey: roleKey } }
      }
      case 'startMembership': {
        const m = await w.startMembership({ bodyId: id!, unitId: (b.orgUnitId as string | null) ?? null, personId: String(b.personId), kind: b.participationKind as never, voting: Boolean(b.voting), validFrom: String(b.validFrom), source: 'admin' })
        if (typeof b.validUntil === 'string') await tx`UPDATE idt.membership SET valid_until = ${b.validUntil}::date WHERE membership_id = ${m.membershipId}`
        return { status: 201, body: { id: m.membershipId, rowVersion: 1 } }
      }
      case 'correctMembership': {
        const m = await one<{ participation_kind: string }>(tx`SELECT participation_kind FROM idt.membership WHERE membership_id = ${id!}`)
        const kind = b.voting === true && m.participation_kind === 'non_voting_helper' ? 'initiative_member' : b.voting === false && m.participation_kind === 'initiative_member' ? 'non_voting_helper' : m.participation_kind
        if ('voting' in b) await tx`UPDATE idt.membership SET voting = ${Boolean(b.voting)}, participation_kind = ${kind} WHERE membership_id = ${id!}`
        if (typeof b.validFrom === 'string') await tx`UPDATE idt.membership SET valid_from = ${b.validFrom}::date WHERE membership_id = ${id!}`
        if ('validUntil' in b) await tx`UPDATE idt.membership SET valid_until = ${(b.validUntil as string | null) ?? null}::date WHERE membership_id = ${id!}`
        return { status: 200, body: { id: id!, rowVersion: 2 } }
      }
      case 'endMembership': {
        await w.endMembership(id!, { reason: ((b.endReason as string | undefined) ?? 'removed') as never, now: b.now === true })
        return { status: 200, body: { id: id!, rowVersion: 3 } }
      }
      case 'startTenure': {
        const seat = await one<{ body_id: string; org_unit_id: string }>(tx`SELECT body_id, org_unit_id FROM idt.seat WHERE seat_id = ${id!}`)
        // `succession` hands a single-holder seat over (services/kernel-api/src/bodies/people.ts startTenure): the seat's open holder (ended_on IS NULL)
        // ends the day BEFORE the new start in the same transaction, WHATEVER his own planned end was (no cap); one that started after that day is the
        // refusal `same_day_restart`. An OMITTED `succession` means TRUE: the handler says `b.succession ?? true` (services/kernel-api/src/handlers/roster.ts,
        // and the default of kernel-core.json). With `succession: false` nobody is ended and an overlapping open holder meets the database's own constraint.
        if ((b.succession ?? true) === true) {
          const prev = (await tx`SELECT tenure_id::text AS tenure_id, starts_on::text AS starts_on, (${String(b.startsOn)}::date - 1)::text AS ended_day FROM idt.tenure WHERE seat_id = ${id!} AND ended_on IS NULL FOR UPDATE`) as unknown as { tenure_id: string; starts_on: string; ended_day: string }[]
          if (prev[0]) {
            if (prev[0].starts_on > prev[0].ended_day) return { status: 409, body: { type: 'urn:gremion:problem:same-day-restart', title: 'Conflict', status: 409, detail: 'scripted' } }
            await tx`UPDATE idt.tenure SET ended_on = ${prev[0].ended_day}::date, end_reason = 'succeeded' WHERE tenure_id = ${prev[0].tenure_id}::uuid`
          }
        }
        const t = await w.startTenure({ bodyId: seat.body_id, seatId: id!, personId: String(b.personId), startsOn: String(b.startsOn), plannedEndOn: (b.plannedEndOn as string | null | undefined) ?? null, source: b.source === 'election' ? 'election' : 'appointment', electionRef: (b.mandateBeschlussRef as string | null | undefined) ?? null })
        return { status: 201, body: { id: t.tenureId, rowVersion: 1, changeId: randomUUID() } }
      }
      case 'endTenure': {
        const t = await one<{ body_id: string; person_id: string; org_unit_id: string }>(tx`SELECT t.body_id, t.person_id, s.org_unit_id FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id WHERE t.tenure_id = ${id!}`)
        // a planned end (`endedOn`) is the last day of the tenure; `now` ends it at once
        await w.endTenure(id!, typeof b.endedOn === 'string' ? { reason: ((b.endReason as string | undefined) ?? 'removed') as never, on: b.endedOn } : { reason: ((b.endReason as string | undefined) ?? 'removed') as never, now: b.now === true })
        const basis = b.basis as { note?: string; kind?: string } | undefined
        const changeId = await w.recordChange({ bodyId: t.body_id, unitId: t.org_unit_id, kind: 'office_end', personId: t.person_id, tenureId: id!, ...(basis?.note ? { basis: { kind: (basis.kind ?? 'paper') as never, note: basis.note } } : {}) })
        return { status: 200, body: { id: id!, rowVersion: 3, changeId } }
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
        const path = (req.url ?? '').split('?')[0]!
        const route = ROUTES.map((r) => ({ r, m: r.re.exec(path) })).find((x) => x.m !== null && x.r.method === req.method)
        if (!route) {
          res.statusCode = 404
          res.end()
          return
        }
        let body: Record<string, unknown> = {}
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>
        } catch {
          /* an empty body */
        }
        const op = route.r.op
        calls.push({
          op,
          method: req.method!,
          path,
          body,
          headers: { host: req.headers.host, xForwardedHost: req.headers['x-forwarded-host'] as string | undefined, xProxyTrust: req.headers['x-proxy-trust'] as string | undefined, authorization: req.headers.authorization },
        })
        const invalid = bodyValidator(op)(body)
        const problem = (status: number, type: string) => {
          res.statusCode = status
          res.setHeader('content-type', 'application/problem+json')
          res.end(JSON.stringify({ type: `urn:gremion:problem:${type}`, title: PROBLEM_TITLES[status] ?? 'Error', status, detail: 'scripted' }))
        }
        if (invalid !== null) return problem(400, 'validation-failed')
        if (state.stepUp && ['startTenure', 'endTenure', 'endTenuresBulk', 'updateSeat'].includes(op)) return problem(401, 'insufficient-user-authentication')
        const fault = faults.get(op)?.shift()
        if (fault?.kind === 'problem') return problem(fault.status, fault.type)
        if (fault?.kind === 'hang') return
        if (fault?.kind === 'gate') {
          fault.arrived()
          await fault.wait
          if (fault.afterGate?.kind === 'problem') return problem(fault.afterGate.status, fault.afterGate.type)
        }
        try {
          const out = await kernelWrite((tx) => serve(op, route.m![1], body, tx), { db: pool })
          if (fault?.kind === 'commit_then_drop') {
            req.socket.destroy()
            return
          }
          if (fault?.kind === 'commit_then_problem') return problem(fault.status, fault.type)
          res.statusCode = out.status
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify(out.body))
        } catch (err) {
          // a refusal of the database is a 422, like the kernel's constraint mapping; anything else a 500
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
    script: (op, fault) => faults.set(op, [...(faults.get(op) ?? []), fault]),
    get stepUp() {
      return state.stepUp
    },
    set stepUp(v: boolean) {
      state.stepUp = v
    },
    async close() {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
      evictTenantPool(poolId)
    },
  }
}
