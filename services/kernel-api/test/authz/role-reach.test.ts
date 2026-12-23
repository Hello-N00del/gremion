// A customer-wide role (no owning committee) is created, changed and retired only by who may grant it at customer level: the rule
// grants.ts applies (catalogue.ts roleIncludes over the customer-level roles the person holds). Without a database: the decision point
// is stubbed to allow idt.role.manage, so what is left is that rule. A role owned by a committee is not asked for it.
import { describe, expect, it, vi } from 'vitest'
import { GrantError } from '../../src/authz/errors.ts'
import { createRole, retireRole, updateRole, type UpdateRoleInput } from '../../src/authz/roles.ts'

vi.mock('../../src/authz/pdp.ts', () => ({
  decideScopedInTx: async () => ({ allow: true }),
  decideInTx: async () => ({ allow: true }),
  // the stand-in names the person after their customer-level role
  customerWideGrantRoles: async (_tx: unknown, personId: string) => (personId === 'none' ? [] : [personId]),
}))

const CUSTOMER = '0192f0c1-2b3c-7d4e-8f00-000000000002'
const UNIT = '0192f0c1-2b3c-7d4e-8f00-000000000003'
const NOW = 1_800_000_000
const deps = { enabledModules: async () => new Set<string>(), nowSeconds: () => NOW }
const as = (role: string) => ({ kind: 'person' as const, claims: { sub: role, acr: 'loa2', auth_time: NOW - 20 } })

/** A stand-in for the pool: one stored role, and every write it is asked for. */
const poolOf = (owner: string | null, scope: 'body' | 'customer' = owner === null ? 'customer' : 'body') => {
  const stored = { role_key: 'cr_000000000001', label_de: 'A', label_en: 'A', scope_level: scope, privileged: false, capability_keys: ['content.view'], origin: 'customer_defined', state: 'active', owner_org_unit_id: owner, row_version: 1 }
  const writes: string[] = []
  const tx = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const q = strings.join('?').trim()
    if (q.startsWith('SELECT set_config')) return []
    if (q.includes('FROM idt.person')) return [{ person_id: values[0] }]
    if (q.startsWith('SELECT org_unit_id')) return [{ org_unit_id: values[0] }]
    if (q.includes('FROM idt.role WHERE')) return [stored]
    if (q.includes('AS held')) return [{ held: false }]
    if (q.startsWith('SELECT count(*)')) return [{ n: 0 }]
    if (q.startsWith('INSERT INTO idt.role') || q.startsWith('UPDATE idt.role')) {
      writes.push(q)
      return [stored]
    }
    throw new Error(`unexpected query: ${q}`)
  }) as unknown as Record<string, unknown>
  tx.unsafe = (s: string) => s
  tx.array = (a: unknown) => a
  const sql = { begin: async (fn: (t: unknown) => unknown) => fn(tx) } as never
  return { sql, writes }
}

const outcome = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x: unknown) => x)
  if (e === null) return 'passes'
  return e instanceof GrantError ? e.code : `unexpected: ${(e as Error).message}`
}

const operations: Record<string, (sql: never, role: string, owner: string | null) => Promise<unknown>> = {
  create: (sql, role, owner) => createRole(sql, deps, CUSTOMER, as(role), { ...(owner ? { unitId: owner } : {}), labelDe: 'N', labelEn: 'N', capabilityKeys: ['content.view'] }),
  'change of rights': (sql, role) => updateRole(sql, deps, CUSTOMER, as(role), 'cr_000000000001', { capabilityKeys: ['gov.nonpublic.read'] }),
  'change of labels': (sql, role) => updateRole(sql, deps, CUSTOMER, as(role), 'cr_000000000001', { labelEn: 'B' }),
  retire: (sql, role) => retireRole(sql, deps, CUSTOMER, as(role), 'cr_000000000001'),
}

describe('a customer-wide role', () => {
  for (const [name, run] of Object.entries(operations)) {
    it(`${name}: refused for who grants body roles only or no role at all, nothing written; a council admin does it`, async () => {
      for (const role of ['it_admin', 'none', 'cr_0000000000aa']) {
        const { sql, writes } = poolOf(null)
        expect([role, await outcome(run(sql, role, null)), writes.length]).toEqual([role, 'granter_role_mismatch', 0])
      }
      const { sql, writes } = poolOf(null)
      expect([await outcome(run(sql, 'council_admin', null)), writes.length]).toEqual(['passes', 1])
    })
    it(`${name}: a role owned by a committee is not asked for the customer-level reach`, async () => {
      for (const role of ['it_admin', 'council_admin']) {
        const { sql, writes } = poolOf(UNIT)
        expect([role, await outcome(run(sql, role, UNIT)), writes.length]).toEqual([role, 'passes', 1])
      }
    })
  }
  it('the stored scope decides: a body-scoped role without an owner is changed and retired by who grants body roles', async () => {
    for (const name of ['change of rights', 'change of labels', 'retire']) {
      const { sql, writes } = poolOf(null, 'body')
      expect([name, await outcome(operations[name]!(sql, 'it_admin', null)), writes.length]).toEqual([name, 'passes', 1])
    }
  })
  it('an update takes no owner and no scope: the reach follows the stored role, and the written statement names neither', async () => {
    const move = { labelEn: 'B', unitId: UNIT, ownerOrgUnitId: UNIT, scopeLevel: 'body' } as UpdateRoleInput
    const refused = poolOf(null)
    expect(await outcome(updateRole(refused.sql, deps, CUSTOMER, as('it_admin'), 'cr_000000000001', move))).toBe('granter_role_mismatch')
    expect(refused.writes).toEqual([])
    for (const [role, owner] of [['council_admin', null], ['it_admin', UNIT]] as const) {
      const { sql, writes } = poolOf(owner)
      expect(await outcome(updateRole(sql, deps, CUSTOMER, as(role), 'cr_000000000001', { ...move, ownerOrgUnitId: null, scopeLevel: 'customer' } as UpdateRoleInput))).toBe('passes')
      expect(writes).toHaveLength(1)
      expect(writes[0]!.split('RETURNING')[0]).not.toMatch(/owner_org_unit_id|scope_level/)
    }
  })
})
