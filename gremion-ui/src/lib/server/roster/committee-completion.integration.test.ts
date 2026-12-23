// Completing a committee whose creation ended in `outcome_unknown` (user management, U10b item 1): the create routes hand the committee id back to
// createCommittee with `completes: true`. Only an anchor that has no kernel unit yet and whose kind, name and parent equal the request may be
// completed; every other id is a 409, so a client can never pick the primary key of a new committee.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { getOrgUnit, listOrgUnits, type CreateOrgUnitInput } from '../governance/org-units-db'
import { kernelRead } from './kernel-read'
import { createCommittee } from './unit-writer'
import { startPortWorld, type PortWorld } from './testing/port-world'
import { rosterWriteFailure } from './write-fence'

let w: PortWorld
beforeEach(async () => {
  w = await startPortWorld()
}, 120_000)
afterEach(async () => {
  await w.close()
  await getDb()`DELETE FROM rollout_flag`
})

const input = (o: Partial<CreateOrgUnitInput> = {}): CreateOrgUnitInput => ({
  name: `Gremium ${randomUUID().slice(0, 8)}`,
  description: null,
  parentId: null,
  kind: 'council',
  visibility: 'all_members',
  wantsMatrixRoom: false,
  wantsNextcloudFolder: false,
  ...o,
})
const idtUnits = (id: string) => kernelRead(async (tx) => (await tx<{ org_unit_id: string }[]>`SELECT org_unit_id FROM idt.org_unit WHERE org_unit_id = ${id}::uuid OR app_unit_id = ${id}::uuid`) as { org_unit_id: string }[])

/** a create whose kernel answer was an unknown failure: the anchor stays, the error names the committee id */
async function unknownOutcome(data: CreateOrgUnitInput): Promise<string> {
  const admin = w.account()
  w.kernel.script('createOrgUnit', { kind: 'problem', status: 500, type: 'internal' })
  const err = await w.as(admin, () => createCommittee(data)).catch((e: unknown) => e)
  const failure = rosterWriteFailure(err)!
  expect(failure.status).toBe(502)
  expect(failure.body).toMatchObject({ success: false, code: 'outcome_unknown', outcomeUnknown: true, retryable: true })
  return failure.body.committeeId as string
}

describe('completes: true (kernel mode)', () => {
  it('completes the anchor the unknown outcome left, once: one anchor, one kernel unit', async () => {
    const data = input()
    const id = await unknownOutcome(data)
    expect(await idtUnits(id)).toEqual([])
    const admin = w.account()
    const unit = await w.as(admin, () => createCommittee({ ...data, id }, { completes: true }))
    expect(unit.id).toBe(id)
    expect(await idtUnits(id)).toHaveLength(1)
    expect((await listOrgUnits()).filter((u) => u.name === data.name)).toHaveLength(1)
  })

  it('an id that has no anchor is 409 committee_id_unknown and no anchor is made under it (a client never chooses a primary key)', async () => {
    const admin = w.account()
    const id = randomUUID()
    const err = await w.as(admin, () => createCommittee({ ...input(), id }, { completes: true })).catch((e: unknown) => e)
    expect(rosterWriteFailure(err)).toMatchObject({ status: 409, body: { code: 'committee_id_unknown' } })
    expect(await getOrgUnit(id)).toBeNull()
    expect(w.kernel.calls).toEqual([])
  })

  it('an anchor whose kind, name or parent differ from the request is 409 committee_mismatch and nothing is written', async () => {
    const data = input()
    const id = await unknownOutcome(data)
    const admin = w.account()
    w.kernel.calls.length = 0
    for (const other of [{ name: `${data.name} x` }, { kind: 'committee' }, { parentId: randomUUID() }]) {
      const err = await w.as(admin, () => createCommittee({ ...data, ...other, id }, { completes: true })).catch((e: unknown) => e)
      expect(rosterWriteFailure(err)).toMatchObject({ status: 409, body: { code: 'committee_mismatch' } })
    }
    expect(w.kernel.calls).toEqual([])
    expect(await idtUnits(id)).toEqual([])
  })

  it('an anchor that already has a kernel unit is 409 committee_exists (a complete committee is not completed again)', async () => {
    const admin = w.account()
    const data = input()
    const unit = await w.as(admin, () => createCommittee(data))
    w.kernel.calls.length = 0
    const err = await w.as(admin, () => createCommittee({ ...data, id: unit.id }, { completes: true })).catch((e: unknown) => e)
    expect(rosterWriteFailure(err)).toMatchObject({ status: 409, body: { code: 'committee_exists' } })
    expect(w.kernel.calls).toEqual([])
  })
})

describe('completes: true (app mode)', () => {
  it('the id is ignored, as the base ignored the unknown field: a new committee is made under the table default id', async () => {
    await w.close()
    w = await startPortWorld({ flag: 'app' })
    const given = randomUUID()
    const unit = await createCommittee({ ...input(), id: given }, { completes: true })
    expect(unit.id).not.toBe(given)
    expect(await getOrgUnit(given)).toBeNull()
    expect(w.kernel.calls).toEqual([])
  })
})
