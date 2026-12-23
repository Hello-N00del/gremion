// The server loads of the roles and offices pages: they read through the rights API and show its answer. Which committees are
// listed comes from the members-admin layer's own reach, not from a rule of the page.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const layer = vi.hoisted(() => ({ reachFor: vi.fn(), listOrgUnits: vi.fn() }))
vi.mock('$lib/server/members-admin/scope', () => ({ reachFor: layer.reachFor }))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnits: layer.listOrgUnits }))

import { load as rolesLoad } from './+page.server'
import { load as roleLoad } from './[key]/+page.server'
import { load as officesLoad } from '../offices/+page.server'
import { load as officeLoad } from '../offices/[id]/+page.server'

const A = '00000000-0000-7000-8000-000000000001'
const B = '00000000-0000-7000-8000-000000000002'
const O = '00000000-0000-7000-8000-000000000003'
const role = (key: string, unitId: string | null) => ({ key, labelDe: key, labelEn: key, unitId, rights: [], origin: 'customer_defined', state: 'active' })
const office = { id: O, seatId: O, unitId: A, title: 'Kasse', graceDays: 14, state: 'active', roleKey: 'ofc_000000000001', rights: [], bundleEmpty: true, holders: 1 }
const grant = (key: string, name: string, over: Record<string, unknown> = {}) => ({ key, kind: 'role', derived: true, state: 'active', validFrom: '2026-01-01T00:00:00.000Z', person: { handle: 'h', displayName: name }, ...over })

let answers: Record<string, [number, unknown]>
const asked: string[] = []
const fetch = vi.fn(async (url: string) => {
  asked.push(url)
  const [status, body] = answers[url] ?? [404, {}]
  return new Response(JSON.stringify(body), { status })
})
const ok = (data: unknown): [number, unknown] => [200, { success: true, data }]
const refused = (code: string): [number, unknown] => [403, { success: false, code, error: `text of ${code}` }]

const event = (query = '', params: Record<string, string> = {}, user: unknown = { id: 'u-1', roles: ['guest'] }) => ({ url: new URL(`http://app.test/members/x${query}`), params, fetch, locals: { auth: async () => (user ? { user } : null) } }) as never
const run = async (load: unknown, e: unknown) => (await (load as (e: unknown) => Promise<unknown>)(e)) as Record<string, any>

beforeEach(() => {
  asked.length = 0
  fetch.mockClear()
  layer.reachFor.mockReset().mockResolvedValue({ customerWide: false, units: [A] })
  layer.listOrgUnits.mockReset().mockResolvedValue([{ id: A, name: 'Plenum' }, { id: B, name: 'Anderes' }])
  answers = {
    [`/api/rights/roles?unitId=${A}`]: ok([role('cr_a', A), role('chair', null)]),
    [`/api/rights/assignable?unitId=${A}`]: ok([{ key: 'idt.members.view' }]),
    '/api/rights/roles': ok([role('cr_a', A), role('cr_c', null)]),
    '/api/rights/assignable': ok([]),
    [`/api/rights/offices?unitId=${A}`]: ok([office]),
    [`/api/rights/grants?unitId=${A}`]: ok([grant('ofc_000000000001', 'Ada Lovelace'), grant('ofc_000000000001', 'Later', { validFrom: '2999-01-01T00:00:00.000Z' }), grant('cr_a', 'Other'), grant('ofc_000000000001', 'By hand', { derived: false })]),
  }
})

describe('roles load', () => {
  it('lists the committees the person reaches and reads the first one through the API', async () => {
    const data = await run(rolesLoad, event())
    expect(data.units).toEqual([{ id: A, name: 'Plenum' }])
    expect(data.selected).toBe(A)
    expect(data.roles.map((r: { key: string }) => r.key)).toEqual(['cr_a', 'chair'])
    expect(data.rights).toEqual([{ key: 'idt.members.view' }])
    expect(data.error).toBeNull()
  })

  it('a customer-wide reach lists every committee, and the organisation view holds the roles of no committee', async () => {
    layer.reachFor.mockResolvedValue({ customerWide: true, units: [] })
    const data = await run(rolesLoad, event('?unit=customer'))
    expect(data.units.map((u: { id: string }) => u.id)).toEqual([A, B])
    expect(data.roles.map((r: { key: string }) => r.key)).toEqual(['cr_c'])
    expect(asked).toEqual(['/api/rights/roles', '/api/rights/assignable'])
  })

  it('shows the answer of the server for a committee it refuses', async () => {
    answers[`/api/rights/roles?unitId=${B}`] = refused('unit_scope')
    answers[`/api/rights/assignable?unitId=${B}`] = refused('unit_scope')
    const data = await run(rolesLoad, event(`?unit=${B}`))
    expect(data.error).toEqual({ message: 'text of unit_scope' })
    expect(data.roles).toEqual([])
  })

  it('reads nothing when there is no committee to manage', async () => {
    layer.reachFor.mockResolvedValue({ customerWide: false, units: [] })
    const data = await run(rolesLoad, event())
    expect(data.selected).toBeNull()
    expect(asked).toEqual([])
  })

  it('sends a visitor who is not signed in to the sign-in', async () => {
    await expect(run(rolesLoad, event('', {}, null))).rejects.toMatchObject({ status: 303, location: '/auth/login' })
  })

  it('finds a role of the committee, and answers 404 for any other key', async () => {
    const data = await run(roleLoad, event(`?unit=${A}`, { key: 'cr_a' }))
    expect(data.role.key).toBe('cr_a')
    await expect(run(roleLoad, event(`?unit=${A}`, { key: 'cr_zzz' }))).rejects.toMatchObject({ status: 404 })
  })
})

describe('offices load', () => {
  it('names the holders from the derived grants of the office, and only those who hold it now', async () => {
    const data = await run(officesLoad, event())
    expect(data.offices[0].holderNames).toEqual(['Ada Lovelace'])
    expect(asked).toContain(`/api/rights/grants?unitId=${A}`)
  })

  it('lists the offices without names when the grants may not be read', async () => {
    answers[`/api/rights/grants?unitId=${A}`] = refused('forbidden')
    const data = await run(officesLoad, event())
    expect(data.offices[0].holderNames).toEqual([])
    expect(data.error).toBeNull()
  })

  it('asks no grants when no office is held', async () => {
    answers[`/api/rights/offices?unitId=${A}`] = ok([{ ...office, holders: 0 }])
    await run(officesLoad, event())
    expect(asked).not.toContain(`/api/rights/grants?unitId=${A}`)
  })

  it('finds an office of the committee by its id, and answers 404 for any other', async () => {
    const data = await run(officeLoad, event(`?unit=${A}`, { id: O }))
    expect(data.office.id).toBe(O)
    await expect(run(officeLoad, event(`?unit=${A}`, { id: B }))).rejects.toMatchObject({ status: 404 })
  })

  it('a link without a committee leads to the list', async () => {
    await expect(run(officeLoad, event('', { id: O }))).rejects.toMatchObject({ status: 303, location: '/members/offices' })
  })
})
