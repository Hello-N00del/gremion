// A committee admin works from the first release (user management, U17; Review Focus 3): with EVERY rights mode at `shadow` (before any flip) a body_admin of
// U1 who holds NO realm role gets 200 on the roles, offices, grants and voting routes of U1 and 403 `unit_scope` on U2; a person with no grants gets 403 on every
// route; an admin grant calls the realm projection once. These routes have no old gate: the mode of a module never touches them.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '$lib/server/db'
import { startRightsWorld, type Person, type RightsWorld, type Unit } from '$lib/server/members-admin/testing/world'

import { POST as rolesPOST } from './roles/+server'
import { POST as officesPOST } from './offices/+server'
import { POST as grantsPOST } from './grants/+server'
import { POST as adminsPOST } from './admins/+server'
import { PATCH as votingPATCH } from './memberships/[id]/voting/+server'
import { GET as auditGET } from './audit/+server'

let w: RightsWorld
let u1: Unit
let u2: Unit
let admin1: Person
let nobody: Person
let target: Person

const now = () => Math.floor(Date.now() / 1000)
async function call(handler: unknown, p: Person, path: string, body?: unknown, method = 'POST', query = ''): Promise<Response> {
  const url = `http://localhost${path}${query}`
  const params = Object.fromEntries([...path.matchAll(/\/memberships\/([^/]+)\//g)].map((m) => ['id', m[1]!]))
  const event = {
    locals: { user: { id: p.sub, roles: [], groups: [], loa: 2, authTime: now() } },
    params,
    url: new URL(url),
    request: new Request(url, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
  }
  return w.as(p.sub, () => (handler as (e: never) => Promise<Response>)(event as never))
}
const code = async (r: Response) => ((await r.json()) as { code?: string }).code

beforeEach(async () => {
  w = await startRightsWorld()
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

describe('a body_admin of U1 with no realm role, every rights mode at shadow', () => {
  it('has no rollout flag of the rights modes set at all, and no realm role', async () => {
    const flags = (await getDb()`SELECT key FROM rollout_flag WHERE key LIKE 'rights.mode.%'`) as unknown as unknown[]
    expect(flags).toHaveLength(0)
  })

  it('gets 200/201 on the roles, offices, grants and voting routes of U1 and 403 unit_scope on U2', async () => {
    const member = await w.member(target, u1, { voting: false, kind: 'non_voting_helper' })
    const memberOther = await w.member(nobody, u2)
    const role = await call(rolesPOST, admin1, '/api/rights/roles', { unitId: u1.appUnitId, labelDe: 'a', labelEn: 'a', capabilityKeys: [] })
    const office = await call(officesPOST, admin1, '/api/rights/offices', { unitId: u1.appUnitId, name: 'Kasse' })
    const grant = await call(grantsPOST, admin1, '/api/rights/grants', { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' })
    const voting = await call(votingPATCH, admin1, `/api/rights/memberships/${member}/voting/`, { voting: true, basis: { kind: 'paper' } }, 'PATCH')
    expect([role.status, office.status, grant.status, voting.status]).toEqual([201, 201, 201, 200])

    const roleX = await call(rolesPOST, admin1, '/api/rights/roles', { unitId: u2.appUnitId, labelDe: 'a', labelEn: 'a', capabilityKeys: [] })
    const officeX = await call(officesPOST, admin1, '/api/rights/offices', { unitId: u2.appUnitId, name: 'Kasse' })
    const grantX = await call(grantsPOST, admin1, '/api/rights/grants', { handle: target.handle, unitId: u2.appUnitId, kind: 'capability', key: 'idt.members.view' })
    const votingX = await call(votingPATCH, admin1, `/api/rights/memberships/${memberOther}/voting/`, { voting: false }, 'PATCH')
    expect([roleX, officeX, grantX, votingX].map((r) => r.status)).toEqual([403, 403, 403, 403])
    expect(await Promise.all([roleX, officeX, grantX, votingX].map(code))).toEqual(['unit_scope', 'unit_scope', 'unit_scope', 'unit_scope'])
  })

  it('appoints a committee admin of his own committee: one projection, and none for the committee he does not reach', async () => {
    const ok = await call(adminsPOST, admin1, '/api/rights/admins', { handle: target.handle, level: 'unit', unitId: u1.appUnitId })
    expect(ok.status).toBe(201)
    expect(w.projections).toEqual([target.personId])
    const refused = await call(adminsPOST, admin1, '/api/rights/admins', { handle: nobody.handle, level: 'unit', unitId: u2.appUnitId })
    expect([refused.status, await code(refused)]).toEqual([403, 'unit_scope'])
    expect(w.projections).toEqual([target.personId])
    // nor a customer-wide one: the committee admin has no customer-wide reach
    const wide = await call(adminsPOST, admin1, '/api/rights/admins', { handle: nobody.handle, level: 'customer', role: 'it_admin' })
    expect([wide.status, await code(wide)]).toEqual([403, 'unit_scope'])
  })
})

describe('a person with no grants', () => {
  it('gets 403 forbidden on every route, with a well formed and with a malformed request', async () => {
    const m = randomUUID()
    const calls: [unknown, string, unknown, string][] = [
      [rolesPOST, '/api/rights/roles', { unitId: u1.appUnitId, labelDe: 'a', labelEn: 'a', capabilityKeys: [] }, 'POST'],
      [officesPOST, '/api/rights/offices', { unitId: u1.appUnitId, name: 'x' }, 'POST'],
      [grantsPOST, '/api/rights/grants', { handle: target.handle, unitId: u1.appUnitId, kind: 'capability', key: 'idt.members.view' }, 'POST'],
      [adminsPOST, '/api/rights/admins', { handle: target.handle, level: 'unit', unitId: u1.appUnitId }, 'POST'],
      [votingPATCH, `/api/rights/memberships/${m}/voting/`, { voting: true }, 'PATCH'],
      [rolesPOST, '/api/rights/roles', { nonsense: true }, 'POST'],
    ]
    for (const [h, path, body, method] of calls) {
      const r = await call(h, nobody, path, body, method)
      expect([path, r.status, await code(r)]).toEqual([path, 403, 'forbidden'])
    }
    expect(w.kernel.calls).toHaveLength(0)
    expect(w.projections).toHaveLength(0)
  })

  it('and sees no audit entries', async () => {
    expect((await call(auditGET, nobody, '/api/rights/audit', undefined, 'GET')).status).toBe(403)
  })
})
