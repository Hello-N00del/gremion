// What the two invite pages load: nothing before the cutover, the right for any committee with no old gate, the committees the
// person reaches, and for the open invitations the committee names and the text of what failed.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { A, B, matrixFacts, type Persona } from '$lib/server/members-admin/testing/act-facts'

const h = vi.hoisted(() => ({
  source: 'kernel' as 'app' | 'kernel',
  reach: { customerWide: false, units: [] as string[] },
  facts: null as unknown,
  requireRight: vi.fn(),
}))
vi.mock('$lib/rights/load', () => ({ loadFacts: async () => h.facts }))
vi.mock('$lib/server/rollout', () => ({ getRollout: async () => h.source }))
vi.mock('$lib/rights/check', () => ({ requireRight: h.requireRight }))
vi.mock('$lib/server/members-admin/scope', async (original) => ({ ...(await original<object>()), reachFor: async () => h.reach }))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnits: async () => [{ id: A, name: 'Plenum' }, { id: B, name: 'Referat' }] }))

import { load as inviteLoad } from '../invite/+page.server'
import { load as pendingLoad } from './+page.server'
import { m } from '$lib/i18n/paraglide/messages.js'

const user = { id: 'u1', roles: [] }
const locals = { auth: async () => ({ user }) }
const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 })
const api = vi.fn<(url: string) => Promise<Response>>()
const run = (load: unknown, over: Record<string, unknown> = {}) => (load as (e: unknown) => Promise<Record<string, unknown>>)({ locals, fetch: api, url: new URL('http://localhost/members/invite'), ...over })

const person = (who: Persona, reach: { customerWide: boolean; units: string[] }) => {
  h.facts = matrixFacts(who)
  h.reach = reach
}

const row = (over: Record<string, unknown>) => ({ inviteId: 'i', unitId: A, lastErrorCode: null, ...over })

beforeEach(() => {
  h.source = 'kernel'
  person('committeeAdminA', { customerWide: false, units: [A] })
  h.requireRight.mockReset()
  api.mockReset()
})

describe.each([
  ['invite', inviteLoad],
  ['pending', pendingLoad],
] as const)('the %s page', (name, load) => {
  it('is not served before the cutover, and reads nothing', async () => {
    h.source = 'app'
    await expect(run(load)).rejects.toMatchObject({ status: 303, location: '/members' })
    expect(api).not.toHaveBeenCalled()
  })

  it('asks for the sign-in without a session', async () => {
    await expect(run(load, { locals: { auth: async () => null } })).rejects.toMatchObject({ status: 303, location: '/auth/login' })
  })

  it('asks for the invite right in any committee, with no old gate', async () => {
    api.mockImplementation(async () => ok({ invites: [], directoryUnavailable: false, truncated: false }))
    await run(load)
    expect(h.requireRight).toHaveBeenCalledTimes(1)
    const spec = h.requireRight.mock.calls[0]![2] as Record<string, unknown>
    expect(spec).toEqual({ right: 'idt.invite.send', scope: 'any-unit', site: `page:members/${name}`, module: 'kernel' })
  })
})

describe('invite page data', () => {
  it('a committee admin: their own committees only, and no role of the whole organisation is asked for', async () => {
    const data = await run(inviteLoad)
    expect(data.units).toEqual([{ id: A, name: 'Plenum' }])
    expect(data.customerWide).toBe(false)
    expect(data.customerRoles).toEqual([])
    expect(data.lifespanSeconds).toBe(259200)
    expect(api).not.toHaveBeenCalled()
  })

  it('a council admin: every committee, and the roles of the organisation that can be given by hand', async () => {
    person('councilAdmin', { customerWide: true, units: [] })
    const role = (key: string, scope: string, grantable: boolean) => ({ key, labelDe: key, labelEn: key, scope, grantable, rights: [] })
    api.mockResolvedValue(ok([role('auditor', 'customer', true), role('chair', 'unit', true), role('old', 'customer', false)]))
    const data = await run(inviteLoad)
    expect(data.units).toHaveLength(2)
    expect(data.customerRoles).toEqual([{ key: 'auditor', labelDe: 'auditor', labelEn: 'auditor' }])
    expect(api.mock.calls.map(([u]) => u)).toEqual(['/api/rights/roles'])
  })
})

describe('invite page data: only what the person may choose', () => {
  it('an IT admin: every committee and no committee, and no role of the whole organisation', async () => {
    person('itAdmin', { customerWide: true, units: [] })
    const data = await run(inviteLoad)
    expect(data.units).toEqual([{ id: A, name: 'Plenum' }, { id: B, name: 'Referat' }])
    expect(data).toMatchObject({ customerWide: true, customerRoles: [], customerRolesFailed: false })
    expect(api).not.toHaveBeenCalled()
  })

  it('a committee the person may not place somebody in is not offered', async () => {
    person('officeInviteOnly', { customerWide: false, units: [A] })
    expect((await run(inviteLoad)).units).toEqual([])
  })

  it('a committee where the person may not give roles is marked', async () => {
    person('officeInviteAndMembers', { customerWide: false, units: [A] })
    expect((await run(inviteLoad)).units).toEqual([{ id: A, name: 'Plenum', canGrant: false }])
  })

  it('without the right to add a person, nobody is invited without a committee', async () => {
    person('officeInviteOnly', { customerWide: true, units: [] })
    api.mockResolvedValue(ok([]))
    expect((await run(inviteLoad)).customerWide).toBe(false)
  })
})

describe('the roles of the whole organisation, when they cannot be read', () => {
  beforeEach(() => {
    person('councilAdmin', { customerWide: true, units: [] })
  })

  it.each([
    ['a failing read', () => new Response(JSON.stringify({ success: false, code: 'roster_unreadable', error: 'x' }), { status: 503 }), 'status 503, code roster_unreadable'],
    ['an answer that is not the API\'s own', () => new Response('<html>', { status: 500 }), 'status 500, code none'],
  ])('%s is told to the page and logged by status and code', async (_what, make, line) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    api.mockImplementation(async () => make())
    const data = await run(inviteLoad)
    expect(data).toMatchObject({ customerRoles: [], customerRolesFailed: true })
    expect(logged.mock.calls.flat().join(' ')).toContain(line)
    logged.mockRestore()
  })

  it('a person without the right to read roles is told nothing', async () => {
    api.mockResolvedValue(new Response(JSON.stringify({ success: false, code: 'forbidden', error: 'x' }), { status: 403 }))
    expect(await run(inviteLoad)).toMatchObject({ customerRoles: [], customerRolesFailed: false })
  })
})

describe('pending page data', () => {
  it('adds the committee name and the text of what failed', async () => {
    api.mockResolvedValue(ok({ invites: [row({ lastErrorCode: 'mail_failed' }), row({ unitId: null })], directoryUnavailable: true, truncated: false }))
    const data = await run(pendingLoad)
    expect(api.mock.calls.map(([u]) => u)).toEqual(['/api/members/invite/pending'])
    expect(data.invites).toEqual([
      expect.objectContaining({ unitName: 'Plenum', errorText: m['api.invite.mail_failed']() }),
      expect.objectContaining({ unitName: null, errorText: null }),
    ])
    expect(data).toMatchObject({ directoryUnavailable: true, maxResends: 5, error: null })
  })

  it('a refused list says why and shows nothing', async () => {
    api.mockResolvedValue(new Response(JSON.stringify({ success: false, code: 'forbidden', error: 'Dafür fehlt dir das Recht.' }), { status: 403 }))
    const data = await run(pendingLoad)
    expect(data).toMatchObject({ invites: [], error: { message: 'Dafür fehlt dir das Recht.' } })
  })
})
