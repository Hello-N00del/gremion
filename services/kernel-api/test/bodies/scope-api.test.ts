// TASK-115 (TRD-068, TRD-088): the pre-database refusals of the scope library and of the shared
// org unit check. A Sql that throws on any use proves the refusal happens before a query is made.
import { describe, expect, it } from 'vitest'
import { assertSameUnit, decideInOrgUnit, mayActInOrgUnit, OrgUnitAccessError } from '../../src/authz/orgunit/index.ts'
import { AuthzInputError, type Sql } from '../../src/authz/tx.ts'
import { bodiesOfPerson, orgUnitsOfPerson } from '../../src/bodies/scope/index.ts'

const UNUSED = new Proxy(() => undefined, {
  get() {
    throw new Error('the database was touched')
  },
  apply() {
    throw new Error('the database was touched')
  },
}) as unknown as Sql
const ID = '0190a000-0000-7000-8000-000000000001'
const modules = async () => new Set<string>(['votes'])
const input = { customerId: ID, subject: { personId: ID }, bodyId: ID, orgUnitId: ID, capability: 'idt.structure.manage' }

describe('scope library input checks', () => {
  it('bodiesOfPerson refuses a malformed customer id before any query', async () => {
    await expect(bodiesOfPerson(UNUSED, 'not-a-uuid', { personId: ID })).rejects.toBeInstanceOf(AuthzInputError)
  })
  it('orgUnitsOfPerson refuses a malformed customer id and a malformed body filter before any query', async () => {
    await expect(orgUnitsOfPerson(UNUSED, 'nope', { personId: ID })).rejects.toBeInstanceOf(AuthzInputError)
    await expect(orgUnitsOfPerson(UNUSED, ID, { personId: ID }, 'nope')).rejects.toBeInstanceOf(AuthzInputError)
  })
  it('a person subject with a malformed id is refused before any query', async () => {
    await expect(bodiesOfPerson(UNUSED, ID, { personId: 'nope' })).rejects.toBeInstanceOf(AuthzInputError)
  })
})

describe('org unit check input checks', () => {
  it('a malformed org unit id is a deny, not a crash and not a query', async () => {
    const d = await decideInOrgUnit(UNUSED, modules, { ...input, orgUnitId: 'nope' })
    expect(d).toEqual({ allow: false, reason: 'org_unit_not_in_body', grantIds: [] })
    expect(await mayActInOrgUnit(UNUSED, modules, { ...input, orgUnitId: 'nope' })).toBe(false)
  })
  it('assertSameUnit throws OrgUnitAccessError carrying the reason', async () => {
    const err = await assertSameUnit(UNUSED, modules, { ...input, orgUnitId: 'nope' }).then(() => null, (e: unknown) => e)
    expect(err).toBeInstanceOf(OrgUnitAccessError)
    expect((err as OrgUnitAccessError).reason).toBe('org_unit_not_in_body')
  })
  it('a malformed body or customer id is refused like decide() refuses it', async () => {
    await expect(decideInOrgUnit(UNUSED, modules, { ...input, bodyId: 'nope' })).rejects.toBeInstanceOf(AuthzInputError)
    await expect(decideInOrgUnit(UNUSED, modules, { ...input, customerId: 'nope' })).rejects.toBeInstanceOf(AuthzInputError)
  })
})
