// What the offices pages' data says a person may not do, asked through the real evaluator: nothing for a council admin or a committee admin
// of the committee, and the part that is missing for an office holder.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { A, matrixFacts, type Persona } from '$lib/server/members-admin/testing/act-facts'

const h = vi.hoisted(() => ({ facts: null as unknown }))
vi.mock('$lib/rights/load', () => ({ loadFacts: async () => h.facts }))
vi.mock('$lib/server/members-admin/scope', () => ({ reachFor: async () => ({ customerWide: true, units: [] }) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnits: async () => [] }))

import { load as listLoad } from './+page.server'
import { load as detailLoad } from './[id]/+page.server'

const O = '00000000-0000-7000-8000-000000000003'
const office = { id: O, seatId: O, unitId: A, title: 'Kasse', graceDays: 14, state: 'active', roleKey: 'ofc_000000000001', rights: [], bundleEmpty: true, holders: 0 }

const fetch = vi.fn(async (url: string) => new Response(JSON.stringify({ success: true, data: url.startsWith('/api/rights/offices') ? [office] : [] }), { status: 200 }))
const event = { url: new URL(`http://app.test/members/offices?unit=${A}`), params: { id: O }, fetch, locals: { auth: async () => ({ user: { id: 'u-1' } }) } } as never
const run = async (load: unknown, who: Persona) => {
  h.facts = matrixFacts(who)
  const data = (await (load as (e: unknown) => Promise<unknown>)(event)) as Record<string, unknown>
  return Object.fromEntries(Object.entries(data).filter(([k]) => k.startsWith('may')))
}

beforeEach(() => {
  fetch.mockClear()
})

describe('offices list load', () => {
  it.each(['councilAdmin', 'committeeAdminA', 'itAdmin'] as const)('takes nothing from a %s', async (who) => {
    expect(await run(listLoad, who)).toEqual({})
  })

  it('takes creating from a person without the structure right, and the rights from one without the role right', async () => {
    expect(await run(listLoad, 'officeRolesOnly')).toEqual({ mayCreate: false })
    expect(await run(listLoad, 'officeStructureOnly')).toEqual({ mayPickRights: false })
    expect(await run(listLoad, 'plainMember')).toEqual({ mayCreate: false, mayPickRights: false })
  })
})

describe('office page load', () => {
  it.each(['councilAdmin', 'committeeAdminA', 'itAdmin'] as const)('takes nothing from a %s', async (who) => {
    expect(await run(detailLoad, who)).toEqual({})
  })

  it('takes title and grace period, or the rights, as the route asks for them', async () => {
    expect(await run(detailLoad, 'officeRolesOnly')).toEqual({ mayEditBasics: false })
    expect(await run(detailLoad, 'officeStructureOnly')).toEqual({ mayEditRights: false })
    expect(await run(detailLoad, 'plainMember')).toEqual({ mayEditBasics: false, mayEditRights: false })
  })
})
