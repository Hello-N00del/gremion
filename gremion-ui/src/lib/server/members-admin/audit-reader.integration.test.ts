// The audit reader (user management, U17; design 7.8) against the app database: the entries of the scopes a caller may see, nothing else.
// A committee admin of U1 sees U1 entries only; the value of every entry written by this feature starts with a uuid and holds no address; the query uses the
// expression of the index of migration 0069 exactly; the scope ids are validated as uuids; the page size is bounded; a value that does not start with a uuid
// is never shown to a committee admin; user ids go out as handles.
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '$lib/server/db'
import { writeAuditEntry } from '$lib/server/audit-db'
import { startRightsWorld, type Person, type RightsWorld, type Unit } from './testing/world'
import { MAX_AUDIT_LIMIT, readAuditScoped } from './audit-reader'
import { GET } from '../../../routes/api/rights/audit/+server'

let w: RightsWorld
let u1: Unit
let u2: Unit
let admin1: Person
let council: Person
let floor = 0
const now = () => Math.floor(Date.now() / 1000)

const entry = (scope: string, field = 'test.entry', rest = 'x:ok') => writeAuditEntry({ userId: council.sub, field, oldValue: null, newValue: `${scope}:${rest}` })
async function get(p: Person, query = '') {
  const url = `http://localhost/api/rights/audit${query}`
  const event = { locals: { user: { id: p.sub, roles: [], groups: [], loa: 2, authTime: now() } }, params: {}, url: new URL(url), request: new Request(url) }
  return w.as(p.sub, async () => GET(event as never))
}
type Out = { id: number; field: string; actor: string | null; value: string }
const data = async (r: Response) => ((await r.json()) as { data: Out[] }).data

beforeEach(async () => {
  w = await startRightsWorld()
  floor = Number(((await getDb()`SELECT coalesce(max(id), 0)::int AS m FROM audit_log`) as unknown as { m: number }[])[0]!.m)
  u1 = await w.unit()
  u2 = await w.unit()
  council = await w.person({ role: 'council_admin' })
  admin1 = await w.person()
  await w.bodyAdmin(admin1, u1)
}, 120_000)
afterEach(async () => {
  await w?.close()
})

describe('readAuditScoped', () => {
  it('asks with the expression of the index, exactly: left(new_value, 36) against a text array', () => {
    const src = readFileSync(new URL('./audit-reader.ts', import.meta.url), 'utf8')
    expect(src).toContain('left(new_value, 36) = ANY(${ids}::text[])')
    const migration = readFileSync(new URL('../../../../migrations/0069_audit_scope_index.sql', import.meta.url), 'utf8')
    expect(migration).toContain('((left(new_value, 36)))')
  })

  it('the index serves that predicate (a scan with sequential scans switched off names it)', async () => {
    const plan = await getDb().begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`
      return (await tx`EXPLAIN SELECT id FROM audit_log WHERE left(new_value, 36) = ANY(${[u1.appUnitId]}::text[])`) as unknown as { 'QUERY PLAN': string }[]
    })
    expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toContain('audit_log_scope_idx')
  })

  it('returns the entries of the named scopes and no other, newest first, with a keyset cursor', async () => {
    await entry(u1.appUnitId, 'a.one')
    await entry(u2.appUnitId, 'a.two')
    await entry(u1.appUnitId, 'a.three')
    const rows = await readAuditScoped([u1.appUnitId], { limit: 50 })
    const mine = rows.filter((r) => Number(r.id) > floor)
    expect(mine.map((r) => r.field)).toEqual(['a.three', 'a.one'])
    const page = await readAuditScoped([u1.appUnitId], { limit: 1, before: Number(mine[0]!.id) })
    expect(page.map((r) => r.field)).toEqual(['a.one'])
  })

  it('an entry whose value does not start with a uuid is never returned for any scope', async () => {
    await writeAuditEntry({ userId: council.sub, field: 'legacy.entry', oldValue: null, newValue: `{"orgUnitId":"${u1.appUnitId}"}` })
    await writeAuditEntry({ userId: council.sub, field: 'legacy.entry', oldValue: null, newValue: `x${u1.appUnitId}:y` })
    const rows = await readAuditScoped([u1.appUnitId], { limit: 200 })
    expect(rows.filter((r) => r.field === 'legacy.entry')).toHaveLength(0)
  })

  it('validates the scope ids as uuids BEFORE the query, lower-cases them, and bounds the page size', async () => {
    await expect(readAuditScoped(["x' OR true --"], { limit: 10 })).rejects.toThrow(RangeError)
    await expect(readAuditScoped([u1.appUnitId, 'nope'], { limit: 10 })).rejects.toThrow(RangeError)
    await expect(readAuditScoped([u1.appUnitId], { limit: 0 })).rejects.toThrow(RangeError)
    await expect(readAuditScoped([u1.appUnitId], { limit: 10, before: -1 })).rejects.toThrow(RangeError)
    expect(await readAuditScoped([], { limit: 10 })).toEqual([])
    await entry(u1.appUnitId, 'case.test')
    const upper = await readAuditScoped([u1.appUnitId.toUpperCase()], { limit: 10 })
    expect(upper.some((r) => r.field === 'case.test')).toBe(true)
    // 230 entries of one scope, a limit of 1000: at most 200 come back
    await getDb().unsafe(`INSERT INTO audit_log (user_id, field, old_value, new_value) SELECT '${council.sub}', 'bulk.entry', NULL, '${u2.appUnitId}:' || g FROM generate_series(1, 230) g`)
    const many = await readAuditScoped([u2.appUnitId], { limit: 1000 })
    expect(MAX_AUDIT_LIMIT).toBe(200)
    expect(many).toHaveLength(200)
  })
})

describe('GET /api/rights/audit', () => {
  it('a committee admin of U1 sees U1 entries only; a council admin sees every committee and the administration body', async () => {
    await entry(u1.appUnitId, 'seen.u1')
    await entry(u2.appUnitId, 'seen.u2')
    await entry(w.administrationBodyId, 'seen.customer')
    const mine = (await data(await get(admin1))).filter((e) => e.field.startsWith('seen.'))
    expect(mine.map((e) => e.field)).toEqual(['seen.u1'])
    const all = (await data(await get(council))).filter((e) => e.field.startsWith('seen.')).map((e) => e.field).sort()
    expect(all).toEqual(['seen.customer', 'seen.u1', 'seen.u2'])
    // asking for another committee by name is the refusal of any other id
    expect((await get(admin1, `?unitId=${u2.appUnitId}`)).status).toBe(403)
    expect((await get(admin1, `?unitId=${u1.appUnitId}`)).status).toBe(200)
  })

  it('what a committee admin reaches comes from his live unit-scoped grants that carry idt.audit.read: a membership alone gives nothing, an office bundle does', async () => {
    const member = await w.person()
    await w.member(member, u1)
    expect((await get(member)).status).toBe(403)
    const holder = await w.person()
    await w.office(u1, { holder, capabilityKeys: ['idt.audit.read'] })
    await entry(u1.appUnitId, 'office.visible')
    expect((await data(await get(holder))).map((e) => e.field)).toContain('office.visible')
    expect((await get(holder, `?unitId=${u2.appUnitId}`)).status).toBe(403)
  })

  it('every entry this feature writes starts with a uuid and holds no address; actors go out as handles, never as a Keycloak id; the page size is bounded', async () => {
    const target = await w.person()
    // a real write through the route family
    const { POST } = await import('../../../routes/api/rights/grants/+server')
    const url = 'http://localhost/api/rights/grants'
    const event = { locals: { user: { id: admin1.sub, roles: [], groups: [], loa: 2, authTime: now() } }, params: {}, url: new URL(url), request: new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' }) }) }
    expect((await w.as(admin1.sub, async () => POST(event as never))).status).toBe(201)
    const rows = await getDb()`SELECT field, new_value FROM audit_log WHERE id > ${floor} AND field LIKE 'right.%'`
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows as unknown as { new_value: string }[]) {
      expect(r.new_value).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:/)
      expect(r.new_value).not.toContain('@')
    }
    const out = await data(await get(admin1))
    const mine = out.find((e) => e.field === 'right.grant')!
    expect(mine.actor).toBe(admin1.handle)
    expect(JSON.stringify(out)).not.toContain(admin1.sub)
    expect(out.length).toBeLessThanOrEqual(200)
    expect((await data(await get(admin1, '?limit=100000'))).length).toBeLessThanOrEqual(MAX_AUDIT_LIMIT)
    expect((await get(admin1, '?before=abc')).status).toBe(400)
  })

  it('a Keycloak id in an entry of an older writer (after the scope) goes out as the handle, never as the id', async () => {
    const member = await w.person()
    await writeAuditEntry({ userId: council.sub, field: 'member.unplace', oldValue: null, newValue: `${u1.appUnitId}:${member.sub}:reconciled` })
    const out = await data(await get(admin1))
    const e = out.find((x) => x.field === 'member.unplace')!
    expect(e.value).toBe(`${u1.appUnitId}:${member.handle}:reconciled`)
    expect(JSON.stringify(out)).not.toContain(member.sub)
    // the scope itself (a committee id) is left alone
    expect(e.value.startsWith(u1.appUnitId)).toBe(true)
  })

  it('a value that holds an address is redacted on the way out', async () => {
    await entry(u1.appUnitId, 'bad.entry', 'someone@example.org:ok')
    const out = (await data(await get(admin1))).find((e) => e.field === 'bad.entry')!
    expect(out.value).toBe(`${u1.appUnitId}:redacted`)
  })
})
