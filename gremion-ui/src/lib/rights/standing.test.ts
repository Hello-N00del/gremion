// @vitest-environment node
// The customer-level standing and the target rule (user management, U15a): pure, over facts.
import { describe, expect, it } from 'vitest'
import type { Facts } from '@gremion/rights'
import { customerRoleKeys, targetRefusal } from './standing'

const BODY = 'body-verwaltung'
const NOW = new Date('2026-12-16T12:00:00Z')

interface G { role: string; body?: string; resourceId?: string | null; state?: string; from?: Date; until?: Date | null }
const facts = (grants: G[], o: { active?: boolean; retired?: string[]; unit?: string[] } = {}): Facts => ({
  grants: grants.map((g) => ({
    kind: 'role' as const,
    roleKey: g.role,
    bodyId: g.body ?? BODY,
    resourceId: g.resourceId ?? null,
    validFrom: g.from ?? new Date('2026-01-01T00:00:00Z'),
    validUntil: g.until ?? null,
    state: g.state ?? 'active',
  })),
  unitBody: new Map(),
  verwaltungBodyId: BODY,
  roles: new Map(
    [...new Set(grants.map((g) => g.role))].map((r) => [r, { capabilityKeys: [], scopeLevel: (o.unit ?? []).includes(r) ? ('body' as const) : ('customer' as const), state: (o.retired ?? []).includes(r) ? ('retired' as const) : ('active' as const) }]),
  ),
  now: NOW,
  disabledModules: new Set(),
  votingUnits: new Set(),
  officeUnits: new Set(),
  accountActive: o.active ?? true,
})

describe('customerRoleKeys: what counts as a live customer-scoped role', () => {
  it('a live unrestricted grant counts, for the actor and the target view alike', () => {
    expect([...customerRoleKeys(facts([{ role: 'council_admin' }]), true)]).toEqual(['council_admin'])
    expect([...customerRoleKeys(facts([{ role: 'council_admin' }]), false)]).toEqual(['council_admin'])
  })

  it('a grant restricted to one resource is a role of the TARGET but never customer-wide standing of an ACTOR', () => {
    const f = facts([{ role: 'council_admin', resourceId: 'unit-a' }])
    expect([...customerRoleKeys(f, false)]).toEqual(['council_admin'])
    expect([...customerRoleKeys(f, true)]).toEqual([])
  })

  it('an expired window, a window that has not begun, a revoked grant and an invalid date count nothing', () => {
    for (const g of [
      { role: 'it_admin', until: new Date('2026-12-01T00:00:00Z') },
      { role: 'it_admin', from: new Date('2027-01-01T00:00:00Z') },
      { role: 'it_admin', state: 'revoked' },
      { role: 'it_admin', from: new Date('nonsense') },
    ] as G[]) {
      expect([...customerRoleKeys(facts([g]), false)], JSON.stringify(g)).toEqual([])
    }
  })

  it('a scheduled grant inside its window counts, like the evaluator', () => {
    expect([...customerRoleKeys(facts([{ role: 'finance', state: 'scheduled' }]), false)]).toEqual(['finance'])
  })

  it('a retired role, a body-scoped role and a grant outside the administration body count nothing', () => {
    expect([...customerRoleKeys(facts([{ role: 'it_admin' }], { retired: ['it_admin'] }), false)]).toEqual([])
    expect([...customerRoleKeys(facts([{ role: 'body_admin' }], { unit: ['body_admin'] }), false)]).toEqual([])
    expect([...customerRoleKeys(facts([{ role: 'it_admin', body: 'some-other-body' }]), false)]).toEqual([])
  })

  it('a person whose account is not active holds nothing', () => {
    expect([...customerRoleKeys(facts([{ role: 'it_admin' }], { active: false }), false)]).toEqual([])
  })
})

describe('targetRefusal', () => {
  const none = facts([])
  it('a target with no customer-scoped role can be changed by anybody who holds the right', () => {
    expect(targetRefusal(none, none)).toBeNull()
    expect(targetRefusal(facts([{ role: 'council_admin' }]), none)).toBeNull()
  })

  it('a target with any customer-scoped role needs a customer-wide council_admin or it_admin actor', () => {
    for (const role of ['vorstand', 'finance', 'auditor', 'council_admin']) {
      expect(targetRefusal(none, facts([{ role }])), role).toBe('customer_admin_required')
      expect(targetRefusal(facts([{ role: 'finance' }]), facts([{ role }])), role).toBe('customer_admin_required')
      expect(targetRefusal(facts([{ role: 'council_admin' }]), facts([{ role }])), role).toBeNull()
      expect(targetRefusal(facts([{ role: 'it_admin' }]), facts([{ role }])), role).toBeNull()
    }
  })

  it('a council_admin grant restricted to one resource is no standing: the actor is refused', () => {
    expect(targetRefusal(facts([{ role: 'council_admin', resourceId: 'unit-a' }]), facts([{ role: 'vorstand' }]))).toBe('customer_admin_required')
  })

  it('an it_admin target needs an it_admin actor: a council admin cannot change an it-admin, an it-admin can change a council admin and another it-admin', () => {
    expect(targetRefusal(facts([{ role: 'council_admin' }]), facts([{ role: 'it_admin' }]))).toBe('it_admin_required')
    expect(targetRefusal(facts([{ role: 'it_admin' }]), facts([{ role: 'council_admin' }]))).toBeNull()
    expect(targetRefusal(facts([{ role: 'it_admin' }]), facts([{ role: 'it_admin' }]))).toBeNull()
    // holding both is enough
    expect(targetRefusal(facts([{ role: 'council_admin' }, { role: 'it_admin' }]), facts([{ role: 'it_admin' }]))).toBeNull()
  })

  it('an actor whose account is not active holds no standing', () => {
    expect(targetRefusal(facts([{ role: 'it_admin' }], { active: false }), facts([{ role: 'vorstand' }]))).toBe('customer_admin_required')
  })
})
