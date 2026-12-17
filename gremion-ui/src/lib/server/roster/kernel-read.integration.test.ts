// kernelRead (user management, U3): the app reads `idt.*` directly, inside a transaction that sets the
// customer id Row Level Security keys on. Against a database of its own and a NOBYPASSRLS role, because
// the integration connection is a superuser and bypasses RLS.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { kernelRead } from './kernel-read'
import { applyKernelChain } from './testing/apply-kernel-chain'
import { createThrowawayDb, type ThrowawayDb } from './testing/throwaway-db'

// the harness tenant tests/integration/setup.ts enters before every test
const FIXTURE_TENANT_ID = '01920000-0000-7000-8000-00000000f1c5'
const A = '0192f3e0-1a2b-7c3d-8e4f-0123456789a1'
const B = '0192f3e0-1a2b-7c3d-8e4f-0123456789b2'

let db: ThrowawayDb
beforeAll(async () => {
  db = await createThrowawayDb('u3_kread', process.env.DATABASE_URL ?? '')
  await applyKernelChain(db.owner)
  await db.owner.unsafe(`GRANT USAGE ON SCHEMA idt TO ${db.appRole}; GRANT SELECT ON idt.person TO ${db.appRole}`)
  // seeded by the owner (a superuser: RLS does not bind it): customer A has two persons, customer B one
  const person = (customer: string, n: number) => db.owner`
    INSERT INTO idt.person (person_id, customer_id, idp_subject, display_name, email, pseudonym, account_state, activated_at, created_by_kind, updated_by_kind)
    VALUES (uuidv7(), ${customer}, ${`sub-${customer.slice(-2)}-${n}`}, ${`Person ${n}`}, ${`p${n}-${customer.slice(-2)}@example.org`}, ${`ps-${customer.slice(-2)}-${n}`}, 'active', now(), 'system', 'system')`
  await person(A, 1)
  await person(A, 2)
  await person(B, 1)
}, 60_000)
afterAll(async () => {
  await db?.drop()
}, 60_000)

describe('kernelRead', () => {
  it("a plain select returns 0 rows (RLS binds, no customer id); inside kernelRead it returns the customer's rows only", async () => {
    expect(await db.app`SELECT person_id FROM idt.person`).toHaveLength(0)
    const a = await kernelRead((tx) => tx`SELECT idp_subject FROM idt.person ORDER BY idp_subject`, { db: db.app, customerId: A })
    expect(a.map((r) => r.idp_subject)).toEqual(['sub-a1-1', 'sub-a1-2'])
    const b = await kernelRead((tx) => tx`SELECT idp_subject FROM idt.person`, { db: db.app, customerId: B })
    expect(b.map((r) => r.idp_subject)).toEqual(['sub-b2-1'])
  })

  it('the customer id does not leak: the next checkout of the same connection has none', async () => {
    await kernelRead((tx) => tx`SELECT 1`, { db: db.app, customerId: A })
    const [row] = await db.app`SELECT coalesce(current_setting('gremion.customer_id', true), '') AS c`
    expect(row!.c).toBe('')
    expect(await db.app`SELECT person_id FROM idt.person`).toHaveLength(0)
  })

  it('does not leak after a failure either, and rethrows it (a read never answers an empty list on error)', async () => {
    await expect(
      kernelRead(
        async (tx) => {
          await tx`SELECT 1`
          throw new Error('boom')
        },
        { db: db.app, customerId: A },
      ),
    ).rejects.toThrow('boom')
    const [row] = await db.app`SELECT coalesce(current_setting('gremion.customer_id', true), '') AS c`
    expect(row!.c).toBe('')
    await expect(kernelRead((tx) => tx`SELECT * FROM idt.no_such_table`, { db: db.app, customerId: A })).rejects.toThrow(/no_such_table/)
  })

  it('is read only: a write inside kernelRead is refused', async () => {
    await db.owner.unsafe(`GRANT INSERT ON idt.person TO ${db.appRole}`)
    try {
      await expect(
        kernelRead(
          (tx) =>
            tx`INSERT INTO idt.person (person_id, customer_id, display_name, email, pseudonym, created_by_kind, updated_by_kind)
               VALUES (uuidv7(), ${A}, 'X', 'x@example.org', ${'ps-' + randomUUID()}, 'system', 'system')`,
          { db: db.app, customerId: A },
        ),
      ).rejects.toMatchObject({ code: '25006' })
    } finally {
      await db.owner.unsafe(`REVOKE INSERT ON idt.person FROM ${db.appRole}`)
    }
  })

  it('refuses a customer id that is not a uuid, before it reaches the database', async () => {
    await expect(kernelRead((tx) => tx`SELECT 1`, { db: db.app, customerId: 'not-a-uuid' })).rejects.toThrow(/customer id/)
  })

  it('by default it uses the current tenant: the setting it makes is the request tenant id', async () => {
    const seen = await kernelRead((tx) => tx<{ c: string }[]>`SELECT current_setting('gremion.customer_id') AS c`)
    expect(seen[0]!.c).toBe(FIXTURE_TENANT_ID)
  })
})
