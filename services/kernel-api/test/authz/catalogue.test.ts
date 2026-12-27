// The catalogue's pure rules (no database): which capabilities are privileged
// (a grant of one needs a fresh step-up, TRD-090) and the role-inclusion rule,
// including the body-scope rule capability grants share with role grants.
import { describe, expect, it } from 'vitest'
import { BUNDLES, CATALOGUE_VERSION as RIGHTS_VERSION, RIGHTS, VENDOR_ROLES } from '@gremion/rights'
import { CAPABILITIES, CATALOGUE_VERSION, isBareGrantable, isPrivilegedCapability, ROLES, roleDef, roleIncludes } from '../../src/authz/catalogue.ts'
import { LEGACY_ROLES } from './fixtures/catalogue-1-1-0.ts'

describe('privileged capabilities (TRD-090: a capability grant is a step-up grant exactly when the catalogue says so)', () => {
  it('the identity-domain write capabilities and the grant manager are privileged', () => {
    for (const key of ['idt.grant.manage', 'idt.person.manage', 'idt.structure.manage', 'idt.membership.manage']) {
      expect(isPrivilegedCapability(key), key).toBe(true)
    }
  })
  it('a read capability and an unknown key are not', () => {
    expect(isPrivilegedCapability('idt.grant.read')).toBe(false)
    expect(isPrivilegedCapability('idt.body.read')).toBe(false)
    expect(isPrivilegedCapability('no.such.capability')).toBe(false)
  })
  it('every identity-domain write the PDP guards is flagged privileged (the keys of the write authorizer and the grant and role managers)', () => {
    const guarded = ['idt.structure.manage', 'idt.membership.manage', 'idt.person.manage', 'idt.grant.manage', 'idt.role.manage']
    expect(CAPABILITIES.filter((c) => guarded.includes(c.key) && !c.privileged).map((c) => c.key)).toEqual([])
    expect(CAPABILITIES.filter((c) => guarded.includes(c.key)).map((c) => c.key).sort()).toEqual([...guarded].sort())
  })
  // Every idt.*.manage right is privileged unless it is named here, each with its reason.
  const NOT_PRIVILEGED: Readonly<Record<string, string>> = {
    'idt.settings.manage': 'Its deletions ask for a recent sign-in at the route; granting it stays a normal grant until the operator decides otherwise.',
    'idt.portal.manage': 'Its deletions ask for a recent sign-in at the route; granting it stays a normal grant until the operator decides otherwise.',
    'idt.groups.manage': 'Its deletions ask for a recent sign-in at the route; granting it stays a normal grant until the operator decides otherwise.',
    'idt.beschluesse.manage': 'Its deletions ask for a recent sign-in at the route; granting it stays a normal grant until the operator decides otherwise.',
  }
  it('every idt.*.manage right is privileged, apart from the named exceptions', () => {
    const unflagged = CAPABILITIES.filter((c) => /^idt\..*\.manage$/.test(c.key) && !c.privileged).map((c) => c.key)
    expect(unflagged.sort()).toEqual(Object.keys(NOT_PRIVILEGED).sort())
  })
})

describe('roleIncludes with the scope of the body the grant is made in', () => {
  it('without a scope the rule is the plain inclusion (unchanged)', () => {
    expect(roleIncludes('it_admin', 'capability', 'idt.structure.manage')).toBe(true)
  })
  it('in the verwaltung (customer scope) an it_admin, which grants body roles only, includes no customer-level capability', () => {
    expect(roleIncludes('it_admin', 'capability', 'idt.structure.manage', 'customer')).toBe(false)
    expect(roleIncludes('it_admin', 'capability', 'idt.person.manage', 'customer')).toBe(false)
  })
  it('in the verwaltung a council_admin includes what a customer-level role carries (idt.structure.manage, fin.expense.approve)', () => {
    expect(roleIncludes('council_admin', 'capability', 'idt.structure.manage', 'customer')).toBe(true)
    expect(roleIncludes('council_admin', 'capability', 'fin.expense.approve', 'customer')).toBe(true)
  })
  it('outside the verwaltung (body scope) a body_admin includes what a body-level role carries and nothing else', () => {
    expect(roleIncludes('body_admin', 'capability', 'idt.structure.manage', 'body')).toBe(true)
    expect(roleIncludes('body_admin', 'capability', 'brd.card.own', 'body')).toBe(true)
    expect(roleIncludes('body_admin', 'capability', 'fin.expense.approve', 'body')).toBe(false)
  })
  it('outside the verwaltung a customer-only capability (idt.person.manage) is carried by no body-level role, even for a council_admin', () => {
    expect(roleIncludes('council_admin', 'capability', 'idt.person.manage', 'body')).toBe(false)
  })
  it('a role with grants none includes nothing in any scope', () => {
    expect(roleIncludes('member', 'capability', 'brd.card.own', 'body')).toBe(false)
  })
})

describe('the kernel catalogue is the @gremion/rights catalogue (one id space with the app)', () => {
  it('is version 1.2.0, the version of the rights package', () => {
    expect(CATALOGUE_VERSION).toBe('1.2.0')
    expect(CATALOGUE_VERSION).toBe(RIGHTS_VERSION)
  })
  it('names every right with the same module key, privilege, level and statute-bound flag, and nothing else', () => {
    expect(CAPABILITIES.map((c) => c.key).sort()).toEqual(RIGHTS.map((r) => r.key).sort())
    for (const r of RIGHTS) {
      const c = CAPABILITIES.find((x) => x.key === r.key)!
      expect([c.moduleKey, c.privileged, c.level, c.statuteBound, c.customerOnlyBundle], r.key).toEqual([r.moduleKey, r.privileged, r.level, r.statuteBound, r.customerOnlyBundle])
    }
  })
  it('marks exactly the four roster facts statute-bound, and no role of the catalogue carries one', () => {
    expect(CAPABILITIES.filter((c) => c.statuteBound).map((c) => c.key).sort()).toEqual(['gov.office.hold', 'gov.portfolio.hold', 'gov.quorum.count', 'gov.vote.cast'])
    for (const role of ROLES) for (const k of role.capabilities) expect(CAPABILITIES.find((c) => c.key === k)?.statuteBound, `${role.key} ${k}`).toBe(false)
  })
  it('keeps the two rights of 1.1.0 that act on one meeting resource-scoped', () => {
    expect(CAPABILITIES.filter((c) => c.resourceKind).map((c) => [c.key, c.resourceKind])).toEqual([['gov.protocol.take', 'meeting'], ['gov.meeting.chair', 'meeting']])
  })
  it('writes every vendor role of the package, and only the named overlay differs from the bundles (finance and auditor keep their 1.1.0 rights)', () => {
    expect(ROLES.map((r) => r.key).sort()).toEqual(VENDOR_ROLES.map((r) => r.key).sort())
    const extra: Record<string, string[]> = { finance: ['fin.expense.approve', 'fin.ledger.read'], auditor: ['fin.ledger.read'] }
    for (const r of ROLES) {
      const added = r.capabilities.filter((k) => !(BUNDLES[r.key as keyof typeof BUNDLES] as readonly string[]).includes(k))
      expect(added.sort(), r.key).toEqual((extra[r.key] ?? []).sort())
    }
  })
  it('narrows no vendor role against catalogue 1.1.0 except by the four roster facts (every other right of 1.1.0 is still carried)', () => {
    const facts = new Set(['gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold'])
    for (const old of LEGACY_ROLES) {
      const now = new Set(roleDef(old.key)!.capabilities)
      expect(old.capabilities.filter((k) => !facts.has(k) && !now.has(k)), old.key).toEqual([])
    }
  })
  it('does not narrow finance or auditor against catalogue 1.1.0', () => {
    for (const key of ['finance', 'auditor']) {
      const old = LEGACY_ROLES.find((r) => r.key === key)!.capabilities
      expect(roleDef(key)!.capabilities, key).toEqual(expect.arrayContaining([...old]))
    }
  })
})

describe('the bare capability grant of a unit-level right (plan U4 guardrail 6)', () => {
  it('is open for unit-level rights only, never a roster fact, a customer-level, any-unit or customer-bundle right', () => {
    for (const k of ['content.author', 'elections.create', 'cal.event.manage', 'newsletter.manage']) expect(isBareGrantable(k), k).toBe(true)
    for (const k of ['gov.vote.cast', 'gov.office.hold', 'idt.module.switch', 'idt.retained.read', 'fin.expense.approve', 'files.use', 'no.such.right']) expect(isBareGrantable(k), k).toBe(false)
  })
  it('a body-level granter may confer it in a body, not in the verwaltung; a granter of every role may do both', () => {
    expect(roleIncludes('body_admin', 'capability', 'content.author', 'body')).toBe(true)
    expect(roleIncludes('body_admin', 'capability', 'content.author', 'customer')).toBe(false)
    expect(roleIncludes('it_admin', 'capability', 'content.author', 'customer')).toBe(false)
    expect(roleIncludes('council_admin', 'capability', 'content.author', 'customer')).toBe(true)
    expect(roleIncludes('member', 'capability', 'content.author', 'body')).toBe(false)
    expect(roleIncludes('body_admin', 'capability', 'idt.module.switch', 'body')).toBe(false)
  })
})
