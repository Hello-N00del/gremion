// Roster reads on the caller's transaction (user management, U11), as the NOBYPASSRLS app role with exactly the reader
// grants. The integration connection is a superuser and passes Row Level Security whatever it names, so the proof that the
// customer id is named on the transaction needs a database of its own (see read.integration.test.ts, part 2).
import { ensureKernelAppReader } from '@gremion/tenant-store/lifecycle'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { kernelRosterFacts } from './read'
import { kernelRosterFactsOn } from './tx-read'
import { applyKernelChain } from './testing/apply-kernel-chain'
import { inKernel, seedBody, seedKernelBase, seedMembership, seedPerson, seedUnit } from './testing/idt-fixture'
import { createThrowawayDb, type ThrowawayDb } from './testing/throwaway-db'

const customer = '0192f3e0-1a2b-7c3d-8e4f-0123456789c1'
const other = '0192f3e0-1a2b-7c3d-8e4f-0123456789d2'

let granted: ThrowawayDb
let unit: { appUnitId: string }
let voter: string

beforeAll(async () => {
  granted = await createThrowawayDb('u11_rls', process.env.DATABASE_URL ?? '')
  await applyKernelChain(granted.owner)
  await ensureKernelAppReader(granted.owner, granted.dbName, granted.appRole)
  await seedKernelBase(granted.owner, customer)
  await inKernel(granted.owner, customer, async (tx) => {
    const bodyId = await seedBody(tx, customer)
    const u = await seedUnit(tx, customer, bodyId)
    unit = { appUnitId: u.appUnitId! }
    const p = await seedPerson(tx, customer)
    voter = p.subject!
    await seedMembership(tx, customer, { bodyId, unitId: u.unitId, personId: p.personId, kind: 'elected_member' })
  })
}, 120_000)
afterAll(async () => { await granted?.drop() }, 60_000)

describe('kernelRosterFactsOn', () => {
  it('names the customer on the caller transaction: the voters are seen under Row Level Security', async () => {
    const facts = await granted.app.begin((tx) => kernelRosterFactsOn(tx as never, unit.appUnitId, { customerId: customer }))
    expect(facts.voting).toEqual([voter])
  })

  it('without the customer named the same transaction sees nobody (the setting is what lets the reads through)', async () => {
    const facts = await granted.app.begin((tx) => kernelRosterFacts(unit.appUnitId, undefined, { tx: tx as never }))
    expect(facts.voting).toEqual([])
  })

  it('another customer sees nothing of this one, and the setting does not outlive the transaction', async () => {
    const theirs = await granted.app.begin((tx) => kernelRosterFactsOn(tx as never, unit.appUnitId, { customerId: other }))
    expect(theirs.voting).toEqual([])
    const after = await granted.app.begin((tx) => kernelRosterFacts(unit.appUnitId, undefined, { tx: tx as never }))
    expect(after.voting).toEqual([])
  })

  it('refuses a customer id that is not a uuid', async () => {
    await expect(granted.app.begin((tx) => kernelRosterFactsOn(tx as never, unit.appUnitId, { customerId: "x'; --" }))).rejects.toThrow(/uuid/)
  })
})
