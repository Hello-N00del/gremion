// The reach of a caller and the role they grant under (user management, U17), over facts: pure.
import { describe, expect, it } from 'vitest'
import { vendorRoleFacts, type Facts, type GrantFact } from '@gremion/rights'
import { granterRoleOf } from './grants'
import { reachOf, type UnitRef } from './scope'

const V = '0195a000-0000-7000-8000-0000000000b0'
const B1 = '0195a000-0000-7000-8000-0000000000b1'
const B2 = '0195a000-0000-7000-8000-0000000000b2'
const U1 = '0195a000-0000-7000-8000-0000000000c1'
const U2 = '0195a000-0000-7000-8000-0000000000c2'
const g = (roleKey: string, bodyId: string, resourceId: string | null, o: Partial<GrantFact> = {}): GrantFact => ({ kind: 'role', roleKey, bodyId, resourceId, validFrom: new Date(0), validUntil: null, state: 'active', ...o }) as GrantFact
const facts = (grants: GrantFact[], accountActive = true): Facts => ({
  grants,
  unitBody: new Map([[U1, B1], [U2, B2]]),
  verwaltungBodyId: V,
  roles: vendorRoleFacts(),
  now: new Date('2026-12-16T12:00:00Z'),
  disabledModules: new Set(),
  votingUnits: new Set(),
  officeUnits: new Set(),
  accountActive,
})
const unit = (appUnitId: string, bodyId: string): UnitRef => ({ appUnitId, orgUnitId: appUnitId, bodyId, kindKey: 'committee', state: 'active' })

describe('reachOf: where a person may act, from LIVE grants', () => {
  it('a committee admin reaches his committee, customer-wide is false', () => {
    expect(reachOf(facts([g('body_admin', B1, U1)]), 'idt.audit.read')).toEqual({ customerWide: false, units: [U1] })
  })
  it('a council admin is customer-wide', () => {
    expect(reachOf(facts([g('council_admin', V, null)]), 'idt.audit.read').customerWide).toBe(true)
  })
  it('a membership grant (member bundle) carries no audit right: no reach', () => {
    expect(reachOf(facts([g('member', B1, U1)]), 'idt.audit.read')).toEqual({ customerWide: false, units: [] })
  })
  it('an ended, a not yet started and a revoked grant give no reach; a body-wide grant gives no unit reach', () => {
    const f = facts([
      g('body_admin', B1, U1, { validUntil: new Date('2026-12-01T00:00:00Z') }),
      g('body_admin', B2, U2, { validFrom: new Date('2027-01-01T00:00:00Z') }),
      g('body_admin', B2, U2, { state: 'revoked' }),
      g('body_admin', B1, null),
    ])
    expect(reachOf(f, 'idt.audit.read')).toEqual({ customerWide: false, units: [] })
  })
  it('a capability grant restricted to a committee counts for that committee; a retired role does not', () => {
    const cap: GrantFact = { kind: 'capability', capabilityKey: 'idt.audit.read', bodyId: B2, resourceId: U2, validFrom: new Date(0), validUntil: null, state: 'active' } as GrantFact
    expect(reachOf(facts([cap]), 'idt.audit.read').units).toEqual([U2])
    const f = facts([g('cr_000000000001', B1, U1)])
    ;(f.roles as Map<string, unknown>).set('cr_000000000001', { capabilityKeys: ['idt.audit.read'], scopeLevel: 'body', state: 'retired' })
    expect(reachOf(f, 'idt.audit.read').units).toEqual([])
    ;(f.roles as Map<string, unknown>).set('cr_000000000001', { capabilityKeys: ['idt.audit.read'], scopeLevel: 'body', state: 'active' })
    expect(reachOf(f, 'idt.audit.read').units).toEqual([U1])
  })
  it('an account that is not active reaches nothing', () => {
    expect(reachOf(facts([g('council_admin', V, null)], false), 'idt.audit.read')).toEqual({ customerWide: false, units: [] })
  })
})

describe('granterRoleOf: the built-in role the caller verifiably holds', () => {
  it('prefers council admin, then IT admin, then the committee admin of THIS committee', () => {
    expect(granterRoleOf(facts([g('body_admin', B1, U1), g('it_admin', V, null), g('council_admin', V, null)]), unit(U1, B1))).toBe('council_admin')
    expect(granterRoleOf(facts([g('body_admin', B1, U1), g('it_admin', V, null)]), unit(U1, B1))).toBe('it_admin')
    expect(granterRoleOf(facts([g('body_admin', B1, U1)]), unit(U1, B1))).toBe('body_admin')
  })
  it('the committee admin of another committee names nothing here; customer scope needs a customer-wide role', () => {
    expect(granterRoleOf(facts([g('body_admin', B2, U2)]), unit(U1, B1))).toBeNull()
    expect(granterRoleOf(facts([g('body_admin', B1, U1)]), null)).toBeNull()
    expect(granterRoleOf(facts([g('council_admin', V, null)]), null)).toBe('council_admin')
  })
  it('a lapsed or revoked grant is not held', () => {
    expect(granterRoleOf(facts([g('council_admin', V, null, { validUntil: new Date('2026-12-01T00:00:00Z') }), g('it_admin', V, null, { state: 'revoked' })]), null)).toBeNull()
  })
})
