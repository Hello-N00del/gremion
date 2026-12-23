// usermgmt A15: the office rule of requireStepUpForOffice without a database. What "privileged" means for the role a seat confers is what
// grants.ts means (the catalogue for a built-in role; for a customer-defined one its row's flag or a privileged right among its keys), and who
// is asked: a person whose second factor is not fresh, never an actor without a login. The roster behaviour is in office-stepup.int.test.ts.
import { describe, expect, it } from 'vitest'
import { isPrivilegedCapability, isPrivilegedRole } from '../../src/authz/catalogue.ts'
import { GrantError } from '../../src/authz/errors.ts'
import { requireStepUpForOffice } from '../../src/authz/roles.ts'

const NOW = 1_800_000_000
const FRESH = { sub: 's', acr: 'loa2', auth_time: NOW - 20 }
const STALE = { sub: 's', acr: 'loa2', auth_time: NOW - 4000 }
const PRIV_KEY = 'idt.membership.manage'
const PLAIN_KEY = 'gov.meeting.chair'

/** A tagged-template stand-in for the transaction: answers the one role query with `row`, and counts the queries. */
const txOf = (row: { privileged: boolean; capability_keys: string[] } | null) => {
  const calls: string[] = []
  const tx = (async (strings: TemplateStringsArray) => {
    calls.push(strings.join('?'))
    return row ? [row] : []
  }) as never
  return { tx, calls }
}
const person = { kind: 'person' }
const asks = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x: unknown) => x)
  if (e === null) return 'passes'
  return e instanceof GrantError ? e.code : `unexpected: ${(e as Error).message}`
}

describe('requireStepUpForOffice', () => {
  it('the catalogue facts the test leans on', () => {
    expect([isPrivilegedCapability(PRIV_KEY), isPrivilegedCapability(PLAIN_KEY), isPrivilegedRole('council_admin'), isPrivilegedRole('member')]).toEqual([true, false, true, false])
  })
  it('a built-in role is judged by the catalogue, without a query', async () => {
    const { tx, calls } = txOf(null)
    expect(await asks(requireStepUpForOffice(tx, { actor: person, claims: STALE, nowSeconds: () => NOW }, 'council_admin'))).toBe('insufficient_user_authentication')
    expect(await asks(requireStepUpForOffice(tx, { actor: person, claims: STALE, nowSeconds: () => NOW }, 'member'))).toBe('passes')
    expect(calls).toEqual([])
  })
  it('a customer-defined role is privileged by its flag, or by a privileged right among its keys, each on its own', async () => {
    const who = { actor: person, claims: STALE, nowSeconds: () => NOW }
    expect(await asks(requireStepUpForOffice(txOf({ privileged: true, capability_keys: [PLAIN_KEY] }).tx, who, 'ofc_000000000001'))).toBe('insufficient_user_authentication')
    expect(await asks(requireStepUpForOffice(txOf({ privileged: false, capability_keys: [PLAIN_KEY, PRIV_KEY] }).tx, who, 'ofc_000000000002'))).toBe('insufficient_user_authentication')
    expect(await asks(requireStepUpForOffice(txOf({ privileged: false, capability_keys: [PLAIN_KEY] }).tx, who, 'ofc_000000000003'))).toBe('passes')
    expect(await asks(requireStepUpForOffice(txOf({ privileged: false, capability_keys: [] }).tx, who, 'ofc_000000000004'))).toBe('passes')
  })
  it('a fresh login passes without reading the role; no role (a seat with no bundle) asks for nothing', async () => {
    const { tx, calls } = txOf({ privileged: true, capability_keys: [PRIV_KEY] })
    expect(await asks(requireStepUpForOffice(tx, { actor: person, claims: FRESH, nowSeconds: () => NOW }, 'ofc_000000000001'))).toBe('passes')
    expect(await asks(requireStepUpForOffice(tx, { actor: person, claims: STALE, nowSeconds: () => NOW }, null))).toBe('passes')
    expect(calls).toEqual([])
  })
  it('a person with no claims is not fresh (fail closed); an actor that is not a person has no login and is never asked', async () => {
    const { tx } = txOf({ privileged: true, capability_keys: [PRIV_KEY] })
    expect(await asks(requireStepUpForOffice(tx, { actor: person, nowSeconds: () => NOW }, 'ofc_000000000001'))).toBe('insufficient_user_authentication')
    for (const kind of ['system', 'operator']) expect(await asks(requireStepUpForOffice(tx, { actor: { kind }, nowSeconds: () => NOW }, 'ofc_000000000001'))).toBe('passes')
  })
  it('the injected clock decides freshness', async () => {
    const { tx } = txOf({ privileged: true, capability_keys: [] })
    const claims = { sub: 's', acr: 'loa2', auth_time: NOW }
    expect(await asks(requireStepUpForOffice(tx, { actor: person, claims, nowSeconds: () => NOW + 100 }, 'ofc_000000000001'))).toBe('passes')
    expect(await asks(requireStepUpForOffice(tx, { actor: person, claims, nowSeconds: () => NOW + 4000 }, 'ofc_000000000001'))).toBe('insufficient_user_authentication')
  })
})
