// The committee write routes and their audit entries, and what they answer when the roster source cannot be read. Real handlers and database;
// the audit writer and the provisioning pass can be made to fail.
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '$lib/server/db'
import { getOrgUnit, listOrgUnitMembers } from '$lib/server/governance/org-units-db'
import { clearLegacyRoster, legacy } from '$lib/server/roster/testing/backfill-world'

const h = vi.hoisted(() => ({
  auditDown: new Set<string>(),
  provisioning: 'ok' as 'ok' | 'failed',
  flagUnreadable: false,
}))

vi.mock('$lib/server/audit-db', async (orig) => {
  const real = await orig<typeof import('$lib/server/audit-db')>()
  return {
    ...real,
    writeAuditEntry: (entry: Parameters<typeof real.writeAuditEntry>[0], tx?: Parameters<typeof real.writeAuditEntry>[1]) =>
      h.auditDown.has(entry.field) ? Promise.reject(new Error('scripted audit failure')) : real.writeAuditEntry(entry, tx),
  }
})
vi.mock('$lib/server/rollout', async (orig) => {
  const real = await orig<typeof import('$lib/server/rollout')>()
  return { ...real, getRollout: (key: 'roster.source') => (h.flagUnreadable ? Promise.reject(new Error('scripted flag failure')) : real.getRollout(key)) }
})
// the gate is not the subject: every check admits
vi.mock('$lib/rights/check', async (orig) => ({ ...(await orig<typeof import('$lib/rights/check')>()), checkRight: async () => true }))
vi.mock('$lib/server/keycloak-admin', async (orig) => {
  const real = await orig<typeof import('$lib/server/keycloak-admin')>()
  const kc = { listGroups: async () => [], listUserGroups: async () => [], getUser: async () => ({ id: 'x', firstName: 'A', lastName: 'B', username: 'u', email: 'a@example.org', enabled: true }) }
  return { ...real, getKeycloakAdminClientForCurrentTenant: () => kc, getKeycloakAdminClient: () => kc }
})
vi.mock('$lib/server/governance/provisioning/orchestrator', async (orig) => {
  const real = await orig<typeof import('$lib/server/governance/provisioning/orchestrator')>()
  return {
    ...real,
    provisionOrgUnit: async (id: string) => ({ orgUnitId: id, overall: h.provisioning, subsystems: h.provisioning === 'ok' ? [] : [{ subsystem: 'keycloak', status: 'failed', error: 'scripted', willRetry: true }] }),
    deprovisionOrgUnit: async (id: string) => ({ orgUnitId: id, overall: 'ok', subsystems: [] }),
    addMember: async (...args: Parameters<typeof real.addMember>) => {
      await real.addMember(args[0], args[1], args[2], args[3], args[4], {} as never, args[6])
      return { orgUnitId: args[0], overall: 'ok' as const, subsystems: [] }
    },
  }
})

import { PATCH, DELETE } from './[id]/+server'
import { POST as membersPOST } from './[id]/members/+server'
import { POST as rolesPOST } from './[id]/roles/+server'
import { POST as assignPOST } from './[id]/roles/[roleId]/assign/+server'
import { POST as revokePOST } from './[id]/roles/[roleId]/revoke/+server'
import { POST as committeesPOST } from './+server'
import { POST as groupsPOST } from '../../groups/+server'

const ACTOR = '00000000-0000-7000-8000-000000000001'

const ev = (params: Record<string, string>, body?: unknown, method = 'POST') =>
  ({
    params,
    url: new URL('http://x.test/api'),
    request: new Request('http://x.test/api', body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    locals: { user: { id: ACTOR, roles: ['council-admin'], groups: [], signInAt: Math.floor(Date.now() / 1000) }, auth: async () => ({ user: { id: ACTOR, roles: ['council-admin'], groups: [], email: 'x@example.org', name: 'x' } }) },
  }) as never
const body = async (res: Response) => (await res.json()) as Record<string, unknown>
const named = async (name: string) => (await getDb()<{ id: string }[]>`SELECT id::text AS id FROM org_units WHERE name = ${name}`) as { id: string }[]
const unitName = () => `Gremium ${randomUUID().slice(0, 8)}`
const parentOfCommittees = () => legacy.unit({ name: unitName(), kind: 'council' })
const warningFor = (field: string) => expect.arrayContaining([expect.objectContaining({ code: 'audit_failed', detail: field })])

beforeEach(async () => {
  h.auditDown.clear()
  h.provisioning = 'ok'
  h.flagUnreadable = false
  await clearLegacyRoster()
})
afterEach(() => {
  h.flagUnreadable = false
})
afterAll(async () => {
  await clearLegacyRoster()
})

/** a request store, so that a route's warnings reach its answer */
const run = async (fn: () => Response | Promise<Response>): Promise<Response> => {
  const { runWithRequestStore } = await import('$lib/rights/request-store')
  return runWithRequestStore({ accessToken: null }, async () => fn())
}

describe('app mode: an act that had no audit entry before is never answered with an error because its entry failed', () => {
  it('create committee: 201 with the warning audit_failed; the committee stands', async () => {
    const parent = await parentOfCommittees()
    const name = unitName()
    h.auditDown.add('org_unit.create')
    const res = await run(() => committeesPOST(ev({}, { name, parentId: parent })))
    expect(res.status).toBe(201)
    expect(await body(res)).toMatchObject({ success: true, warnings: warningFor('org_unit.create') })
    expect(await named(name)).toHaveLength(1)
  })

  it('create committee and group with a failed provisioning: 502 and the row is cleaned up although the entry failed', async () => {
    const parent = await parentOfCommittees()
    h.auditDown.add('org_unit.create')
    h.provisioning = 'failed'
    const name = unitName()
    expect((await run(() => committeesPOST(ev({}, { name, parentId: parent })))).status).toBe(502)
    expect(await named(name)).toHaveLength(0)
    const group = unitName()
    expect((await run(() => groupsPOST(ev({}, { name: group })))).status).toBe(502)
    expect(await named(group)).toHaveLength(0)
  })

  it('update, office create, assign and revoke: the act is answered as done, with the warning', async () => {
    const unit = await parentOfCommittees()
    const holder = randomUUID()
    await legacy.member({ unit, sub: holder })
    for (const f of ['org_unit.update', 'office.create', 'office.assign', 'office.end']) h.auditDown.add(f)

    const patched = await run(() => PATCH(ev({ id: unit }, { description: 'x' }, 'PATCH')))
    expect(patched.status).toBe(200)
    expect(await body(patched)).toMatchObject({ warnings: warningFor('org_unit.update') })

    const created = await run(() => rolesPOST(ev({ id: unit }, { name: 'Sprecherin', isElected: false })))
    expect(created.status).toBe(201)
    const createdBody = await body(created)
    expect(createdBody).toMatchObject({ warnings: warningFor('office.create') })
    const roleId = (createdBody.data as { id: string }).id

    const assign = () => run(() => assignPOST(ev({ id: unit, roleId }, { userKeycloakId: holder, startDate: '2026-01-01', endDate: '2027-01-01' })))
    expect((await assign()).status).toBe(201)
    const again = await assign()
    expect(again.status).toBe(201)
    expect(await body(again)).toMatchObject({ warnings: expect.arrayContaining([expect.objectContaining({ detail: 'office.assign' }), expect.objectContaining({ detail: 'office.end' })]) })

    const revoked = await run(() => revokePOST(ev({ id: unit, roleId }, { reason: 'test' })))
    expect(revoked.status).toBe(200)
    expect(await body(revoked)).toMatchObject({ warnings: warningFor('office.end') })
  })

  it('a vote given with a placement: the entry that existed before is still thrown, the new vote entry is only a warning', async () => {
    const unit = await parentOfCommittees()
    h.auditDown.add('member.voting.set')
    const sub = randomUUID()
    const res = await run(() => membersPOST(ev({ id: unit }, { userKeycloakId: sub, voting: true })))
    expect(res.status).toBe(201)
    expect(await body(res)).toMatchObject({ warnings: warningFor('member.voting.set') })
    h.auditDown.add('member.place')
    await expect(run(() => membersPOST(ev({ id: unit }, { userKeycloakId: randomUUID() })))).rejects.toThrow('scripted audit failure')
  })

  it('delete had an audit entry before: its failure is still thrown', async () => {
    const unit = await parentOfCommittees()
    h.auditDown.add('org_unit.delete')
    await expect(run(() => DELETE(ev({ id: unit }, undefined, 'DELETE')))).rejects.toThrow('scripted audit failure')
  })
})

describe('the roster source cannot be read', () => {
  it('the write routes that decide by it answer 503 roster_source_unreadable and write nothing', async () => {
    const unit = await parentOfCommittees()
    const before = (await getOrgUnit(unit))!.name
    h.flagUnreadable = true
    const answers = [
      await run(() => PATCH(ev({ id: unit }, { name: 'Anders' }, 'PATCH'))),
      await run(() => membersPOST(ev({ id: unit }, { userKeycloakId: randomUUID() }))),
      await run(() => DELETE(ev({ id: unit }, undefined, 'DELETE'))),
    ]
    for (const res of answers) {
      expect(res.status).toBe(503)
      expect(await body(res)).toMatchObject({ code: 'roster_source_unreadable', retryable: true })
    }
    h.flagUnreadable = false
    expect((await getOrgUnit(unit))!.name).toBe(before)
    expect(await listOrgUnitMembers(unit)).toEqual([])
  })
})
