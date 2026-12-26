// The rights routes of the members admin API (user management, U17; Review Focus 3) against the app database, the kernel model AND a stand-in kernel on a
// real socket, with the REAL shared check (no mock of checkRight, can() or kernelRead). The caller is always a person: a customer-wide admin (a grant in
// the administration body), a committee admin (a body_admin grant restricted to one committee), or somebody who holds nothing.
//
// The stand-in does the writes to idt that the real kernel would (so can() sees them on the next request) and keeps NO guardrail of its own: a refusal is
// SCRIPTED, and these tests pin that the app passes it on 1:1 as `problem`, audits it once as `<field>.refused`, and never turns a kernel text into a page text.
// The shared test database: every file runs one after another against ONE database; the world rebuilds the kernel model and leaves no flag behind.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { can } from '$lib/rights/can'
import { getDb } from '$lib/server/db'
import { resetRolloutCacheForTest, setRollout } from '$lib/server/rollout'
import { portCreateRole, portDeps } from '$lib/server/roster/kernel-port'
import { kernelRead } from '$lib/server/roster/kernel-read'
import { kernelWrite } from '$lib/server/roster/system-writer'
import { ProjectionError } from '$lib/server/roster/realm-projection'
import { startRightsWorld, type Person, type RightsWorld, type Unit } from '$lib/server/members-admin/testing/world'
import { RosterPortError } from '$lib/server/roster/write-fence'
import { auditSeam } from '$lib/server/members-admin/audit'
import { officeGroups, officeReads } from '$lib/server/members-admin/offices'
import { _resetRuntimeRegistryForTests, registerRoleGroupGrantResolver } from '$lib/server/modules/runtime-registry'
import { peopleDeps } from '$lib/server/members-admin/people'
import { commit } from '$lib/server/members-admin/flow'

import { GET as rolesGET, POST as rolesPOST } from './roles/+server'
import { PATCH as rolePATCH } from './roles/[key]/+server'
import { POST as roleRetire } from './roles/[key]/retire/+server'
import { GET as officesGET, POST as officesPOST } from './offices/+server'
import { PATCH as officePATCH } from './offices/[id]/+server'
import { GET as grantsGET, POST as grantsPOST } from './grants/+server'
import { POST as grantRevoke } from './grants/[id]/revoke/+server'
import { POST as revokeAll } from './grants/revoke-all/+server'
import { DELETE as adminsDELETE, GET as adminsGET, POST as adminsPOST } from './admins/+server'
import { PATCH as votingPATCH } from './memberships/[id]/voting/+server'
import { POST as endBulk } from './tenures/end-bulk/+server'
import { GET as assignableGET } from './assignable/+server'
import { GET as auditGET } from './audit/+server'
import { PATCH as memberRolePATCH } from './groups/[unitId]/member-role/+server'

let w: RightsWorld
const now = () => Math.floor(Date.now() / 1000)
type Handler = (e: never) => Promise<Response>
interface Opts {
  body?: unknown
  params?: Record<string, string>
  query?: string
  loa?: number
  authTime?: number
}

/** Calls a route handler as `p` (null: nobody signed in), inside a request of that person (token and tenant host). */
async function call(handler: unknown, p: Person | null, path: string, o: Opts = {}, method = 'POST'): Promise<Response> {
  const user = p === null ? null : { id: p.sub, roles: [], groups: [], loa: o.loa ?? 2, authTime: o.authTime ?? now(), signInAt: now() }
  const url = `http://localhost${path}${o.query ?? ''}`
  const event = {
    locals: { user },
    params: o.params ?? {},
    url: new URL(url),
    request: new Request(url, { method, headers: { 'content-type': 'application/json' }, ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }) }),
  }
  return w.as(p?.sub ?? randomUUID(), () => (handler as Handler)(event as never))
}
const json = async (r: Response) => (await r.json()) as Record<string, unknown> & { data?: any; warnings?: { code: string; detail?: string }[] }

// the audit trail is shared by every file of the suite: only what this test wrote counts
let floor = 0
const audits = async (field: string) =>
  (await getDb()`SELECT user_id, field, new_value FROM audit_log WHERE field = ${field} AND id > ${floor} ORDER BY id`) as unknown as { user_id: string; field: string; new_value: string }[]
const auditCount = async () => Number(((await getDb()`SELECT count(*)::int AS n FROM audit_log WHERE id > ${floor}`) as unknown as { n: number }[])[0]!.n)
const tenureLive = (id: string) => kernelRead(async (tx) => ((await tx`SELECT 1 FROM idt.tenure WHERE tenure_id = ${id}::uuid AND idt.is_live(starts_on, ended_on, ended_at)`) as unknown as unknown[]).length > 0)
// ending offices in bulk names its written reason (the rule itself is pinned in lib/server/members-admin/terms.integration.test.ts)
const basis = { kind: 'decision', note: 'Beschluss 7' }

let council: Person
let u1: Unit
let u2: Unit
let admin1: Person
let nobody: Person
let target: Person

beforeEach(async () => {
  w = await startRightsWorld()
  floor = Number(((await getDb()`SELECT coalesce(max(id), 0)::int AS m FROM audit_log`) as unknown as { m: number }[])[0]!.m)
  council = await w.person({ role: 'council_admin' })
  u1 = await w.unit()
  u2 = await w.unit()
  admin1 = await w.person()
  await w.bodyAdmin(admin1, u1)
  nobody = await w.person()
  target = await w.person()
}, 120_000)
afterEach(async () => {
  await w?.close()
})

describe('the order of every route: signed in, roster.source, the right, validation, the kernel, the audit', () => {
  const ROUTES: [string, unknown, string, Opts, string][] = [
    ['roles POST', rolesPOST, '/api/rights/roles', { body: { labelDe: 'a', labelEn: 'a', capabilityKeys: [] } }, 'POST'],
    ['roles GET', rolesGET, '/api/rights/roles', {}, 'GET'],
    ['offices POST', officesPOST, '/api/rights/offices', { body: {} }, 'POST'],
    ['grants POST', grantsPOST, '/api/rights/grants', { body: {} }, 'POST'],
    ['admins POST', adminsPOST, '/api/rights/admins', { body: {} }, 'POST'],
    ['end-bulk', endBulk, '/api/rights/tenures/end-bulk', { body: { tenureIds: [] } }, 'POST'],
    ['audit', auditGET, '/api/rights/audit', {}, 'GET'],
    ['assignable', assignableGET, '/api/rights/assignable', {}, 'GET'],
    ['revoke-all', revokeAll, '/api/rights/grants/revoke-all', { body: {} }, 'POST'],
  ]

  it('nobody signed in: 403, nothing called, nothing audited', async () => {
    const before = await auditCount()
    for (const [name, h, path, o, method] of ROUTES) expect((await call(h, null, path, o, method)).status, name).toBe(403)
    expect(w.kernel.calls).toHaveLength(0)
    expect(await auditCount()).toBe(before)
  })

  it('while roster.source is app: 409 roster_not_cut_over FIRST, for an admin and for a person with no right alike; no kernel call, no audit entry', async () => {
    await setRollout('roster.source', 'app', 'test')
    resetRolloutCacheForTest()
    const before = await auditCount()
    for (const who of [council, nobody]) {
      for (const [name, h, path, o, method] of ROUTES) {
        const r = await call(h, who, path, o, method)
        expect([name, r.status]).toEqual([name, 409])
        expect(await json(r)).toMatchObject({ success: false, code: 'roster_not_cut_over' })
      }
    }
    expect(w.kernel.calls).toHaveLength(0)
    expect(await auditCount()).toBe(before)
  })

  it('the flag is read FRESH: a flip that committed a moment ago is seen although the process cache says kernel', async () => {
    expect((await call(rolesGET, council, '/api/rights/roles')).status).toBe(200)
    await getDb()`UPDATE rollout_flag SET value = 'app' WHERE key = 'roster.source'`
    const r = await call(rolesGET, council, '/api/rights/roles')
    expect(r.status).toBe(409)
  })

  it('a person with no right gets 403 forbidden on every route, and a malformed request of such a person is refused before it is looked at', async () => {
    for (const [name, h, path, o, method] of ROUTES) {
      const r = await call(h, nobody, path, o, method)
      expect([name, r.status]).toEqual([name, 403])
      expect(await json(r)).toMatchObject({ success: false, code: 'forbidden' })
    }
    expect(w.kernel.calls).toHaveLength(0)
  })
})

describe('a refusal is audited only for a request that was well formed', () => {
  it('a caller with no right: a well formed request leaves one `.refused` entry, a malformed one the same 403 and NO entry', async () => {
    const ok = await call(rolesPOST, nobody, '/api/rights/roles', { body: { unitId: u1.appUnitId, labelDe: 'a', labelEn: 'a', capabilityKeys: [] } })
    expect(ok.status).toBe(403)
    expect(await audits('role.create.refused')).toHaveLength(1)
    const before = await auditCount()
    for (const body of [{ nonsense: true }, { unitId: u1.appUnitId, labelDe: '', labelEn: 'a', capabilityKeys: [] }, { unitId: u1.appUnitId, labelDe: 'a', labelEn: 'a', capabilityKeys: 'x' }]) {
      const r = await call(rolesPOST, nobody, '/api/rights/roles', { body })
      expect([r.status, (await json(r)).code]).toEqual([403, 'forbidden'])
    }
    const other = await call(grantsPOST, nobody, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'nonsense', key: 'x' } })
    expect(other.status).toBe(403)
    const bulk = await call(endBulk, nobody, '/api/rights/tenures/end-bulk', { body: { tenureIds: 'x' } })
    expect(bulk.status).toBe(403)
    expect(await auditCount()).toBe(before)
    expect(w.kernel.calls).toHaveLength(0)
  })
})

describe('roles', () => {
  it('a committee admin of U1 posts a role for U2: 403 unit_scope, no kernel call, a role.create.refused entry with the code and none of success', async () => {
    const before = (await audits('role.create')).length
    const r = await call(rolesPOST, admin1, '/api/rights/roles', { body: { unitId: u2.appUnitId, labelDe: 'Kasse', labelEn: 'Cash', capabilityKeys: ['idt.members.view'] } })
    expect(r.status).toBe(403)
    expect(await json(r)).toMatchObject({ success: false, code: 'unit_scope' })
    expect(w.kernel.calls).toHaveLength(0)
    expect(await audits('role.create')).toHaveLength(before)
    const refused = await audits('role.create.refused')
    expect(refused).toHaveLength(1)
    expect(refused[0]).toMatchObject({ user_id: admin1.sub, new_value: `${u2.appUnitId}:unit_scope` })
  })

  it('a committee admin posts a customer-wide role (no unit): 403 unit_scope; a council admin may (201)', async () => {
    const body = { labelDe: 'Alle', labelEn: 'All', capabilityKeys: [] }
    expect((await json(await call(rolesPOST, admin1, '/api/rights/roles', { body }))).code).toBe('unit_scope')
    const ok = await call(rolesPOST, council, '/api/rights/roles', { body })
    expect(ok.status).toBe(201)
    expect((await json(ok)).data).toMatchObject({ scope: 'customer', unitId: null, state: 'active' })
  })

  it('in his own committee a committee admin makes a role (201): the kernel is asked with the KERNEL unit id, the answer speaks the APP unit id, the entry is `<app unit>:<key>:ok`', async () => {
    const r = await call(rolesPOST, admin1, '/api/rights/roles', { body: { unitId: u1.appUnitId, labelDe: 'Kasse', labelEn: 'Cash', capabilityKeys: ['idt.members.view'] } })
    expect(r.status).toBe(201)
    const data = (await json(r)).data
    expect(data).toMatchObject({ scope: 'unit', unitId: u1.appUnitId, rights: ['idt.members.view'], grantable: true })
    expect(w.kernel.calls).toHaveLength(1)
    expect(w.kernel.calls[0]).toMatchObject({ op: 'createRole', body: { unitId: u1.unitId } })
    const [entry] = await audits('role.create')
    expect(entry).toMatchObject({ user_id: admin1.sub, new_value: `${u1.appUnitId}:${data.key}:ok` })
    expect(entry!.new_value).not.toContain('@')
    expect(u1.appUnitId).not.toBe(u1.unitId)
  })

  it('a role key that belongs to another committee and a key nobody has are the same refusal (status, code, body), both for edit and retire', async () => {
    const mine = (await json(await call(rolesPOST, admin1, '/api/rights/roles', { body: { unitId: u1.appUnitId, labelDe: 'a', labelEn: 'a', capabilityKeys: [] } }))).data.key as string
    const theirs = (await json(await call(rolesPOST, council, '/api/rights/roles', { body: { unitId: u2.appUnitId, labelDe: 'b', labelEn: 'b', capabilityKeys: [] } }))).data.key as string
    w.kernel.calls.length = 0
    const foreign = await call(rolePATCH, admin1, `/api/rights/roles/${theirs}`, { params: { key: theirs }, body: { labelDe: 'x' } }, 'PATCH')
    const unknown = await call(rolePATCH, admin1, '/api/rights/roles/cr_000000000099', { params: { key: 'cr_000000000099' }, body: { labelDe: 'x' } }, 'PATCH')
    const malformed = await call(rolePATCH, admin1, '/api/rights/roles/..%2Fx', { params: { key: '../x' }, body: { labelDe: 'x' } }, 'PATCH')
    for (const r of [foreign, unknown, malformed]) expect(r.status).toBe(403)
    const bodies = await Promise.all([foreign, unknown, malformed].map(json))
    expect(bodies[0]).toEqual(bodies[1])
    expect(bodies[1]).toEqual(bodies[2])
    expect(bodies[0]).toMatchObject({ code: 'unit_scope' })
    const retire = await call(roleRetire, admin1, `/api/rights/roles/${theirs}/retire`, { params: { key: theirs } })
    expect(retire.status).toBe(403)
    expect(w.kernel.calls).toHaveLength(0)
    // and the own one works
    const ok = await call(rolePATCH, admin1, `/api/rights/roles/${mine}`, { params: { key: mine }, body: { labelDe: 'Neu', capabilityKeys: ['idt.members.view'] } }, 'PATCH')
    expect(ok.status).toBe(200)
    expect((await json(ok)).data).toMatchObject({ key: mine, labelDe: 'Neu', rights: ['idt.members.view'] })
    expect((await audits('role.update')).at(-1)!.new_value).toBe(`${u1.appUnitId}:${mine}:ok`)
    const retired = await call(roleRetire, admin1, `/api/rights/roles/${mine}/retire`, { params: { key: mine } })
    expect(retired.status).toBe(200)
    expect((await json(retired)).data).toMatchObject({ state: 'retired', grantable: false })
    expect((await audits('role.retire')).at(-1)!.new_value).toBe(`${u1.appUnitId}:${mine}:ok`)
  })

  it('a statute-bound key in a bundle is refused by the kernel (scripted) and passed on as statute_bound_refused / 422; it is never in `assignable`', async () => {
    w.kernel.script('createRole', { kind: 'problem', status: 422, type: 'statute-bound-refused' })
    const r = await call(rolesPOST, admin1, '/api/rights/roles', { body: { unitId: u1.appUnitId, labelDe: 'a', labelEn: 'a', capabilityKeys: ['gov.vote.cast'] } })
    expect(r.status).toBe(422)
    expect(await json(r)).toMatchObject({ success: false, code: 'statute_bound_refused', problem: 'statute_bound_refused' })
    expect((await audits('role.create.refused')).at(-1)).toMatchObject({ new_value: `${u1.appUnitId}:statute_bound_refused` })
    const list = (await json(await call(assignableGET, admin1, '/api/rights/assignable', { query: `?unitId=${u1.appUnitId}` }, 'GET'))).data as { key: string }[]
    expect(list.length).toBeGreaterThan(5)
    expect(list.map((x) => x.key)).not.toContain('gov.vote.cast')
  })

  it('the list serves a committee: its own roles and the built-in ones, never `initiative_lead`, no office bundle', async () => {
    await call(rolesPOST, admin1, '/api/rights/roles', { body: { unitId: u1.appUnitId, labelDe: 'Kasse', labelEn: 'Cash', capabilityKeys: [] } })
    await w.office(u1)
    const r = await call(rolesGET, admin1, '/api/rights/roles', { query: `?unitId=${u1.appUnitId}` }, 'GET')
    expect(r.status).toBe(200)
    const keys = ((await json(r)).data as { key: string; unitId: string | null }[]).map((x) => x.key)
    expect(keys.some((k) => k.startsWith('cr_'))).toBe(true)
    expect(keys).toContain('body_admin')
    expect(keys).not.toContain('initiative_lead')
    expect(keys.some((k) => k.startsWith('ofc_'))).toBe(false)
    // only the office bundles are left out: a role whose key merely starts like theirs is listed
    await kernelWrite(async (tx) => {
      await tx`INSERT INTO idt.role (role_key, customer_id, label_de, label_en, scope_level, privileged, capability_keys, owner_org_unit_id, origin, state, created_by_kind, updated_by_kind)
               VALUES ('ofcx_000000000001', idt.current_customer_id(), 'x', 'x', 'body', false, '{}', ${u1.unitId}, 'customer_defined', 'active', 'system', 'system')`
    })
    const wider = ((await json(await call(rolesGET, admin1, '/api/rights/roles', { query: `?unitId=${u1.appUnitId}` }, 'GET'))).data as { key: string }[]).map((x) => x.key)
    expect(wider).toContain('ofcx_000000000001')
    // the other committee's list is refused for a committee admin of U1; the customer-wide one too
    expect((await call(rolesGET, admin1, '/api/rights/roles', { query: `?unitId=${u2.appUnitId}` }, 'GET')).status).toBe(403)
    expect((await call(rolesGET, admin1, '/api/rights/roles', {}, 'GET')).status).toBe(403)
    expect(((await json(await call(rolesGET, council, '/api/rights/roles', {}, 'GET'))).data as unknown[]).length).toBeGreaterThan(5)
  })
})

describe('the kernel decides the guardrails: every answer is passed on 1:1, audited once as refused', () => {
  it.each([
    ['self_grant', 403, 'self-grant', 'right.grant'],
    ['admin_reach', 403, 'admin-reach', 'right.grant'],
    ['role_owner_scope', 422, 'role-owner-scope', 'role.grant'],
    ['granter_role_mismatch', 403, 'granter-role-mismatch', 'right.grant'],
    ['unknown_subject', 422, 'unknown-subject', 'right.grant'],
  ])('%s (%i) on a grant', async (code, status, type, field) => {
    w.kernel.script('issueAuthzGrant', { kind: 'problem', status, type })
    const kind = field === 'role.grant' ? 'role' : 'capability'
    const key = kind === 'role' ? 'member_x' : 'idt.members.view'
    const r = await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind, key } })
    expect(r.status).toBe(status)
    const body = await json(r)
    expect(body).toMatchObject({ success: false, code, problem: code })
    // the text of the page comes from the catalogue, never from the kernel
    expect(JSON.stringify(body)).not.toContain('scripted')
    const refused = await audits(`${field}.refused`)
    expect(refused).toHaveLength(1)
    expect(refused[0]!.new_value.endsWith(`:${code}`)).toBe(true)
    expect(refused[0]!.new_value.startsWith(`${u1.appUnitId}:`)).toBe(true)
    expect(await audits(field)).toHaveLength(0)
    expect(w.kernel.calls).toHaveLength(1)
  })

  it('last_council_admin on revoking an admin grant: 409, nothing projected, the refusal audited', async () => {
    const adminGrant = (await json(await call(adminsPOST, council, '/api/rights/admins', { body: { handle: target.handle, level: 'customer', role: 'it_admin' } }))).data.id as string
    w.projections.length = 0
    w.kernel.script('revokeAuthzGrant', { kind: 'problem', status: 409, type: 'last-council-admin' })
    const r = await call(adminsDELETE, council, '/api/rights/admins', { body: { grantId: adminGrant } }, 'DELETE')
    expect(r.status).toBe(409)
    expect(await json(r)).toMatchObject({ code: 'last_council_admin', problem: 'last_council_admin' })
    expect(w.projections).toHaveLength(0)
    expect((await audits('admin.revoke.refused')).at(-1)!.new_value.endsWith(':last_council_admin')).toBe(true)
  })

  it('role_vendor_immutable and role_in_use on role edits', async () => {
    const key = (await json(await call(rolesPOST, council, '/api/rights/roles', { body: { unitId: u1.appUnitId, labelDe: 'a', labelEn: 'a', capabilityKeys: [] } }))).data.key as string
    w.kernel.script('updateRole', { kind: 'problem', status: 403, type: 'role-vendor-immutable' })
    const r1 = await call(rolePATCH, council, `/api/rights/roles/${key}`, { params: { key }, body: { labelDe: 'x' } }, 'PATCH')
    expect([r1.status, (await json(r1)).problem]).toEqual([403, 'role_vendor_immutable'])
    w.kernel.script('retireRole', { kind: 'problem', status: 409, type: 'role-in-use' })
    const r2 = await call(roleRetire, council, `/api/rights/roles/${key}/retire`, { params: { key } })
    expect([r2.status, (await json(r2)).problem]).toEqual([409, 'role_in_use'])
  })

  it('a code of the kernel this layer has no text for answers as the generic failure but keeps its status and its problem name', async () => {
    w.kernel.script('createRole', { kind: 'problem', status: 418, type: 'teapot' })
    const r = await call(rolesPOST, council, '/api/rights/roles', { body: { labelDe: 'a', labelEn: 'a', capabilityKeys: [] } })
    expect(r.status).toBe(418)
    expect(await json(r)).toMatchObject({ success: false, code: 'failed', problem: 'kernel_problem' })
  })
})

describe('step-up, an unknown outcome, the fresh login', () => {
  it('an admin grant without a fresh second factor: 401 STEP_UP_REQUIRED, no audit entry of any kind, nothing projected, no group change; the repeat with a fresh token works', async () => {
    const before = await auditCount()
    w.kernel.script('issueAuthzGrant', { kind: 'problem', status: 401, type: 'insufficient-user-authentication' })
    const r = await call(adminsPOST, council, '/api/rights/admins', { body: { handle: target.handle, level: 'customer', role: 'council_admin' }, loa: 1 })
    expect(r.status).toBe(401)
    expect(await r.json()).toEqual({ error: 'STEP_UP_REQUIRED', requiredLoa: 2 })
    expect(await auditCount()).toBe(before)
    expect(w.projections).toHaveLength(0)
    const again = await call(adminsPOST, council, '/api/rights/admins', { body: { handle: target.handle, level: 'customer', role: 'council_admin' } })
    expect(again.status).toBe(201)
    expect(w.projections).toEqual([target.personId])
    expect((await audits('admin.grant')).map((a) => a.new_value.endsWith(':ok'))).toEqual([true])
  })

  it('the answer was lost after the kernel committed: outcomeUnknown true, the kernel was asked ONCE, the attempt is on record under the plain field', async () => {
    w.kernel.script('createRole', { kind: 'commit_then_drop' })
    const r = await call(rolesPOST, council, '/api/rights/roles', { body: { unitId: u1.appUnitId, labelDe: 'a', labelEn: 'a', capabilityKeys: [] } })
    expect(r.status).toBe(502)
    expect(await json(r)).toMatchObject({ success: false, code: 'outcome_unknown', outcomeUnknown: true })
    expect(w.kernel.calls.filter((c) => c.op === 'createRole')).toHaveLength(1)
    expect((await audits('role.create')).at(-1)!.new_value.endsWith(':outcome_unknown')).toBe(true)
    expect(await audits('role.create.refused')).toHaveLength(0)
  })

  it('a 2xx the contract does not declare is an unknown outcome as well, never a success and never repeated', async () => {
    w.kernel.script('createRole', { kind: 'garbage' })
    const r = await call(rolesPOST, council, '/api/rights/roles', { body: { labelDe: 'a', labelEn: 'a', capabilityKeys: [] } })
    expect([r.status, (await json(r)).outcomeUnknown]).toEqual([502, true])
    expect(w.kernel.calls.filter((c) => c.op === 'createRole')).toHaveLength(1)
  })
})

describe('the fence and the audit after a write that was done', () => {
  it('every kernel write goes through the roster fence: a customer that is not cut over is refused UNDER THE LOCK even when the route\'s own read was stale; no kernel call', async () => {
    await getDb()`UPDATE rollout_flag SET value = 'app' WHERE key = 'roster.source'`
    const out = await w.as(council.sub, () => commit({ actor: council.sub, field: 'role.create', scopeId: u1.appUnitId, refusedParts: [], write: (_kw, rights) => rights().createRole({ labelDe: 'a', labelEn: 'a', capabilityKeys: [] }), parts: () => [] }))
    expect(out.ok).toBe(false)
    const response = (out as { response: Response }).response
    expect(response.status).toBe(409)
    expect(await json(response)).toMatchObject({ code: 'roster_not_cut_over' })
    expect(w.kernel.calls).toHaveLength(0)
  })

  it('an audit entry that cannot be written after the kernel wrote: success with a warning, the act is not undone, the code and the ids are logged', async () => {
    const saved = auditSeam.write
    const log: string[] = []
    const spy = console.error
    console.error = (...a: unknown[]) => void log.push(a.map(String).join(' '))
    try {
      auditSeam.write = async () => {
        throw new Error('audit store down')
      }
      const r = await call(rolesPOST, council, '/api/rights/roles', { body: { unitId: u1.appUnitId, labelDe: 'a', labelEn: 'a', capabilityKeys: [] } })
      expect(r.status).toBe(201)
      const body = await json(r)
      expect(body.success).toBe(true)
      expect(body.warnings).toEqual([expect.objectContaining({ code: 'audit_failed' })])
      expect(log.join('\n')).toContain('audit_failed')
      expect(log.join('\n')).toContain(body.data.key)
    } finally {
      auditSeam.write = saved
      console.error = spy
    }
    const roles = (await json(await call(rolesGET, council, '/api/rights/roles', { query: `?unitId=${u1.appUnitId}` }, 'GET'))).data as { unitId: string | null }[]
    expect(roles.some((x) => x.unitId === u1.appUnitId)).toBe(true)
  })
})

describe('grants and admins', () => {
  it('a grant: the kernel is asked with the KERNEL ids, the person id (never a Keycloak id), the unit as a resource and the role the caller verifiably holds', async () => {
    const r = await call(grantsPOST, admin1, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' } })
    expect(r.status).toBe(201)
    const call0 = w.kernel.calls[0]!
    expect(call0.op).toBe('issueAuthzGrant')
    expect(call0.body).toMatchObject({ bodyId: u1.bodyId, subjectPersonId: target.personId, grantKind: 'capability', key: 'idt.members.view', granterRole: 'body_admin', resource: { kind: 'org_unit', id: u1.unitId } })
    expect(JSON.stringify(call0.body)).not.toContain(target.sub)
    const data = (await json(r)).data
    expect(data).toMatchObject({ kind: 'capability', key: 'idt.members.view', unitId: u1.appUnitId, person: { handle: target.handle }, derived: false, admin: false })
    expect(JSON.stringify(data)).not.toContain(target.sub)
    expect((await audits('right.grant')).at(-1)!.new_value).toBe(`${u1.appUnitId}:${data.id}:${target.personId}:idt.members.view:ok`)
    // a council admin names council_admin
    await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.audit.read' } })
    expect(w.kernel.calls.at(-1)!.body).toMatchObject({ granterRole: 'council_admin' })
  })

  it('after a grant, a role, an office bundle and the end of an office can() answers the NEW state on the very next request (no cache of our own)', async () => {
    const inUnit = (p: Person, right: 'idt.members.view' | 'idt.audit.read') => w.as(p.sub, () => can({ id: p.sub }, right, { unit: u1.appUnitId }))
    expect(await inUnit(target, 'idt.members.view')).toBe(false)
    const g = (await json(await call(grantsPOST, admin1, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' } }))).data.id as string
    expect(await inUnit(target, 'idt.members.view')).toBe(true)
    expect((await call(grantRevoke, admin1, `/api/rights/grants/${g}/revoke`, { params: { id: g } })).status).toBe(200)
    expect(await inUnit(target, 'idt.members.view')).toBe(false)

    // a custom role, given, then edited, then retired
    const role = (await json(await call(rolesPOST, admin1, '/api/rights/roles', { body: { unitId: u1.appUnitId, labelDe: 'R', labelEn: 'R', capabilityKeys: [] } }))).data.key as string
    await call(grantsPOST, admin1, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'role', key: role } })
    expect(await inUnit(target, 'idt.audit.read')).toBe(false)
    await call(rolePATCH, admin1, `/api/rights/roles/${role}`, { params: { key: role }, body: { capabilityKeys: ['idt.audit.read'] } }, 'PATCH')
    expect(await inUnit(target, 'idt.audit.read')).toBe(true)
    await call(roleRetire, admin1, `/api/rights/roles/${role}/retire`, { params: { key: role } })
    expect(await inUnit(target, 'idt.audit.read')).toBe(false)

    // an office bundle for its present holder, and the end of the office
    const off = await w.office(u1, { holder: target })
    expect(await inUnit(target, 'idt.audit.read')).toBe(false)
    expect((await call(officePATCH, admin1, `/api/rights/offices/${off.seatId}`, { params: { id: off.seatId }, body: { capabilityKeys: ['idt.audit.read'] } }, 'PATCH')).status).toBe(200)
    expect(await inUnit(target, 'idt.audit.read')).toBe(true)
    const ended = await call(endBulk, admin1, '/api/rights/tenures/end-bulk', { body: { tenureIds: [off.tenureId], now: true, basis } })
    expect(ended.status).toBe(200)
    expect(await inUnit(target, 'idt.audit.read')).toBe(false)
  })

  it('the admin list is filtered in the query: more than 500 older grants of other kinds never push a newer admin out, and a person is listed with the handle', async () => {
    // 501 live derived-style grants, all older than the admin grant that follows (a council of many members, each with a default right)
    await kernelWrite(async (tx) => {
      await tx`
        INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, capability_key, resource_kind, resource_id, valid_from, granter_kind, source, state, created_by_kind, updated_by_kind)
        SELECT uuidv7(), idt.current_customer_id(), ${u1.bodyId}, ${target.personId}, 'capability', 'idt.members.view', 'org_unit', ${u1.unitId}, '2025-01-01'::timestamptz, 'system', 'migration', 'active', 'system', 'system'
          FROM generate_series(1, 501)`
    })
    expect((await call(adminsPOST, council, '/api/rights/admins', { body: { handle: nobody.handle, level: 'customer', role: 'it_admin' } })).status).toBe(201)
    const admins = (await json(await call(adminsGET, council, '/api/rights/admins', {}, 'GET'))).data as { key: string; person: { handle: string | null } }[]
    expect(admins.map((a) => [a.key, a.person.handle] as [string, string | null]).sort(([x], [y]) => x.localeCompare(y))).toEqual(
      [
        ['body_admin', admin1.handle],
        ['council_admin', council.handle],
        ['it_admin', nobody.handle],
      ].sort(([x], [y]) => x.localeCompare(y)),
    )
    // the committee's own list is still cut at 500, and SAYS so (a warning, not a silent cut)
    const cut = await json(await call(grantsGET, council, '/api/rights/grants', { query: `?unitId=${u1.appUnitId}` }, 'GET'))
    expect((cut.data as unknown[]).length).toBe(500)
    expect(cut.warnings).toEqual([expect.objectContaining({ code: 'list_truncated' })])
  })

  it('an admin role of the customer takes no time window: the realm role is projected once and nothing ends or starts it later, so the request is refused (422) and nothing is written', async () => {
    const before = w.kernel.calls.length
    const future = new Date(Date.now() + 86_400_000).toISOString()
    for (const body of [
      { handle: target.handle, level: 'customer', role: 'it_admin', validUntil: future },
      { handle: target.handle, level: 'customer', role: 'council_admin', validFrom: future },
    ]) {
      const r = await call(adminsPOST, council, '/api/rights/admins', { body })
      expect(r.status).toBe(422)
      expect(await json(r)).toMatchObject({ success: false, code: 'admin_window_unsupported' })
    }
    // the same act through the plain grants route
    const g = await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, kind: 'role', key: 'finance', validUntil: future } })
    expect(g.status).toBe(422)
    expect(await json(g)).toMatchObject({ code: 'admin_window_unsupported' })
    expect(w.kernel.calls.length).toBe(before)
    expect(w.projections).toHaveLength(0)
    // an open-ended grant and a committee admin with an end are not affected
    expect((await call(adminsPOST, council, '/api/rights/admins', { body: { handle: target.handle, level: 'customer', role: 'it_admin', validUntil: null } })).status).toBe(201)
    expect((await call(adminsPOST, council, '/api/rights/admins', { body: { handle: nobody.handle, level: 'unit', unitId: u1.appUnitId, validUntil: future } })).status).toBe(201)
  })

  it('an admin grant calls the realm projection ONCE, outside any transaction, for a customer-wide role and for a committee admin; a revoke as well', async () => {
    const a = await call(adminsPOST, council, '/api/rights/admins', { body: { handle: target.handle, level: 'customer', role: 'it_admin' } })
    expect(a.status).toBe(201)
    expect((await json(a)).data).toMatchObject({ admin: true, key: 'it_admin', unitId: null })
    expect(w.projections).toEqual([target.personId])
    const b = await call(adminsPOST, admin1, '/api/rights/admins', { body: { handle: nobody.handle, level: 'unit', unitId: u1.appUnitId } })
    expect(b.status).toBe(201)
    expect(w.kernel.calls.at(-1)!.body).toMatchObject({ key: 'body_admin', granterRole: 'body_admin', resource: { kind: 'org_unit', id: u1.unitId } })
    expect(w.projections).toEqual([target.personId, nobody.personId])
    const id = (await json(b)).data.id as string
    const rev = await call(adminsDELETE, admin1, '/api/rights/admins', { body: { grantId: id } }, 'DELETE')
    expect(rev.status).toBe(200)
    expect(w.projections).toHaveLength(3)
    expect((await audits('admin.grant')).length).toBe(2)
    expect((await audits('admin.revoke')).length).toBe(1)
  })

  it('an admin role through the plain grants route is the same act (audit admin.grant, projection), and the shape of an admin grant is fixed', async () => {
    const r = await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, kind: 'role', key: 'council_admin' } })
    expect(r.status).toBe(201)
    expect(w.projections).toEqual([target.personId])
    expect((await audits('admin.grant')).length).toBe(1)
    expect((await audits('role.grant')).length).toBe(0)
    // the committee admin names a committee, a customer role does not
    expect((await call(adminsPOST, council, '/api/rights/admins', { body: { handle: target.handle, level: 'unit' } })).status).toBe(400)
    expect((await call(adminsPOST, council, '/api/rights/admins', { body: { handle: target.handle, level: 'customer', role: 'body_admin' } })).status).toBe(400)
    expect((await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'role', key: 'council_admin' } })).status).toBe(422)
  })

  it('a projection that fails after the grant: 201 with a warning, the audit result projection_failed, the grant STAYS; sessions_not_ended is retried once with endSessions', async () => {
    const seen: { endSessions?: boolean }[] = []
    portDeps.project = async (_p, d) => {
      seen.push({ endSessions: d.endSessions })
      throw new ProjectionError('keycloak_failed', 'x')
    }
    const r = await call(adminsPOST, council, '/api/rights/admins', { body: { handle: target.handle, level: 'customer', role: 'finance' } })
    expect(r.status).toBe(201)
    const body = await json(r)
    expect(body.success).toBe(true)
    expect(body.warnings).toEqual([expect.objectContaining({ code: 'projection_failed', detail: 'keycloak_failed' })])
    expect((await audits('admin.grant')).at(-1)!.new_value.endsWith(':projection_failed')).toBe(true)
    const stays = await kernelRead(async (tx) => ((await tx`SELECT 1 FROM idt.authz_grant WHERE grant_id = ${body.data.id}::uuid AND state = 'active'`) as unknown as unknown[]).length)
    expect(stays).toBe(1)
    // sessions_not_ended: the second call carries endSessions and succeeds
    seen.length = 0
    portDeps.project = async (_p, d) => {
      seen.push({ endSessions: d.endSessions })
      if (!d.endSessions) throw new ProjectionError('sessions_not_ended', 'x')
      return undefined
    }
    const r2 = await call(adminsPOST, council, '/api/rights/admins', { body: { handle: nobody.handle, level: 'customer', role: 'auditor' } })
    expect(r2.status).toBe(201)
    expect((await json(r2)).warnings).toBeUndefined()
    expect(seen).toEqual([{ endSessions: undefined }, { endSessions: true }])
    expect((await audits('admin.grant')).at(-1)!.new_value.endsWith(':ok')).toBe(true)
  })

  it('an admin grant to a person whose account is disabled is refused by the kernel as unknown_subject (422); nothing is projected, the refusal is audited', async () => {
    const gone = await w.person({ disabled: true })
    const r = await call(adminsPOST, council, '/api/rights/admins', { body: { handle: gone.handle, level: 'customer', role: 'it_admin' } })
    expect(r.status).toBe(422)
    expect(await json(r)).toMatchObject({ code: 'unknown_subject', problem: 'unknown_subject' })
    expect(w.projections).toHaveLength(0)
    expect((await audits('admin.grant.refused')).at(-1)!.new_value.endsWith(':unknown_subject')).toBe(true)
  })

  it('initiative_lead is neither accepted nor offered; an unknown handle is unknown_subject', async () => {
    const r = await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'role', key: 'initiative_lead' } })
    expect([r.status, (await json(r)).code]).toEqual([422, 'initiative_lead_not_offered'])
    expect(w.kernel.calls).toHaveLength(0)
    const nope = await call(grantsPOST, council, '/api/rights/grants', { body: { handle: 'nobody-by-that-name', unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' } })
    expect([nope.status, (await json(nope)).code]).toEqual([422, 'unknown_subject'])
  })

  it('a grant id of another committee and an unknown grant id are the same refusal', async () => {
    const mine = (await json(await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' } }))).data.id as string
    const theirs = (await json(await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, unitId: u2.appUnitId, kind: 'capability', key: 'idt.members.view' } }))).data.id as string
    w.kernel.calls.length = 0
    const a = await call(grantRevoke, admin1, `/api/rights/grants/${theirs}/revoke`, { params: { id: theirs } })
    const b = await call(grantRevoke, admin1, `/api/rights/grants/${randomUUID()}/revoke`, { params: { id: randomUUID() } })
    const c = await call(grantRevoke, admin1, '/api/rights/grants/nope/revoke', { params: { id: 'nope' } })
    expect([a.status, b.status, c.status]).toEqual([403, 403, 403])
    const [ja, jb, jc] = await Promise.all([a, b, c].map(json))
    expect(ja).toEqual(jb)
    expect(jb).toEqual(jc)
    expect(w.kernel.calls).toHaveLength(0)
    expect((await call(grantRevoke, admin1, `/api/rights/grants/${mine}/revoke`, { params: { id: mine } })).status).toBe(200)
  })

  it('revoke-all passes the kernel step-up and its refusals on; on success every closed grant is counted and the realm roles follow', async () => {
    await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' } })
    w.kernel.script('revokeAllAuthzGrants', { kind: 'problem', status: 401, type: 'insufficient-user-authentication' })
    const stale = await call(revokeAll, council, '/api/rights/grants/revoke-all', { body: { handle: target.handle }, loa: 1 })
    expect([stale.status, await stale.json()]).toEqual([401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }])
    const ok = await call(revokeAll, council, '/api/rights/grants/revoke-all', { body: { handle: target.handle } })
    expect(ok.status).toBe(200)
    expect((await json(ok)).data).toMatchObject({ closed: 1, remainingDerived: 0 })
    expect(w.projections).toEqual([target.personId])
    expect((await call(revokeAll, nobody, '/api/rights/grants/revoke-all', { body: { handle: target.handle } })).status).toBe(403)
  })

  it('the list of grants and of admins: derived grants are flagged, people go out as handles, a committee admin sees his own committee only', async () => {
    await w.member(target, u1)
    await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.audit.read' } })
    const r = await call(grantsGET, admin1, '/api/rights/grants', { query: `?unitId=${u1.appUnitId}` }, 'GET')
    expect(r.status).toBe(200)
    const list = (await json(r)).data as { key: string; derived: boolean; person: { handle: string | null } }[]
    expect(list.find((g) => g.key === 'idt.audit.read')).toMatchObject({ derived: false, person: { handle: target.handle } })
    expect(list.some((g) => g.derived)).toBe(true)
    expect(JSON.stringify(list)).not.toContain(target.sub)
    expect((await call(grantsGET, admin1, '/api/rights/grants', { query: `?unitId=${u2.appUnitId}` }, 'GET')).status).toBe(403)
    expect((await call(grantsGET, admin1, '/api/rights/grants', {}, 'GET')).status).toBe(403)
    const admins = (await json(await call(adminsGET, admin1, '/api/rights/admins', {}, 'GET'))).data as { key: string; unitId: string | null; person: { handle: string | null } }[]
    expect(admins.map((a) => [a.key, a.unitId, a.person.handle])).toEqual([['body_admin', u1.appUnitId, admin1.handle]])
    const all = (await json(await call(adminsGET, council, '/api/rights/admins', {}, 'GET'))).data as { key: string }[]
    expect(all.map((a) => a.key).sort()).toEqual(['body_admin', 'council_admin'])
  })
})

describe('offices', () => {
  it('the list marks an office whose bundle is empty with a flag (a flag, not a text), and the flag goes once the bundle has a right', async () => {
    const off = await w.office(u1, { title: 'Kasse' })
    const r = await call(officesGET, admin1, '/api/rights/offices', { query: `?unitId=${u1.appUnitId}` }, 'GET')
    const [o] = (await json(r)).data as { id: string; title: string; bundleEmpty: boolean; rights: string[]; holders: number }[]
    expect(o).toMatchObject({ id: off.seatId, title: 'Kasse', bundleEmpty: true, rights: [], holders: 0 })
    await call(officePATCH, admin1, `/api/rights/offices/${off.seatId}`, { params: { id: off.seatId }, body: { capabilityKeys: ['idt.members.view'] } }, 'PATCH')
    const [after] = (await json(await call(officesGET, admin1, '/api/rights/offices', { query: `?unitId=${u1.appUnitId}` }, 'GET'))).data as { bundleEmpty: boolean; rights: string[] }[]
    expect(after).toMatchObject({ bundleEmpty: false, rights: ['idt.members.view'] })
    expect((await audits('office.update')).at(-1)!.new_value).toBe(`${u1.appUnitId}:${off.seatId}:ok`)
  })

  it('a new office is made by the very port function of the legacy route: the kernel receives the same createSeat body (kind, cardinality, voting, fill mode)', async () => {
    const r = await call(officesPOST, admin1, '/api/rights/offices', { body: { unitId: u1.appUnitId, name: 'Kasse', electionMethod: 'manual', gracePeriodDays: 14 } })
    expect(r.status).toBe(201)
    const viaRoute = w.kernel.forwarded.find((c) => c.op === 'createSeat')!
    expect(viaRoute.body).toMatchObject({ orgUnitId: u1.unitId, seatKind: 'office', voting: false, holderCardinality: 'single', fillMode: 'appointment', graceDays: 14, title: 'Kasse' })
    const out = (await json(r)).data
    expect(out).toMatchObject({ title: 'Kasse', unitId: u1.appUnitId, bundleEmpty: true, state: 'active' })
    // the legacy path, called directly with the same data, sends the same body but for the title
    w.kernel.forwarded.length = 0
    await w.as(admin1.sub, () => portCreateRole({ orgUnitId: u1.appUnitId, name: 'Kasse', electionMethod: 'manual', isElected: false, gracePeriodDays: 14 }, async () => { throw new RosterPortError('roster_not_cut_over') }))
    expect(w.kernel.forwarded.find((c) => c.op === 'createSeat')!.body).toEqual(viaRoute.body)
    expect((await audits('office.create')).at(-1)!.new_value).toBe(`${u1.appUnitId}:${out.seatId}:ok`)
  })

  it('a bundle given with the new office is a second step; when it fails the office stands and the answer is a success with a warning', async () => {
    w.kernel.script('updateSeat', { kind: 'problem', status: 422, type: 'statute-bound-refused' })
    const r = await call(officesPOST, admin1, '/api/rights/offices', { body: { unitId: u1.appUnitId, name: 'Vorsitz', capabilityKeys: ['idt.members.view'] } })
    expect(r.status).toBe(201)
    const body = await json(r)
    expect(body.warnings).toEqual([expect.objectContaining({ code: 'bundle_not_set' })])
    expect(body.data).toMatchObject({ bundleEmpty: true })
    expect((await audits('office.update.refused')).at(-1)!.new_value.endsWith(':statute_bound_refused')).toBe(true)
    const ok = await call(officesPOST, admin1, '/api/rights/offices', { body: { unitId: u1.appUnitId, name: 'Kasse', capabilityKeys: ['idt.members.view'] } })
    expect((await json(ok)).data).toMatchObject({ bundleEmpty: false, rights: ['idt.members.view'] })
  })

  it('a fresh login that goes stale between the two steps of an office with a bundle: the office stands, the warning names the code', async () => {
    w.kernel.script('updateSeat', { kind: 'problem', status: 401, type: 'insufficient-user-authentication' })
    const r = await call(officesPOST, admin1, '/api/rights/offices', { body: { unitId: u1.appUnitId, name: 'Kasse', capabilityKeys: ['idt.members.view'] } })
    expect(r.status).toBe(201)
    const body = await json(r)
    expect(body.warnings).toEqual([expect.objectContaining({ code: 'bundle_not_set', detail: 'STEP_UP_REQUIRED' })])
    expect(body.data).toMatchObject({ title: 'Kasse', bundleEmpty: true })
    // a step-up is no refusal: no refused entry for the second step
    expect(await audits('office.update.refused')).toHaveLength(0)
  })

  it('a privileged right in a new office with a stale login: 401 BEFORE anything is created', async () => {
    const r = await call(officesPOST, council, '/api/rights/offices', { body: { unitId: u1.appUnitId, name: 'Kasse', capabilityKeys: ['idt.role.manage'] }, loa: 1 })
    expect([r.status, await r.json()]).toEqual([401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }])
    expect(w.kernel.calls).toHaveLength(0)
    expect(w.kernel.forwarded).toHaveLength(0)
  })

  it('an office of another committee: create and edit are unit_scope for a committee admin; an unknown office id is the same refusal', async () => {
    const theirs = await w.office(u2)
    const a = await call(officesPOST, admin1, '/api/rights/offices', { body: { unitId: u2.appUnitId, name: 'X' } })
    const b = await call(officePATCH, admin1, `/api/rights/offices/${theirs.seatId}`, { params: { id: theirs.seatId }, body: { title: 'X' } }, 'PATCH')
    const c = await call(officePATCH, admin1, `/api/rights/offices/${randomUUID()}`, { params: { id: randomUUID() }, body: { title: 'X' } }, 'PATCH')
    expect([a.status, b.status, c.status]).toEqual([403, 403, 403])
    const [, jb, jc] = await Promise.all([a, b, c].map(json))
    expect(jb).toEqual(jc)
    expect(w.kernel.calls).toHaveLength(0)
    expect(w.kernel.forwarded).toHaveLength(0)
  })

  it('the step-up of an office edit is passed on (a privileged bundle) and nothing is left behind', async () => {
    const off = await w.office(u1, { holder: target })
    w.kernel.script('updateSeat', { kind: 'problem', status: 401, type: 'insufficient-user-authentication' })
    const before = await auditCount()
    const r = await call(officePATCH, admin1, `/api/rights/offices/${off.seatId}`, { params: { id: off.seatId }, body: { graceDays: 30 } }, 'PATCH')
    expect([r.status, await r.json()]).toEqual([401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }])
    expect(await auditCount()).toBe(before)
  })
})

describe('the vote and the end of offices', () => {
  it('a voting change with a basis: the kernel is asked with it, the changeId it returns is in the audit value, no address in it', async () => {
    const m = await w.member(target, u1, { voting: false, kind: 'non_voting_helper' })
    const basis = { kind: 'decision', note: 'Beschluss 12' }
    const r = await call(votingPATCH, admin1, `/api/rights/memberships/${m}/voting`, { params: { id: m }, body: { voting: true, basis } }, 'PATCH')
    expect(r.status).toBe(200)
    const data = (await json(r)).data
    expect(data).toMatchObject({ id: m, voting: true })
    expect(data.changeId).toMatch(/^[0-9a-f-]{36}$/)
    const sent = w.kernel.calls.find((c) => c.op === 'correctMembership')!
    expect(sent.body).toEqual({ voting: true, basis })
    const [entry] = await audits('member.voting.set')
    expect(entry!.new_value).toBe(`${u1.appUnitId}:${m}:true:${data.changeId}:ok`)
    expect(entry!.new_value).not.toContain('@')
  })

  it('basis_required passes on as 422 and is audited as refused; the membership of another committee and an unknown one are the same refusal', async () => {
    const m = await w.member(target, u1, { voting: false, kind: 'non_voting_helper' })
    w.kernel.script('correctMembership', { kind: 'problem', status: 422, type: 'basis-required' })
    const r = await call(votingPATCH, admin1, `/api/rights/memberships/${m}/voting`, { params: { id: m }, body: { voting: true } }, 'PATCH')
    expect([r.status, (await json(r)).problem]).toEqual([422, 'basis_required'])
    expect((await audits('member.voting.set.refused')).at(-1)!.new_value).toBe(`${u1.appUnitId}:${m}:true:basis_required`)
    const other = await w.member(nobody, u2)
    const a = await call(votingPATCH, admin1, `/api/rights/memberships/${other}/voting`, { params: { id: other }, body: { voting: false } }, 'PATCH')
    const b = await call(votingPATCH, admin1, `/api/rights/memberships/${randomUUID()}/voting`, { params: { id: randomUUID() }, body: { voting: false } }, 'PATCH')
    expect([a.status, b.status]).toEqual([403, 403])
    const [ja, jb] = await Promise.all([a, b].map(json))
    expect(ja).toEqual(jb)
  })

  it('end-bulk: ids of two committees of which the caller manages one refuse the WHOLE request; an unknown id among valid ones too; nothing ends, the kernel is never asked', async () => {
    const o1 = await w.office(u1, { holder: target })
    const o2 = await w.office(u2, { holder: nobody })
    const kernelCalls = w.kernel.calls.length
    const mixed = await call(endBulk, admin1, '/api/rights/tenures/end-bulk', { body: { tenureIds: [o1.tenureId, o2.tenureId], now: true, basis } })
    const unknown = await call(endBulk, admin1, '/api/rights/tenures/end-bulk', { body: { tenureIds: [o1.tenureId, randomUUID()], now: true, basis } })
    expect([mixed.status, unknown.status]).toEqual([403, 403])
    expect(await json(mixed)).toMatchObject({ code: 'unit_scope' })
    expect(await json(unknown)).toMatchObject({ code: 'unit_scope' })
    expect(w.kernel.calls).toHaveLength(kernelCalls)
    expect(await tenureLive(o1.tenureId!)).toBe(true)
    expect(await tenureLive(o2.tenureId!)).toBe(true)
    expect((await audits('office.end.refused')).length).toBe(2)
  })

  it('end-bulk: at most 200 ids; one more is refused without a lookup', async () => {
    const ids = Array.from({ length: 201 }, () => randomUUID())
    const r = await call(endBulk, council, '/api/rights/tenures/end-bulk', { body: { tenureIds: ids, now: true } })
    expect([r.status, (await json(r)).code]).toEqual([422, 'too_many_ids'])
    expect(w.kernel.calls).toHaveLength(0)
    expect((await call(endBulk, council, '/api/rights/tenures/end-bulk', { body: { tenureIds: [] , now: true } })).status).toBe(400)
  })

  it('end-bulk for a council admin across committees: every tenure ends, one entry per tenure in the scope of its committee with the changeId', async () => {
    const o1 = await w.office(u1, { holder: target })
    const o2 = await w.office(u2, { holder: nobody })
    const r = await call(endBulk, council, '/api/rights/tenures/end-bulk', { body: { tenureIds: [o1.tenureId, o2.tenureId], now: true, endReason: 'term_end', basis } })
    expect(r.status).toBe(200)
    const sent = w.kernel.calls.find((c) => c.op === 'endTenuresBulk')!
    expect(sent.body).toMatchObject({ tenureIds: [o1.tenureId, o2.tenureId], now: true, endReason: 'term_end' })
    expect(await tenureLive(o1.tenureId!)).toBe(false)
    expect(await tenureLive(o2.tenureId!)).toBe(false)
    const entries = await audits('office.end')
    expect(entries.map((e) => e.new_value.split(':').slice(0, 2).join(':')).sort()).toEqual([`${u1.appUnitId}:${o1.tenureId}`, `${u2.appUnitId}:${o2.tenureId}`].sort())
    for (const e of entries) expect(e.new_value).toMatch(/^[0-9a-f-]{36}:[0-9a-f-]{36}:[0-9a-f-]{36}:ok$/)
  })

  it('end-bulk, a fresh login that is missing (an office with a privileged right): 401 STEP_UP_REQUIRED, the tenure stays, no entry; the repeat ends it', async () => {
    const o = await w.office(u1, { holder: target, capabilityKeys: ['idt.membership.manage'] })
    w.kernel.script('endTenuresBulk', { kind: 'problem', status: 401, type: 'insufficient-user-authentication' })
    const before = await auditCount()
    const r = await call(endBulk, admin1, '/api/rights/tenures/end-bulk', { body: { tenureIds: [o.tenureId], now: true, basis }, loa: 1 })
    expect([r.status, await r.json()]).toEqual([401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }])
    expect(await tenureLive(o.tenureId!)).toBe(true)
    expect(await auditCount()).toBe(before)
    expect((await call(endBulk, admin1, '/api/rights/tenures/end-bulk', { body: { tenureIds: [o.tenureId], now: true, basis } })).status).toBe(200)
    expect(await tenureLive(o.tenureId!)).toBe(false)
  })

  it('a person ending their own office: the app adds no rule of its own, the kernel is asked (and its answer stands)', async () => {
    const o = await w.office(u1, { holder: admin1 })
    w.kernel.script('endTenuresBulk', { kind: 'problem', status: 403, type: 'self-grant' })
    const r = await call(endBulk, admin1, '/api/rights/tenures/end-bulk', { body: { tenureIds: [o.tenureId], now: true, basis } })
    expect([r.status, (await json(r)).problem]).toEqual([403, 'self_grant'])
    expect(w.kernel.calls.filter((c) => c.op === 'endTenuresBulk')).toHaveLength(1)
    expect(await tenureLive(o.tenureId!)).toBe(true)
  })
})

describe('what an ordinary member of a group may do (A14)', () => {
  it('group units only, values null / member / helper / initiative_member / an active role of THIS group; the kernel is asked; no second audit entry of ours', async () => {
    const g1 = await w.unit({ kind: 'group' })
    const g2 = await w.unit({ kind: 'group' })
    const gAdmin = await w.person()
    await w.bodyAdmin(gAdmin, g1)
    const own = (await json(await call(rolesPOST, gAdmin, '/api/rights/roles', { body: { unitId: g1.appUnitId, labelDe: 'a', labelEn: 'a', capabilityKeys: [] } }))).data.key as string
    const foreign = (await json(await call(rolesPOST, council, '/api/rights/roles', { body: { unitId: g2.appUnitId, labelDe: 'b', labelEn: 'b', capabilityKeys: [] } }))).data.key as string
    const set = (key: string | null, unit = g1) => call(memberRolePATCH, gAdmin, `/api/rights/groups/${unit.appUnitId}/member-role`, { params: { unitId: unit.appUnitId }, body: { memberRoleKey: key } }, 'PATCH')
    for (const key of [null, 'member', 'helper', 'initiative_member', own]) expect((await set(key)).status, String(key)).toBe(200)
    expect(w.kernel.forwarded.filter((c) => c.op === 'updateOrgUnit').map((c) => c.body.memberRoleKey)).toEqual([null, 'member', 'helper', 'initiative_member', own])
    expect((await audits('org_unit.member_role')).length).toBe(5)
    const bad = [await set('initiative_lead'), await set(foreign), await set('cr_ffffffffffff'), await set('admin')]
    expect(await Promise.all(bad.map(async (r) => [r.status, (await json(r)).code]))).toEqual([[422, 'initiative_lead_not_offered'], [422, 'member_role_invalid'], [422, 'member_role_invalid'], [422, 'member_role_invalid']])
    // not a group, and not his group
    const committee = await set(null, u1)
    expect(committee.status).toBe(403)
    const nonGroup = await call(memberRolePATCH, council, `/api/rights/groups/${u1.appUnitId}/member-role`, { params: { unitId: u1.appUnitId }, body: { memberRoleKey: null } }, 'PATCH')
    expect([nonGroup.status, (await json(nonGroup)).code]).toEqual([422, 'not_a_group'])
    const other = await set(null, g2)
    expect([other.status, (await json(other)).code]).toEqual([403, 'unit_scope'])
    expect((await audits('org_unit.member_role')).length).toBe(5)
  })

  it('a refusal of the kernel is audited as refused and passed on; the step-up is passed on and leaves no entry', async () => {
    const g = await w.unit({ kind: 'group' })
    const gAdmin = await w.person()
    await w.bodyAdmin(gAdmin, g)
    const url = `/api/rights/groups/${g.appUnitId}/member-role`
    const set = (key: string | null) => call(memberRolePATCH, gAdmin, url, { params: { unitId: g.appUnitId }, body: { memberRoleKey: key } }, 'PATCH')
    w.kernel.fake.script('updateOrgUnit', { kind: 'problem', status: 403, type: 'self-grant' })
    const r = await set('helper')
    expect([r.status, (await json(r)).problem]).toEqual([403, 'self_grant'])
    expect((await audits('org_unit.member_role.refused')).at(-1)!.new_value).toBe(`${g.appUnitId}:helper:self_grant`)
    const before = await auditCount()
    w.kernel.fake.script('updateOrgUnit', { kind: 'problem', status: 401, type: 'insufficient-user-authentication' })
    const s = await set('helper')
    expect([s.status, await s.json()]).toEqual([401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }])
    expect(await auditCount()).toBe(before)
  })
})

describe('an admin revoke that was not followed through is completed by repeating it', () => {
  const appoint = async (body: Record<string, unknown>) => (await json(await call(adminsPOST, council, '/api/rights/admins', { body }))).data.id as string
  const takeBack = (id: string, who: Person = council) => call(adminsDELETE, who, '/api/rights/admins', { body: { grantId: id } }, 'DELETE')
  /** the projection fails while `fn` runs */
  async function withoutDirectory<T>(fn: () => Promise<T>): Promise<T> {
    const project = portDeps.project
    portDeps.project = async () => {
      throw new ProjectionError('keycloak_failed', 'down')
    }
    try {
      return await fn()
    } finally {
      portDeps.project = project
    }
  }

  it('the projection failed: the repeat of the closed grant writes nothing in the kernel, projects again and answers 200 with the grant', async () => {
    const id = await appoint({ handle: target.handle, level: 'customer', role: 'it_admin' })
    const first = await withoutDirectory(() => takeBack(id))
    expect(first.status).toBe(200)
    expect((await json(first)).warnings).toEqual([expect.objectContaining({ code: 'projection_failed' })])
    w.projections.length = 0
    w.kernel.calls.length = 0

    const again = await takeBack(id)
    expect(again.status).toBe(200)
    const body = await json(again)
    expect(body.data).toMatchObject({ id, key: 'it_admin', admin: true, state: 'revoked', alreadyClosed: true, person: { handle: target.handle } })
    expect(body.warnings).toBeUndefined()
    expect(w.projections).toEqual([target.personId])
    expect(w.kernel.calls).toHaveLength(0)
    const scope = w.administrationBodyId
    expect((await audits('admin.revoke')).map((a) => a.new_value)).toEqual([`${scope}:${id}:${target.personId}:it_admin:projection_failed`, `${scope}:${id}:${target.personId}:it_admin:ok`])
    expect(await audits('admin.revoke.refused')).toHaveLength(0)

    // the plain revoke route is the same act, and a repeat that fails again says so
    const third = await withoutDirectory(() => call(grantRevoke, council, `/api/rights/grants/${id}/revoke`, { params: { id } }))
    expect(third.status).toBe(200)
    expect((await json(third)).warnings).toEqual([expect.objectContaining({ code: 'projection_failed', detail: 'keycloak_failed' })])
  })

  it('a committee admin grant repeats the same way, in the committee scope; a person without the right is refused and nothing is projected', async () => {
    const id = await appoint({ handle: target.handle, level: 'unit', unitId: u1.appUnitId })
    expect((await takeBack(id, admin1)).status).toBe(200)
    w.projections.length = 0
    expect((await takeBack(id, nobody)).status).toBe(403)
    expect(w.projections).toHaveLength(0)
    const again = await takeBack(id, admin1)
    expect(again.status).toBe(200)
    expect((await json(again)).data).toMatchObject({ id, unitId: u1.appUnitId, state: 'revoked', alreadyClosed: true })
    expect(w.projections).toEqual([target.personId])
    expect((await audits('admin.revoke')).at(-1)!.new_value).toBe(`${u1.appUnitId}:${id}:${target.personId}:body_admin:ok`)
  })

  it('the repeat asks for the fresh login, and once nothing is owed it projects and writes no entry, also for a person with another admin role', async () => {
    const id = await appoint({ handle: target.handle, level: 'customer', role: 'it_admin' })
    expect((await takeBack(id)).status).toBe(200)
    w.projections.length = 0
    const stale = await call(grantRevoke, council, `/api/rights/grants/${id}/revoke`, { params: { id }, loa: 1 })
    expect([stale.status, await stale.json()]).toEqual([401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }])
    // the trail shows a revocation that ran through: no further entry
    const before = (await audits('admin.revoke')).length
    expect((await takeBack(id)).status).toBe(200)
    expect((await audits('admin.revoke')).length).toBe(before)

    await appoint({ handle: target.handle, level: 'customer', role: 'finance' })
    w.projections.length = 0
    expect((await json(await takeBack(id))).data).toMatchObject({ id, alreadyClosed: true })
    expect(w.projections).toEqual([target.personId])
    expect((await audits('admin.revoke')).length).toBe(before)
  })

  it('the same role given again: the repeat of the old grant projects and writes no entry, although its logout was never recorded as made', async () => {
    const id = await appoint({ handle: target.handle, level: 'customer', role: 'it_admin' })
    expect((await withoutDirectory(() => takeBack(id))).status).toBe(200)
    await appoint({ handle: target.handle, level: 'customer', role: 'it_admin' })
    w.projections.length = 0
    expect((await takeBack(id)).status).toBe(200)
    expect(w.projections).toEqual([target.personId])
    expect((await audits('admin.revoke')).map((a) => a.new_value.split(':').at(-1))).toEqual(['projection_failed'])
  })

  it('the revoke of another grant that ran through does not settle what the first one still owes', async () => {
    const id = await appoint({ handle: target.handle, level: 'customer', role: 'it_admin' })
    expect((await withoutDirectory(() => takeBack(id))).status).toBe(200)
    const other = await appoint({ handle: target.handle, level: 'unit', unitId: u1.appUnitId })
    expect((await takeBack(other)).status).toBe(200)
    expect((await takeBack(id)).status).toBe(200)
    const scope = w.administrationBodyId
    expect((await audits('admin.revoke')).map((a) => a.new_value)).toEqual([
      `${scope}:${id}:${target.personId}:it_admin:projection_failed`,
      `${u1.appUnitId}:${other}:${target.personId}:body_admin:ok`,
      `${scope}:${id}:${target.personId}:it_admin:ok`,
    ])
  })

  it('a revoke-all that closes nothing makes up what an earlier revoke owes, on record for that grant, once', async () => {
    const id = await appoint({ handle: target.handle, level: 'customer', role: 'it_admin' })
    expect((await withoutDirectory(() => takeBack(id))).status).toBe(200)
    const takeAll = () => call(revokeAll, council, '/api/rights/grants/revoke-all', { body: { handle: target.handle } })
    expect((await takeAll()).status).toBe(200)
    expect((await takeAll()).status).toBe(200)
    const scope = w.administrationBodyId
    expect((await audits('admin.revoke')).map((a) => a.new_value)).toEqual([`${scope}:${id}:${target.personId}:it_admin:projection_failed`, `${scope}:${id}:${target.personId}:it_admin:ok`])
  })

  it('a grant that is no admin grant and is closed already stays `not_open`', async () => {
    const id = (await json(await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' } }))).data.id as string
    const revoke = () => call(grantRevoke, council, `/api/rights/grants/${id}/revoke`, { params: { id } })
    expect((await revoke()).status).toBe(200)
    const again = await revoke()
    expect([again.status, (await json(again)).code]).toEqual([409, 'not_open'])
    expect(w.projections).toHaveLength(0)
  })

  it('the answer of a revoke was lost: the realm roles are projected all the same, and the repeat answers 200', async () => {
    const id = await appoint({ handle: target.handle, level: 'customer', role: 'it_admin' })
    w.projections.length = 0
    w.kernel.script('revokeAuthzGrant', { kind: 'commit_then_drop' })
    const first = await takeBack(id)
    expect([first.status, (await json(first)).outcomeUnknown]).toEqual([502, true])
    expect(w.projections).toEqual([target.personId])
    expect((await audits('admin.revoke')).map((a) => a.new_value.split(':').at(-1))).toEqual(['outcome_unknown'])
    expect((await takeBack(id)).status).toBe(200)
    expect(w.projections).toEqual([target.personId, target.personId])
  })

  it('the answer of an admin grant and of a revoke-all was lost: projected as well; the repeat of the revoke-all closes nothing and projects again', async () => {
    w.kernel.script('issueAuthzGrant', { kind: 'commit_then_drop' })
    const granted = await call(adminsPOST, council, '/api/rights/admins', { body: { handle: target.handle, level: 'customer', role: 'it_admin' } })
    expect(granted.status).toBe(502)
    expect(w.projections).toEqual([target.personId])
    w.projections.length = 0
    w.kernel.script('revokeAllAuthzGrants', { kind: 'commit_then_drop' })
    const all = await call(revokeAll, council, '/api/rights/grants/revoke-all', { body: { handle: target.handle } })
    expect(all.status).toBe(502)
    expect(w.projections).toEqual([target.personId])
    const again = await call(revokeAll, council, '/api/rights/grants/revoke-all', { body: { handle: target.handle } })
    expect(again.status).toBe(200)
    expect((await json(again)).data).toEqual({ closed: 0, remainingDerived: 0 })
    expect(w.projections).toEqual([target.personId, target.personId])
  })
})

describe('revoke-all leaves one entry per closed grant', () => {
  const give = async (body: Record<string, unknown>) => (await json(await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, ...body } }))).data.id as string
  const takeAll = (who: Person) => call(revokeAll, who, '/api/rights/grants/revoke-all', { body: { handle: target.handle } })
  const values = async (field: string) => (await audits(field)).map((a) => a.new_value).sort()

  it('each in the scope of its committee, the admin roles as admin.revoke, the others under the field of a single revoke', async () => {
    const customerAdmin = await give({ kind: 'role', key: 'it_admin' })
    const committeeAdmin = await give({ unitId: u2.appUnitId, kind: 'role', key: 'body_admin' })
    const right = await give({ unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' })
    const own = (await json(await call(rolesPOST, council, '/api/rights/roles', { body: { unitId: u1.appUnitId, labelDe: 'R', labelEn: 'R', capabilityKeys: [] } }))).data.key as string
    const role = await give({ unitId: u1.appUnitId, kind: 'role', key: own })

    const r = await takeAll(council)
    expect(r.status).toBe(200)
    expect((await json(r)).data).toEqual({ closed: 4, remainingDerived: 0 })
    expect(await values('admin.revoke')).toEqual(
      [`${w.administrationBodyId}:${customerAdmin}:${target.personId}:it_admin:ok`, `${u2.appUnitId}:${committeeAdmin}:${target.personId}:body_admin:ok`].sort(),
    )
    expect(await values('right.revoke')).toEqual([`${u1.appUnitId}:${right}:${target.personId}:idt.members.view:ok`])
    expect(await values('role.revoke')).toEqual([`${u1.appUnitId}:${role}:${target.personId}:${own}:ok`])
  })

  it('a committee admin takes all back: the entry is in the committee, where that admin reads it', async () => {
    const id = await give({ unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' })
    expect((await takeAll(admin1)).status).toBe(200)
    const read = (await json(await call(auditGET, admin1, '/api/rights/audit', { query: `?unitId=${u1.appUnitId}` }, 'GET'))).data as { field: string; value: string }[]
    expect(read.filter((e) => e.field === 'right.revoke').map((e) => e.value)).toEqual([`${u1.appUnitId}:${id}:${target.personId}:idt.members.view:ok`])
  })

  it('nothing to close: one entry says so', async () => {
    expect((await takeAll(council)).status).toBe(200)
    expect(await values('right.revoke')).toEqual([`${w.administrationBodyId}:${target.personId}:all:0:ok`])
  })
})

describe('the administration body cannot be read', () => {
  const read = auditSeam.readAdministrationBody
  const down = () => {
    auditSeam.readAdministrationBody = async () => {
      throw new Error('connection lost')
    }
  }
  afterEach(() => {
    auditSeam.readAdministrationBody = read
  })

  it('a write answers 503 before anything is written, and no entry is filed under the nil uuid', async () => {
    const role = (await json(await call(rolesPOST, council, '/api/rights/roles', { body: { labelDe: 'a', labelEn: 'a', capabilityKeys: [] } }))).data.key as string
    const before = await auditCount()
    w.kernel.calls.length = 0
    down()
    const writes: [string, unknown, string, Opts, string][] = [
      ['admins POST', adminsPOST, '/api/rights/admins', { body: { handle: target.handle, level: 'customer', role: 'it_admin' } }, 'POST'],
      ['revoke-all', revokeAll, '/api/rights/grants/revoke-all', { body: { handle: target.handle } }, 'POST'],
      ['roles POST', rolesPOST, '/api/rights/roles', { body: { labelDe: 'b', labelEn: 'b', capabilityKeys: [] } }, 'POST'],
      ['roles PATCH', rolePATCH, `/api/rights/roles/${role}`, { params: { key: role }, body: { labelDe: 'x' } }, 'PATCH'],
      ['retire', roleRetire, `/api/rights/roles/${role}/retire`, { params: { key: role } }, 'POST'],
    ]
    for (const [name, h, path, o, method] of writes) {
      const r = await call(h, council, path, o, method)
      expect([name, r.status, (await json(r)).code]).toEqual([name, 503, 'roster_unreadable'])
    }
    expect(w.kernel.calls).toHaveLength(0)
    expect(await auditCount()).toBe(before)
  })

  it('the audit list answers an error, not a list without the customer entries', async () => {
    down()
    const r = await call(auditGET, council, '/api/rights/audit', {}, 'GET')
    expect([r.status, (await json(r)).success]).toEqual([503, false])
  })

  it('a committee act and a refused read need no such read', async () => {
    down()
    expect((await call(grantsPOST, admin1, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' } })).status).toBe(201)
    expect((await call(rolesGET, nobody, '/api/rights/roles', {}, 'GET')).status).toBe(403)
    expect((await call(grantsGET, nobody, '/api/rights/grants', {}, 'GET')).status).toBe(403)
    expect((await call(adminsGET, nobody, '/api/rights/admins', {}, 'GET')).status).toBe(403)
  })
})

describe('a write that was done is never answered as failed by what is read after it', () => {
  const reads = { ...officeReads }
  const people = peopleDeps.readPersons
  afterEach(() => {
    Object.assign(officeReads, reads)
    peopleDeps.readPersons = people
  })
  const lost = async (): Promise<never> => {
    throw new Error('connection lost')
  }
  const codes = (b: { warnings?: { code: string; detail?: string }[] }) => (b.warnings ?? []).map((x) => (x.detail ? `${x.code}:${x.detail}` : x.code))

  it('a grant and its revoke: what the write returned, without the person, and a warning', async () => {
    peopleDeps.readPersons = lost
    const r = await call(grantsPOST, admin1, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' } })
    expect(r.status).toBe(201)
    const granted = await json(r)
    expect(granted.data).toMatchObject({ kind: 'capability', key: 'idt.members.view', unitId: u1.appUnitId, person: { handle: null, displayName: null } })
    expect(codes(granted)).toEqual(['answer_incomplete'])
    const rev = await call(grantRevoke, admin1, `/api/rights/grants/${granted.data.id}/revoke`, { params: { id: granted.data.id } })
    expect(rev.status).toBe(200)
    expect(codes(await json(rev))).toEqual(['answer_incomplete'])
    expect(await audits('right.revoke')).toHaveLength(1)
  })

  it('a new office: 201 with its id, committee and title and a warning; a new office with a bundle says the bundle is not set', async () => {
    officeReads.offices = lost
    const r = await call(officesPOST, council, '/api/rights/offices', { body: { unitId: u1.appUnitId, name: 'Schriftfuehrung' } })
    expect(r.status).toBe(201)
    const made = await json(r)
    expect(made.data).toMatchObject({ unitId: u1.appUnitId, title: 'Schriftfuehrung' })
    expect(typeof made.data.id).toBe('string')
    expect(codes(made)).toEqual(['answer_incomplete'])

    officeReads.seat = lost
    const withBundle = await call(officesPOST, council, '/api/rights/offices', { body: { unitId: u1.appUnitId, name: 'Archiv', capabilityKeys: ['idt.members.view'] } })
    expect(withBundle.status).toBe(201)
    expect(codes(await json(withBundle))).toEqual(['bundle_not_set:office_unreadable', 'answer_incomplete'])
  })

  it('an edited office: 200 with what is known and a warning', async () => {
    const off = await w.office(u1)
    officeReads.offices = lost
    const r = await call(officePATCH, admin1, `/api/rights/offices/${off.seatId}`, { params: { id: off.seatId }, body: { title: 'Kassenpruefung', graceDays: 7 } }, 'PATCH')
    expect(r.status).toBe(200)
    const body = await json(r)
    expect(body.data).toMatchObject({ seatId: off.seatId, unitId: u1.appUnitId, title: 'Kassenpruefung', graceDays: 7 })
    expect(codes(body)).toEqual(['answer_incomplete'])
  })

  it('a follow-up that throws is told to the caller as well as to the audit', async () => {
    const out = await w.as(council.sub, () =>
      commit({
        actor: council.sub,
        field: 'role.create',
        scopeId: u1.appUnitId,
        refusedParts: [],
        write: (_kw, rights) => rights().createRole({ unitId: u1.unitId, labelDe: 'a', labelEn: 'a', capabilityKeys: [] }),
        after: async () => {
          throw new Error('follow-up down')
        },
        parts: () => [],
      }),
    )
    expect(out.ok && out.warnings.map((x) => x.code)).toEqual(['after_write_failed'])
    expect((await audits('role.create')).at(-1)!.new_value.endsWith(':after_write_failed')).toBe(true)
  })
})

describe('a list says when it could not name everybody', () => {
  const lookup = peopleDeps.usernameOf
  afterEach(() => {
    peopleDeps.usernameOf = lookup
  })

  it('the directory fails: the grant list, the admin list, the audit list and a new grant answer with the warning handles_incomplete', async () => {
    await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' } })
    const byHandle = peopleDeps.resolveHandle
    peopleDeps.usernameOf = async () => {
      throw new Error('directory down')
    }
    const lists: [string, unknown, string, Opts][] = [
      ['grants', grantsGET, '/api/rights/grants', { query: `?unitId=${u1.appUnitId}` }],
      ['admins', adminsGET, '/api/rights/admins', {}],
      ['audit', auditGET, '/api/rights/audit', {}],
    ]
    for (const [name, h, path, o] of lists) {
      const r = await json(await call(h, council, path, o, 'GET'))
      expect([name, r.warnings?.map((x) => x.code)]).toEqual([name, ['handles_incomplete']])
    }
    const made = await json(await call(grantsPOST, council, '/api/rights/grants', { body: { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.audit.read' } }))
    expect(made.warnings?.map((x) => x.code)).toEqual(['handles_incomplete'])
    expect(peopleDeps.resolveHandle).toBe(byHandle)
  })
})

describe('an office title that a module maps to groups for the whole customer', () => {
  const groups = new Map<string, Set<string>>()
  const kcDep = officeGroups.kc
  let broken = false
  beforeEach(() => {
    groups.clear()
    broken = false
    registerRoleGroupGrantResolver((name) => (name === 'Finanzreferat' ? ['grp-money'] : []))
    officeGroups.kc = () =>
      ({
        listUserGroups: async (sub: string) => {
          if (broken) throw new Error('directory down')
          return [...(groups.get(sub) ?? [])].map((name) => ({ id: `id-${name}`, name }))
        },
        listGroups: async () => [{ id: 'id-grp-money', name: 'grp-money' }],
        addUserToGroup: async (sub: string, id: string) => void groups.set(sub, new Set([...(groups.get(sub) ?? []), id.slice(3)])),
        removeUserFromGroup: async (sub: string, id: string) => void groups.get(sub)?.delete(id.slice(3)),
      }) as never
  })
  afterEach(() => {
    officeGroups.kc = kcDep
    _resetRuntimeRegistryForTests()
  })
  const create = (who: Person, name: string) => call(officesPOST, who, '/api/rights/offices', { body: { unitId: u1.appUnitId, name } })
  const patch = (who: Person, id: string, body: Record<string, unknown>) => call(officePATCH, who, `/api/rights/offices/${id}`, { params: { id }, body }, 'PATCH')

  it('a committee admin cannot create an office with it (422 office_title_reserved, nothing written, audited); a customer-wide role manager can', async () => {
    const r = await create(admin1, '  Finanzreferat ')
    expect([r.status, (await json(r)).code]).toEqual([422, 'office_title_reserved'])
    expect(w.kernel.calls).toHaveLength(0)
    expect(w.kernel.forwarded).toHaveLength(0)
    expect((await audits('office.create.refused')).map((a) => a.new_value)).toEqual([`${u1.appUnitId}:office_title_reserved`])
    expect((await create(council, 'Finanzreferat')).status).toBe(201)
  })

  it('nor rename one to it; other edits of such an office stay open to the committee admin', async () => {
    const plain = await w.office(u1, { title: 'Kasse' })
    const r = await patch(admin1, plain.seatId, { title: 'Finanzreferat' })
    expect([r.status, (await json(r)).code]).toEqual([422, 'office_title_reserved'])
    expect(w.kernel.calls).toHaveLength(0)
    expect((await audits('office.update.refused')).at(-1)!.new_value).toBe(`${u1.appUnitId}:${plain.seatId}:office_title_reserved`)
    const mapped = await w.office(u1, { title: 'Finanzreferat' })
    expect((await patch(admin1, mapped.seatId, { title: 'Finanzreferat', graceDays: 3 })).status).toBe(200)
  })

  it('a rename brings the groups of the people in the office in line, the groups of the old title included; other groups stay', async () => {
    const off = await w.office(u1, { title: 'Kasse', holder: target })
    groups.set(target.sub, new Set(['hand-made']))
    const to = await patch(council, off.seatId, { title: 'Finanzreferat' })
    expect((await json(to)).warnings).toBeUndefined()
    expect([...groups.get(target.sub)!].sort()).toEqual(['grp-money', 'hand-made'])
    const from = await patch(admin1, off.seatId, { title: 'Kasse' })
    expect(from.status).toBe(200)
    expect((await json(from)).warnings).toBeUndefined()
    expect([...groups.get(target.sub)!]).toEqual(['hand-made'])
  })

  it('the groups cannot be changed: the rename stands and the answer says so', async () => {
    const off = await w.office(u1, { title: 'Kasse', holder: target })
    broken = true
    const r = await patch(council, off.seatId, { title: 'Finanzreferat' })
    expect(r.status).toBe(200)
    expect((await json(r)).warnings?.map((x) => x.code)).toEqual(['groups_not_reconciled'])
  })
})

describe('the right comes before the shape, and a refusal the app decides itself is on record', () => {
  it('a person with no right gets 403 for a malformed revoke of an admin, somebody with the right 400; nothing is audited', async () => {
    const before = await auditCount()
    const none = await call(adminsDELETE, nobody, '/api/rights/admins', { body: {} }, 'DELETE')
    expect([none.status, (await json(none)).code]).toEqual([403, 'forbidden'])
    expect((await call(adminsDELETE, admin1, '/api/rights/admins', { body: { grantId: 'x' } }, 'DELETE')).status).toBe(400)
    expect(await auditCount()).toBe(before)
  })

  it('each is audited once as `<field>.refused` with its code, as a refusal of the kernel is', async () => {
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString()
    const cases: [unknown, string, Record<string, unknown>, string, string, string][] = [
      [grantsPOST, 'POST', { handle: target.handle, unitId: u1.appUnitId, kind: 'role', key: 'initiative_lead' }, 'role.grant.refused', 'initiative_lead_not_offered', `${u1.appUnitId}:initiative_lead`],
      [grantsPOST, 'POST', { handle: target.handle, kind: 'role', key: 'member' }, 'role.grant.refused', 'role_scope', `${w.administrationBodyId}:member`],
      [adminsPOST, 'POST', { handle: target.handle, level: 'customer', role: 'it_admin', validUntil: tomorrow }, 'admin.grant.refused', 'admin_window_unsupported', `${w.administrationBodyId}:it_admin`],
      [grantsPOST, 'POST', { handle: 'nobody-there', unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' }, 'right.grant.refused', 'unknown_subject', `${u1.appUnitId}:idt.members.view`],
      [revokeAll, 'POST', { handle: 'nobody-there' }, 'right.revoke.refused', 'unknown_subject', `${w.administrationBodyId}:all`],
    ]
    for (const [handler, method, body, field, code, start] of cases) {
      const r = await call(handler, council, '/api/rights/x', { body }, method)
      expect((await json(r)).code).toBe(code)
      expect((await audits(field)).at(-1)!.new_value).toBe(`${start}:${code}`)
    }
    const role = await call(memberRolePATCH, council, `/api/rights/groups/${u1.appUnitId}/member-role`, { params: { unitId: u1.appUnitId }, body: { memberRoleKey: 'helper' } }, 'PATCH')
    expect((await json(role)).code).toBe('not_a_group')
    expect((await audits('org_unit.member_role.refused')).map((a) => a.new_value)).toEqual([`${u1.appUnitId}:helper:not_a_group`])
    expect(w.kernel.calls).toHaveLength(0)
  })
})
