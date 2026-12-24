// What the committee page and the overview are told a person may not do, asked through the real evaluator.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { A, B, matrixFacts, type Persona } from '$lib/server/members-admin/testing/act-facts'
import { Role } from '$lib/auth/types'

const h = vi.hoisted(() => ({ facts: null as unknown, source: 'kernel' as 'app' | 'kernel' | 'down' }))
vi.mock('$lib/rights/load', () => ({ loadFacts: async () => h.facts }))
vi.mock('$lib/server/rollout', () => ({
  getRollout: async () => {
    if (h.source === 'down') throw new Error('unreadable')
    return h.source
  },
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ buildOrgTree: async () => [] }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ getDataProvider: () => undefined }))

import { rosterControls } from './roster-controls.server'
import { load as overviewLoad } from '../../committees/+page.server'

const as = (who: Persona) => (h.facts = matrixFacts(who))
const canCreate = async () => ((await (overviewLoad as (e: unknown) => Promise<{ canCreate: boolean }>)({ locals: { user: { id: 'u-1', roles: [Role.CouncilAdmin] } } }))).canCreate

beforeEach(() => {
  h.source = 'kernel'
})

describe('rosterControls', () => {
  it('takes nothing from a council admin, or from a committee admin in their committee', async () => {
    as('councilAdmin')
    expect(await rosterControls('u-1', A)).toEqual({ editRoster: true, editRoles: true, editStructure: true })
    as('committeeAdminA')
    expect(await rosterControls('u-1', A)).toEqual({ editRoster: true, editRoles: true, editStructure: true })
  })

  it('says where deleting and retrying are not to be offered', async () => {
    as('committeeAdminA')
    expect(await rosterControls('u-1', B)).toEqual({ editRoster: false, editRoles: false, editStructure: false, editUnit: false })
    as('officeRolesOnly')
    expect(await rosterControls('u-1', A)).toEqual({ editRoster: false, editRoles: true, editStructure: false, editUnit: false })
  })

  it('is nothing while the roster is kept in the app', async () => {
    h.source = 'app'
    as('plainMember')
    expect(await rosterControls('u-1', A)).toBeNull()
  })
})

describe('the create link of the overview', () => {
  it('follows the right the create route asks for, once the roster is in the kernel', async () => {
    as('councilAdmin')
    expect(await canCreate()).toBe(true)
    // the old role without the right in the kernel model: the create route would refuse
    as('plainMember')
    expect(await canCreate()).toBe(false)
    h.source = 'app'
    expect(await canCreate()).toBe(true)
  })
})

describe('a roster source that cannot be read', () => {
  it('counts as app for both pages, and is logged by each', async () => {
    h.source = 'down'
    as('plainMember')
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await rosterControls('u-1', A)).toBeNull()
    expect(await canCreate()).toBe(true)
    expect(logged.mock.calls).toEqual(Array(2).fill(['[committee-route] the roster source could not be read (code roster_source_unreadable, Error)']))
    logged.mockRestore()
  })
})
