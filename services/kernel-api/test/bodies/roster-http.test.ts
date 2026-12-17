// usermgmt U8: the `roster` operations over the REAL app (tenancy hook, response contract) with a scripted tenant database, no
// PostgreSQL. What is held here:
//   * the spec carries the ten operations, each a bearer-only person write (a module caller is refused 403 before any handler runs);
//   * a malformed or unknown-field body is 400 before anything is read or written (the spec is the input contract);
//   * under the unwired authorizer (default deny) every write is 403 problem+json and NOTHING is written (no INSERT, no UPDATE);
//   * a token that belongs to no active person is refused before the authorizer is asked;
//   * the stable problem types (GrantError and the database's refusals) are what the wire answers, never a 5xx.
// The behaviour behind the authorizer (fence, scope form, end now, ledger) is test/authz/roster.int.test.ts, on a real database.
import { listOperations, inlineRefs, loadSpec } from '@gremion/fastify-service-template'
import type { Sql } from '@gremion/db'
import { describe, expect, it } from 'vitest'
import { SPEC_URL } from '../../src/app/build.ts'
import { buildResponseContract, checkResponse } from '../../src/app/response-contract.ts'
import { GrantError } from '../../src/authz/errors.ts'
import type { WriteAuthorizer } from '../../src/bodies/authz.ts'
import { BodiesError } from '../../src/bodies/errors.ts'
import { A_HOST, appWith, edge, world } from '../harness/fakes.ts'
import { normalise, type RecordedQuery } from '../harness/query-recorder.ts'

const doc = inlineRefs(loadSpec(SPEC_URL))
const contract = buildResponseContract(doc)
const ROSTER = ['correctMembership', 'createOrgUnit', 'createSeat', 'endMembership', 'endTenure', 'endTenuresBulk', 'ensurePerson', 'startTenure', 'updateOrgUnit', 'updateSeat']
const U = (n: number) => `0192f0c1-2b3c-7d4e-8f00-00000000${String(n).padStart(4, '0')}`
const BODY = U(1)
const UNIT = U(2)
const PERSON = U(3)
const SEAT = U(4)
const MEMBERSHIP = U(5)
const TENURE = U(6)

type Answer = (text: string, params: unknown[]) => unknown[] | undefined
function scripted(records: RecordedQuery[], answer: Answer): Sql {
  const tx = (strings: TemplateStringsArray, ...params: unknown[]) => {
    const text = normalise(strings.map((s, i) => (i === 0 ? s : `$${i}${s}`)).join(''))
    records.push({ text, params })
    if (text.startsWith('SELECT set_config')) return Promise.resolve([{ set_config: params[0] }])
    const rows = answer(text, params)
    if (!rows) throw new Error(`unscripted query: ${text}`)
    return Promise.resolve(rows)
  }
  const sql = Object.assign(tx, { begin: async (fn: (t: unknown) => Promise<unknown>) => fn(tx), end: async () => {}, array: (a: unknown[]) => a })
  return sql as unknown as Sql
}

/** Just enough rows for each operation to reach its authority question. */
const rows: Answer = (text, params) => {
  if (text.includes('SELECT person_id FROM idt.person WHERE customer_id')) return params.includes('person-1') ? [{ person_id: PERSON }] : []
  if (text.includes('FROM idt.org_unit WHERE customer_id')) return [{ body_id: BODY, kind_key: 'committee', name: 'N', parent_org_unit_id: null, member_role_key: null, state: 'active', row_version: 1 }]
  if (text.includes('FROM idt.seat WHERE customer_id')) return [{ body_id: BODY, org_unit_id: UNIT, title: 'T', grace_days: 14, conferred_role_key: null, state: 'active', holder_cardinality: 'single', seat_kind: 'office', row_version: 1 }]
  if (text.includes('FROM idt.membership WHERE customer_id')) return [{ body_id: BODY, org_unit_id: UNIT, person_id: U(9), participation_kind: 'elected_member', voting: true, valid_from: '2026-01-01', valid_until: null, wahlperiode_id: null, row_version: 1, end_reason: null }]
  if (text.includes('FROM idt.tenure t JOIN idt.seat s')) return [{ tenure_id: TENURE, body_id: BODY, org_unit_id: UNIT, seat_id: SEAT, person_id: U(9), ended_on: null, seat_kind: 'office', starts_on: '2026-01-01' }]
  return undefined
}

function setup(over: { authorizer?: WriteAuthorizer; answer?: Answer } = {}) {
  const records: RecordedQuery[] = []
  const w = world()
  const { app } = appWith(w, { tenantDb: { sqlFor: async () => scripted(records, over.answer ?? rows) }, ...(over.authorizer ? { authorizer: over.authorizer } : {}) })
  return { app, records }
}

const REQUESTS: Record<string, { method: 'POST' | 'PATCH'; url: string; payload: Record<string, unknown> }> = {
  ensurePerson: { method: 'POST', url: '/api/v1/persons/ensure', payload: { idpSubject: 's', displayName: 'N', email: 'n@example.org' } },
  createOrgUnit: { method: 'POST', url: `/api/v1/bodies/${BODY}/org-units`, payload: { kindKey: 'committee', name: 'N', appUnitId: U(7) } },
  updateOrgUnit: { method: 'PATCH', url: `/api/v1/org-units/${UNIT}`, payload: { name: 'N' } },
  createSeat: { method: 'POST', url: `/api/v1/bodies/${BODY}/seats`, payload: { orgUnitId: UNIT, title: 'T', seatKind: 'office', fillMode: 'appointment', voting: false } },
  updateSeat: { method: 'PATCH', url: `/api/v1/seats/${SEAT}`, payload: { title: 'T2' } },
  correctMembership: { method: 'PATCH', url: `/api/v1/memberships/${MEMBERSHIP}`, payload: { voting: false } },
  endMembership: { method: 'POST', url: `/api/v1/memberships/${MEMBERSHIP}/end`, payload: { endReason: 'resigned', now: true } },
  startTenure: { method: 'POST', url: `/api/v1/seats/${SEAT}/tenures`, payload: { personId: PERSON, startsOn: '2026-01-01', source: 'appointment' } },
  endTenure: { method: 'POST', url: `/api/v1/tenures/${TENURE}/end`, payload: { endReason: 'term_end', now: true } },
  endTenuresBulk: { method: 'POST', url: '/api/v1/tenures/end-bulk', payload: { tenureIds: [TENURE], now: true } },
}
const run = (app: ReturnType<typeof setup>['app'], op: string, payload?: unknown, headers = edge(A_HOST, 'token-a')) => {
  const r = REQUESTS[op]!
  return app.inject({ method: r.method, url: r.url, headers, payload: (payload ?? r.payload) as object })
}

describe('the roster operations of the spec', () => {
  it('are the ten person writes of the roster tag, bearer only', () => {
    const ops = listOperations(doc).filter((o) => (o.operation as { tags?: string[] }).tags?.includes('roster'))
    expect(ops.map((o) => String(o.operationId)).sort()).toEqual([...ROSTER].sort())
    for (const o of ops) expect((o.operation as { security?: unknown[] }).security, o.operationId).toEqual([{ bearer: [] }])
  })

  it('every one of them declares the problem answers its refusals use (401, 403, 409, 422 beside 400, 404, 500, 503)', () => {
    for (const o of listOperations(doc).filter((x) => (x.operation as { tags?: string[] }).tags?.includes('roster'))) {
      const codes = Object.keys((o.operation as { responses: object }).responses)
      for (const c of ['400', '401', '403', '404', '409', '422', '500', '503']) expect(codes, `${o.operationId} ${c}`).toContain(c)
    }
  })

  it('a module caller is refused 403 on every one of them before a handler runs, and nothing is read', async () => {
    const { app, records } = setup()
    const headers = { 'x-gremion-module': 'calendar', 'x-internal-auth': 'calendar-module-secret-0123456789', 'x-tenant-id': '0192f0c1-2b3c-7d4e-8f00-1122334455aa' }
    for (const op of ROSTER) expect((await run(app, op, undefined, headers as never)).statusCode, op).toBe(403)
    expect(records).toHaveLength(0)
    await app.close()
  })

  it('a body the spec does not allow is 400 before anything is read: a missing field, an undeclared one, a list that is too long, a bad id', async () => {
    const { app, records } = setup()
    const bad: [string, unknown][] = [
      ['createOrgUnit', { kindKey: 'committee', name: 'N' }],
      ['createOrgUnit', { kindKey: 'committee', name: 'N', appUnitId: U(7), customerId: U(8) }],
      ['createOrgUnit', { kindKey: 'committee', name: 'N', appUnitId: U(7), orgUnitId: '0192f0c1-2b3c-4d4e-8f00-000000000001' }],
      ['updateOrgUnit', {}],
      ['updateOrgUnit', { state: 'active' }],
      ['createSeat', { title: 'T', seatKind: 'office', fillMode: 'appointment', voting: false }],
      ['createSeat', { orgUnitId: UNIT, title: 'T', seatKind: 'office', fillMode: 'appointment', voting: false, graceDays: 91 }],
      ['updateSeat', {}],
      ['correctMembership', {}],
      ['correctMembership', { voting: true, basis: { kind: 'rumour' } }],
      ['endMembership', { endReason: 'rumour', now: true }],
      ['startTenure', { personId: PERSON, startsOn: '2026-01-01' }],
      ['startTenure', { personId: 'nope', startsOn: '2026-01-01', source: 'appointment' }],
      ['endTenure', { endReason: 'rumour' }],
      ['endTenuresBulk', { tenureIds: [] }],
      ['endTenuresBulk', { tenureIds: Array.from({ length: 201 }, () => TENURE) }],
      ['ensurePerson', { idpSubject: 's', displayName: 'N', email: 'not an address' }],
    ]
    for (const [op, payload] of bad) expect((await run(app, op, payload)).statusCode, `${op} ${JSON.stringify(payload).slice(0, 60)}`).toBe(400)
    expect(records.filter((r) => /^(INSERT|UPDATE|DELETE)/.test(r.text))).toEqual([])
    await app.close()
  })

  it('under the unwired authorizer (default deny) every write is 403 problem+json and nothing is written', async () => {
    const { app, records } = setup()
    for (const op of ROSTER) {
      const res = await run(app, op)
      expect(res.statusCode, `${op}: ${res.body}`).toBe(403)
      expect(res.headers['content-type']).toMatch(/problem\+json/)
      const v = checkResponse(contract, op, 403, 'application/problem+json', JSON.parse(res.body))
      expect(v, `${op}: ${JSON.stringify(v?.problems)}`).toBeNull()
    }
    expect(records.filter((r) => /^(INSERT|UPDATE|DELETE)/.test(r.text))).toEqual([])
    await app.close()
  })

  it('a token that belongs to no active person is 403 no-person, before the authorizer is asked', async () => {
    let asked = 0
    const { app } = setup({ answer: () => [], authorizer: { authorize: async () => { asked++; return true } } })
    for (const op of ROSTER) {
      const res = await run(app, op)
      expect([res.statusCode, res.json().type], op).toEqual([403, 'urn:gremion:problem:no-person'])
    }
    expect(asked).toBe(0)
    await app.close()
  })

  it('the refusals of the domain are answered with their stable type and status, never a 5xx', async () => {
    const cases: [unknown, number, string][] = [
      [new GrantError('self_grant'), 403, 'self-grant'],
      [new GrantError('unit_scope'), 403, 'unit-scope'],
      [new GrantError('admin_reach'), 403, 'admin-reach'],
      [new GrantError('basis_required'), 422, 'basis-required'],
      [new GrantError('same_day_restart'), 409, 'same-day-restart'],
      [new GrantError('unit_required'), 422, 'unit-required'],
      [new GrantError('seat_bundle_invalid'), 422, 'seat-bundle-invalid'],
      [new GrantError('unit_member_role_invalid'), 422, 'unit-member-role-invalid'],
      [new GrantError('statute_bound_refused'), 422, 'statute-bound-refused'],
      [new GrantError('role_owner_scope'), 422, 'role-owner-scope'],
      [new GrantError('last_council_admin'), 409, 'last-council-admin'],
      [new GrantError('insufficient_user_authentication'), 401, 'insufficient-user-authentication'],
      [new BodiesError('INVALID', 'x', 'membership_voting_check'), 422, 'voting-not-allowed'],
      [new BodiesError('CONFLICT', 'x'), 409, 'conflict'],
      [new BodiesError('NOT_FOUND', 'x'), 404, 'not-found'],
    ]
    for (const [err, status, name] of cases) {
      const { app } = setup({ authorizer: { authorize: async () => { throw err } } })
      const res = await run(app, 'createOrgUnit')
      expect([res.statusCode, res.json().type], name).toEqual([status, `urn:gremion:problem:${name}`])
      await app.close()
    }
    // a fault in this process is a 500 with no cause on the wire, the store being unreachable a 503
    const boom = setup({ authorizer: { authorize: async () => { throw new Error('secret detail') } } })
    const res = await run(boom.app, 'createOrgUnit')
    expect(res.statusCode).toBe(500)
    expect(res.body).not.toMatch(/secret detail/)
    const down = setup({ authorizer: { authorize: async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) } } })
    expect((await run(down.app, 'createOrgUnit')).statusCode).toBe(503)
    await boom.app.close()
    await down.app.close()
  })

  it('the suite is not vacuous: every roster operation of the spec was exercised here', () => {
    expect(Object.keys(REQUESTS).sort()).toEqual([...ROSTER].sort())
  })
})
