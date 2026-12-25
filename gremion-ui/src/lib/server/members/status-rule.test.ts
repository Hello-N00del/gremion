// @vitest-environment node
// Whose account the switch "account active" may be turned for: the rule the status route applies and the member list shows.
import { describe, expect, it } from 'vitest'
import { Role } from '$lib/auth/types'
import { rankRefused, statusLock } from './status-rule'

const actor = (role: Role) => ({ id: 'sub-actor', roles: [role], preferredUsername: 'actor' })
const target = (roles: string[], over: Partial<{ id: string; handle: string }> = {}) => ({ id: 'sub-target', handle: 'target', roles, ...over })

describe('statusLock', () => {
  it('locks the own account, found by its id or by its user name', () => {
    expect(statusLock(actor(Role.ITAdmin), target([], { id: 'sub-actor' }))).toBe('own')
    expect(statusLock(actor(Role.ITAdmin), target([], { handle: 'actor' }))).toBe('own')
  })

  it('a council admin facing an IT admin is locked; every other pair of administrators is not', () => {
    expect(statusLock(actor(Role.CouncilAdmin), target(['it-admin']))).toBe('rank')
    expect(statusLock(actor(Role.ITAdmin), target(['council-admin']))).toBeUndefined()
    expect(statusLock(actor(Role.ITAdmin), target(['it-admin']))).toBeUndefined()
    expect(statusLock(actor(Role.CouncilAdmin), target(['council-admin', 'finance', 'member', 'guest']))).toBeUndefined()
  })

  it('a role outside the ladder locks nothing', () => {
    expect(rankRefused([Role.CouncilAdmin], ['vorstand', 'auditor', 'default-roles-tenant'])).toBe(false)
  })
})
