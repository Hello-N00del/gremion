// Ending offices in bulk needs one written reason (operator decision): it is entered once, travels as `basis.note` of the one kernel call and is
// recorded there for every office the call ends. The app's own audit entry carries the changeId that points to that record, never the text.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '$lib/server/db'
import { kernelRead } from '$lib/server/roster/kernel-read'
import { kernelWrite } from '$lib/server/roster/system-writer'
import { POST as endBulk } from '../../../routes/api/rights/tenures/end-bulk/+server'
import { groupMemberSetting } from './terms'
import { startRightsWorld, type Person, type RightsWorld, type Unit } from './testing/world'

let w: RightsWorld
let council: Person
let u1: Unit
let u2: Unit
let admin1: Person
let nobody: Person
let holder1: Person
let holder2: Person
// the audit trail is shared by every file of the suite: only what this test wrote counts
let floor = 0

async function call(p: Person, body: unknown): Promise<Response> {
  const url = 'http://localhost/api/rights/tenures/end-bulk'
  const event = {
    locals: { user: { id: p.sub, roles: [], groups: [], loa: 2, authTime: Math.floor(Date.now() / 1000) } },
    params: {},
    url: new URL(url),
    request: new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }
  return w.as(p.sub, () => (endBulk as unknown as (e: unknown) => Promise<Response>)(event))
}
const audits = async () =>
  (await getDb()`SELECT field, new_value FROM audit_log WHERE id > ${floor} ORDER BY id`) as unknown as { field: string; new_value: string }[]
const tenureLive = (id: string) =>
  kernelRead(async (tx) => ((await tx`SELECT 1 FROM idt.tenure WHERE tenure_id = ${id}::uuid AND idt.is_live(starts_on, ended_on, ended_at)`) as unknown as unknown[]).length > 0)
const bulkCalls = () => w.kernel.calls.filter((c) => c.op === 'endTenuresBulk')

beforeEach(async () => {
  w = await startRightsWorld()
  floor = Number(((await getDb()`SELECT coalesce(max(id), 0)::int AS m FROM audit_log`) as unknown as { m: number }[])[0]!.m)
  council = await w.person({ role: 'council_admin' })
  u1 = await w.unit()
  u2 = await w.unit()
  admin1 = await w.person()
  await w.bodyAdmin(admin1, u1)
  nobody = await w.person()
  holder1 = await w.person()
  holder2 = await w.person()
}, 120_000)
afterEach(async () => {
  await w?.close()
})

describe('POST /api/rights/tenures/end-bulk needs a written reason', () => {
  const MISSING: [string, object][] = [
    ['no basis', {}],
    ['a basis without a note', { basis: { kind: 'decision' } }],
    ['a note of blanks', { basis: { kind: 'decision', note: ' \n\t  ' } }],
    ['an empty note', { basis: { kind: 'paper', note: '' } }],
    ['a note that is no text', { basis: { kind: 'paper', note: 7 } }],
  ]

  it.each(MISSING)('%s: 422 reason_required, the office stays, the kernel is not asked, no audit entry', async (_name, extra) => {
    const o = await w.office(u1, { holder: holder1 })
    const r = await call(admin1, { tenureIds: [o.tenureId], now: true, ...extra })
    expect(r.status).toBe(422)
    const body = (await r.json()) as { success: boolean; code: string; error: string }
    expect([body.success, body.code]).toEqual([false, 'reason_required'])
    expect(body.error).toMatch(/Grund|reason/i)
    expect(bulkCalls()).toHaveLength(0)
    expect(await tenureLive(o.tenureId!)).toBe(true)
    expect(await audits()).toEqual([])
  })

  it('refuses before the ids are looked up: unknown ids without a reason answer the same 422', async () => {
    const r = await call(admin1, { tenureIds: [randomUUID()], now: true })
    expect([r.status, ((await r.json()) as { code: string }).code]).toEqual([422, 'reason_required'])
    expect(await audits()).toEqual([])
  })

  it('a person who may end offices nowhere learns nothing of the rule: 403 and no audit entry', async () => {
    const r = await call(nobody, { tenureIds: [randomUUID()], now: true })
    expect([r.status, ((await r.json()) as { code: string }).code]).toEqual([403, 'forbidden'])
    expect(await audits()).toEqual([])
  })

  it('one reason reaches the kernel once, trimmed, for the whole list; the audit entries name the changes and never the text', async () => {
    const o1 = await w.office(u1, { holder: holder1 })
    const o2 = await w.office(u2, { holder: holder2 })
    const r = await call(council, { tenureIds: [o1.tenureId, o2.tenureId], endedOn: '2027-03-31', basis: { kind: 'election', note: '  Ende der Wahlperiode  ' } })
    expect(r.status).toBe(200)
    expect(bulkCalls()).toHaveLength(1)
    expect(bulkCalls()[0]!.body).toMatchObject({ tenureIds: [o1.tenureId, o2.tenureId], endedOn: '2027-03-31', basis: { kind: 'election', note: 'Ende der Wahlperiode' } })
    const entries = await audits()
    expect(entries.filter((e) => e.field === 'office.end')).toHaveLength(2)
    for (const e of entries) expect(e.new_value).not.toContain('Wahlperiode')
  })

  it('a reason of more than 500 characters is a bad request; 500 characters with blanks around them pass', async () => {
    const o = await w.office(u1, { holder: holder1 })
    const long = await call(admin1, { tenureIds: [o.tenureId], now: true, basis: { kind: 'paper', note: 'x'.repeat(501) } })
    expect([long.status, ((await long.json()) as { code: string }).code]).toEqual([400, 'bad_request'])
    expect(await tenureLive(o.tenureId!)).toBe(true)
    const ok = await call(admin1, { tenureIds: [o.tenureId], now: true, basis: { kind: 'paper', note: `  ${'x'.repeat(500)}  ` } })
    expect(ok.status).toBe(200)
  })

  it('a request that is not well formed leaves no audit entry, also when the committee is out of reach; a well formed one is audited as refused', async () => {
    const foreign = await w.office(u2, { holder: holder2 })
    const basis = { kind: 'decision', note: 'Beschluss 3' }
    for (const body of [
      { tenureIds: [foreign.tenureId], now: true, endedOn: '2027-03-31', basis },
      { tenureIds: [foreign.tenureId], now: true, basis: { note: 'Beschluss 3' } },
      { tenureIds: [foreign.tenureId], now: true, basis, surprise: 1 },
    ]) {
      const r = await call(admin1, body)
      expect([r.status, ((await r.json()) as { code: string }).code]).toEqual([403, 'unit_scope'])
    }
    expect(await audits()).toEqual([])
    const wellFormed = await call(admin1, { tenureIds: [foreign.tenureId], now: true, basis })
    expect(wellFormed.status).toBe(403)
    expect((await audits()).map((e) => e.field)).toEqual(['office.end.refused'])
  })
})

describe('the setting of a group', () => {
  // a role owned by a unit; the made-up keys are free in every run: the world's close leaves no role behind that another file reads by them
  const ownRole = (unit: Unit, key: string, label: string, capabilityKeys: string[], o: { privileged?: boolean; state?: 'active' | 'retired' } = {}) =>
    kernelWrite(async (tx) => {
      await tx`
        INSERT INTO idt.role (role_key, customer_id, label_de, label_en, scope_level, privileged, capability_keys, origin, state, owner_org_unit_id, created_by_kind, updated_by_kind)
        VALUES (${key}, idt.current_customer_id(), ${label}, ${label}, 'body', ${o.privileged ?? false}, ${capabilityKeys}, 'customer_defined', ${o.state ?? 'active'}, ${unit.unitId}, 'system', 'system')`
    })
  const newKey = () => `cr_${randomUUID().replace(/-/g, '').slice(0, 12)}`

  it('names the stored value and the group\'s own roles the database accepts, with what each allows', async () => {
    const group = await w.unit({ kind: 'group' })
    const other = await w.unit({ kind: 'group' })
    const mine = newKey()
    await ownRole(group, mine, 'Werkstatt', ['cal.event.create'])
    await ownRole(group, newKey(), 'Leitung', ['idt.membership.manage'])
    await ownRole(group, newKey(), 'Kasse', [], { privileged: true })
    await ownRole(group, newKey(), 'Alt', [], { state: 'retired' })
    await ownRole(other, newKey(), 'Fremd', [])
    const setting = await groupMemberSetting(group.appUnitId)
    expect(setting?.current).toBeNull()
    expect(setting?.roles.map((r) => r.key)).toEqual([mine])
    expect(setting?.roles[0]).toMatchObject({ labelDe: 'Werkstatt', labelEn: 'Werkstatt' })
    expect(setting?.roles[0]?.rights).toHaveLength(1)
    await kernelWrite(async (tx) => {
      await tx`UPDATE idt.org_unit SET member_role_key = 'helper' WHERE org_unit_id = ${group.unitId}`
    })
    expect((await groupMemberSetting(group.appUnitId))?.current).toBe('helper')
  })

  it('is nothing for a unit that is no group, and for a unit that does not exist', async () => {
    expect(await groupMemberSetting(u1.appUnitId)).toBeNull()
    expect(await groupMemberSetting(randomUUID())).toBeNull()
  })
})
