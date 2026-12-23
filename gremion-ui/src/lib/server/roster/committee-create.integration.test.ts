// Making and removing a committee through the roster port (user management, U10a; Review Focus 1). The anchor row, its event and the kernel unit
// agree on one id; a refusal removes the anchor and its event (a tombstone when the relay already took the event); a lost answer is not a failure.
import { randomUUID } from 'node:crypto'
import net from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { getOrgUnit, insertOrgUnitAnchor, listOrgUnits, type CreateOrgUnitInput } from '../governance/org-units-db'
import { requireTenant } from '../tenant/context'
import { setRosterWriter } from './cutover-lock'
import { KernelWriteError } from './kernel-writes'
import { kernelRead } from './kernel-read'
import { createCommittee, deleteCommittee, setGroupMemberRole } from './unit-writer'
import { kernelWrite, systemWriter } from './system-writer'
import { legacy } from './testing/backfill-world'
import { startPortWorld, type PortWorld } from './testing/port-world'

let w: PortWorld
let auditFloor = 0
let outboxFloor = 0
const NATS = process.env.NATS_URL
beforeEach(async () => {
  process.env.NATS_URL = 'nats://not-used.invalid:4222' // the outbox rows are written when a broker is configured; nothing here connects
  w = await startPortWorld()
  auditFloor = Number(((await getDb()`SELECT coalesce(max(id), 0)::int AS m FROM audit_log`) as unknown as { m: number }[])[0]!.m)
  outboxFloor = Number(((await getDb()`SELECT coalesce(max(id), 0)::int AS m FROM org_unit_event_outbox`) as unknown as { m: number }[])[0]!.m)
}, 120_000)
afterEach(async () => {
  await w.close()
  // the outbox is shared by every file of the suite: this file's pending events go with it
  await getDb()`DELETE FROM org_unit_event_outbox WHERE id > ${outboxFloor}`
  await getDb()`DELETE FROM rollout_flag`
  if (NATS === undefined) delete process.env.NATS_URL
  else process.env.NATS_URL = NATS
})

const input = (o: Partial<CreateOrgUnitInput> = {}): CreateOrgUnitInput => ({
  name: `Gremium ${randomUUID().slice(0, 8)}`,
  description: null,
  parentId: null,
  kind: 'committee',
  visibility: 'all_members',
  wantsMatrixRoom: false,
  wantsNextcloudFolder: false,
  ...o,
})

const events = async (id: string) => (await getDb()<{ event_type: string; status: string }[]>`SELECT event_type, status FROM org_unit_event_outbox WHERE aggregate_id = ${id}::uuid ORDER BY id`) as { event_type: string; status: string }[]
const idtUnits = (id: string) =>
  kernelRead(async (tx) => (await tx<{ org_unit_id: string; app_unit_id: string; body_id: string; name: string }[]>`SELECT org_unit_id, app_unit_id, body_id, name FROM idt.org_unit WHERE org_unit_id = ${id}::uuid OR app_unit_id = ${id}::uuid`) as { org_unit_id: string; app_unit_id: string; body_id: string; name: string }[])
const bodiesNamed = (name: string) => kernelRead(async (tx) => Number(((await tx`SELECT count(*)::int AS n FROM idt.body WHERE name = ${name}`) as unknown as { n: number }[])[0]!.n))
const ops = () => w.kernel.calls.map((c) => c.op)

describe('kernel mode', () => {
  it('a root committee: the anchor id is the kernel org_unit_id and app_unit_id, in a body of its own, with exactly one outbox event', async () => {
    const admin = w.account()
    const data = input({ kind: 'council' })
    const unit = await w.as(admin, () => createCommittee(data))
    expect(ops()).toEqual(['createBody', 'createOrgUnit'])
    expect(w.kernel.calls[1]!.body).toMatchObject({ kindKey: 'council', name: data.name, appUnitId: unit.id, orgUnitId: unit.id })
    expect(w.kernel.calls[0]!.body).toMatchObject({ kindKey: 'stura', name: data.name })
    const [k] = await idtUnits(unit.id)
    expect(k).toMatchObject({ org_unit_id: unit.id, app_unit_id: unit.id, name: data.name })
    expect(unit.id[14]).toBe('7') // a UUIDv7
    expect((await listOrgUnits()).map((u) => u.id)).toContain(unit.id)
    expect(await events(unit.id)).toEqual([{ event_type: 'upserted', status: 'pending' }])
  })

  it('a child committee is made in the body of its parent, with no new body', async () => {
    const admin = w.account()
    const parent = await w.as(admin, () => createCommittee(input({ kind: 'council' })))
    w.kernel.calls.length = 0
    const child = await w.as(admin, () => createCommittee(input({ parentId: parent.id })))
    expect(ops()).toEqual(['createOrgUnit'])
    const [pk] = await idtUnits(parent.id)
    const [ck] = await idtUnits(child.id)
    expect(ck!.body_id).toBe(pk!.body_id)
    expect(w.kernel.calls[0]!.body).toMatchObject({ parentOrgUnitId: pk!.org_unit_id, kindKey: 'committee' })
  })

  it('the work that pairs with the anchor (the provisioning ledger) runs in the anchor transaction, before the kernel is asked', async () => {
    const admin = w.account()
    let sawKernelCalls = -1
    const unit = await w.as(admin, () => createCommittee(input(), { inAnchorTx: async (tx, u) => void (sawKernelCalls = w.kernel.calls.length, await tx`SELECT ${u.id}::uuid`) }))
    expect(sawKernelCalls).toBe(0)
    expect(await getOrgUnit(unit.id)).not.toBeNull()
  })

  it('a definite refusal of the kernel removes the anchor and its pending event; nothing is left in the kernel model', async () => {
    const admin = w.account()
    const data = input({ kind: 'council' })
    w.kernel.script('createOrgUnit', { kind: 'problem', status: 403, type: 'unit-scope' })
    const err = await w.as(admin, () => createCommittee(data)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(KernelWriteError)
    expect(err).toMatchObject({ code: 'unit_scope', status: 403 })
    const id = (w.kernel.calls.find((c) => c.op === 'createOrgUnit')!.body as { orgUnitId: string }).orgUnitId
    expect(await getOrgUnit(id)).toBeNull()
    expect(await events(id)).toEqual([])
    expect(await idtUnits(id)).toEqual([])
  })

  it('an event the relay already took is followed by a deletion event instead of being removed from the history', async () => {
    const admin = w.account()
    let arrived!: () => void
    const reached = new Promise<void>((r) => (arrived = r))
    let open!: () => void
    const wait = new Promise<void>((r) => (open = r))
    w.kernel.script('createOrgUnit', { kind: 'gate', arrived, wait, afterGate: { kind: 'problem', status: 403, type: 'unit-scope' } })
    const run = w.as(admin, () => createCommittee(input({ kind: 'council' }))).catch((e: unknown) => e)
    await reached
    const id = (w.kernel.calls.find((c) => c.op === 'createOrgUnit')!.body as { orgUnitId: string }).orgUnitId
    // the relay publishes the anchor's event while the kernel is being asked
    await getDb()`UPDATE org_unit_event_outbox SET status = 'ok' WHERE aggregate_id = ${id}::uuid AND event_type = 'upserted'`
    open()
    expect(await run).toMatchObject({ code: 'unit_scope' })
    expect(await getOrgUnit(id)).toBeNull()
    expect(await events(id)).toEqual([
      { event_type: 'upserted', status: 'ok' },
      { event_type: 'deleted', status: 'pending' },
    ])
  })

  it('the kernel committed and the answer was lost: the run is complete - one anchor, one unit, no compensation', async () => {
    const admin = w.account()
    w.kernel.script('createOrgUnit', { kind: 'commit_then_drop' })
    const data = input({ kind: 'council' })
    const unit = await w.as(admin, () => createCommittee(data))
    expect(w.kernel.calls.filter((c) => c.op === 'createOrgUnit')).toHaveLength(1)
    expect(await getOrgUnit(unit.id)).not.toBeNull()
    const k = await idtUnits(unit.id)
    expect(k).toHaveLength(1)
    expect(k[0]!.app_unit_id).toBe(unit.id)
    expect(await events(unit.id)).toEqual([{ event_type: 'upserted', status: 'pending' }])
  })

  it('the outcome is unknown and the kernel holds nothing: the anchor stays, the answer names it, and the same call with that id completes the committee once (repeatable)', async () => {
    const admin = w.account()
    const data = input({ kind: 'council' })
    w.kernel.script('createOrgUnit', { kind: 'problem', status: 500, type: 'internal' })
    const err = await w.as(admin, () => createCommittee(data)).catch((e: unknown) => e)
    expect(err).toMatchObject({ name: 'RosterPortError', code: 'outcome_unknown', status: 502, retryable: true })
    const id = (err as { extra: { committeeId: string } }).extra.committeeId
    expect(await getOrgUnit(id)).not.toBeNull() // not removed: the write may still land
    expect(await idtUnits(id)).toEqual([])
    expect(await bodiesNamed(data.name)).toBe(1) // the body the first run made
    // the repeat: the kernel is reachable again
    const done = await w.as(admin, () => createCommittee({ ...data, id }))
    expect(done.id).toBe(id)
    expect(await idtUnits(id)).toHaveLength(1)
    expect(await bodiesNamed(data.name)).toBe(1) // the empty body was reused, not made twice
    expect(await events(id)).toEqual([{ event_type: 'upserted', status: 'pending' }]) // one event for the committee, not one per attempt
    // and once more is a no-op
    w.kernel.calls.length = 0
    await w.as(admin, () => createCommittee({ ...data, id }))
    expect(ops()).toEqual([])
  })

  it('a repeat finds the empty body an earlier attempt left under the SUFFIXED name (the plain one was taken): one body, no conflict, the anchor stays', async () => {
    const admin = w.account()
    const data = input({ kind: 'council' })
    // the plain name is taken by a body that has a committee (an empty one of that name would be taken for the leftover of an earlier attempt)
    await kernelWrite(async (tx) => {
      const sw = systemWriter(tx)
      const bodyId = await sw.ensureBody({ appRootId: randomUUID(), kindKey: 'stura', name: data.name })
      await sw.ensureOrgUnit({ appUnitId: randomUUID(), bodyId, parentOrgUnitId: null, kindKey: 'council', name: 'Existing' })
    })
    w.kernel.script('createOrgUnit', { kind: 'problem', status: 500, type: 'internal' })
    const err = await w.as(admin, () => createCommittee(data)).catch((e: unknown) => e)
    const id = (err as { extra: { committeeId: string } }).extra.committeeId
    const tagged = `${data.name} (${id.replace(/-/g, '').slice(0, 8)})`
    expect(await bodiesNamed(tagged)).toBe(1)
    const done = await w.as(admin, () => createCommittee({ ...data, id }))
    expect(done.id).toBe(id)
    expect(await bodiesNamed(tagged)).toBe(1)
    expect(await idtUnits(id)).toHaveLength(1)
    expect(await getOrgUnit(id)).not.toBeNull()
  })

  it('as many parallel creates as the pool has connections all finish: the kernel step holds one connection and asks for no second one', async () => {
    const admin = w.account()
    const n = requireTenant().dbMax
    const runs = Array.from({ length: n }, () => w.as(admin, () => createCommittee(input({ kind: 'council' }))))
    let timer: NodeJS.Timeout | undefined
    const stuck = new Promise<'stuck'>((r) => (timer = setTimeout(() => r('stuck'), 25_000)))
    const done = await Promise.race([Promise.allSettled(runs), stuck])
    clearTimeout(timer)
    expect(done).not.toBe('stuck')
    expect((done as PromiseSettledResult<unknown>[]).map((r) => r.status)).toEqual(Array(n).fill('fulfilled'))
  }, 60_000)

  it('a kernel that cannot be reached at all (the connection is refused) is a definite failure: every attempt removes its anchor, none is left without a kernel unit', async () => {
    const admin = w.account()
    const free = await new Promise<number>((resolve) => {
      const s = net.createServer()
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port
        s.close(() => resolve(p))
      })
    })
    process.env.KERNEL_API_URL = `http://127.0.0.1:${free}`
    const data = input({ kind: 'council' })
    for (let i = 0; i < 2; i++) {
      const err = await w.as(admin, () => createCommittee(data)).catch((e: unknown) => e)
      expect(err).toMatchObject({ code: 'kernel_unreachable', status: 502, outcomeUnknown: false })
    }
    expect((await listOrgUnits()).filter((u) => u.name === data.name)).toEqual([])
  })

  it('the kernel answers that the customer is unavailable before it wrote anything (503): a definite failure, the anchor is removed', async () => {
    const admin = w.account()
    const data = input({ kind: 'council' })
    w.kernel.script('createBody', { kind: 'problem', status: 503, type: 'customer-unavailable' })
    const err = await w.as(admin, () => createCommittee(data)).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'kernel_unavailable', status: 503, outcomeUnknown: false })
    expect((await listOrgUnits()).filter((u) => u.name === data.name)).toEqual([])
  })

  it('a repeat with the id of a COMPLETE committee but no signed-in request fails loudly and leaves the committee whole (anchor and kernel unit stay)', async () => {
    const admin = w.account()
    const data = input({ kind: 'council' })
    const unit = await w.as(admin, () => createCommittee(data))
    const err = await createCommittee({ ...data, id: unit.id }).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'no_request_context' })
    expect(await getOrgUnit(unit.id)).not.toBeNull()
    expect(await idtUnits(unit.id)).toHaveLength(1)
  })

  it('a repeat that meets a 409 because the first attempt committed late completes the run: the kernel holds the unit, the anchor stays', async () => {
    const admin = w.account()
    const data = input({ kind: 'council' })
    w.kernel.script('createOrgUnit', { kind: 'problem', status: 500, type: 'internal' })
    const first = await w.as(admin, () => createCommittee(data)).catch((e: unknown) => e)
    const id = (first as { extra: { committeeId: string } }).extra.committeeId
    let arrived!: () => void
    const reached = new Promise<void>((r) => (arrived = r))
    let open!: () => void
    const wait = new Promise<void>((r) => (open = r))
    w.kernel.script('createOrgUnit', { kind: 'gate', arrived, wait, afterGate: { kind: 'problem', status: 409, type: 'conflict' } })
    const run = w.as(admin, () => createCommittee({ ...data, id }))
    await reached
    // the first attempt lands now, while the repeat is at the kernel
    const [body] = await kernelRead(async (tx) => (await tx<{ body_id: string }[]>`SELECT body_id FROM idt.body WHERE name = ${data.name} LIMIT 1`) as { body_id: string }[])
    await kernelWrite(async (tx) => {
      await tx`INSERT INTO idt.org_unit (org_unit_id, customer_id, body_id, kind_key, name, app_unit_id, created_by_kind, updated_by_kind)
        VALUES (${id}, ${requireTenant().id}, ${body!.body_id}, 'council', ${data.name}, ${id}, 'system', 'system')`
    })
    open()
    expect((await run).id).toBe(id)
    expect(await getOrgUnit(id)).not.toBeNull()
    expect(await idtUnits(id)).toHaveLength(1)
  })

  it('the kernel COMMITTED and its answer was a 503 (the connection broke at the commit): the run is complete, the anchor stays, the caller is not told it failed', async () => {
    const admin = w.account()
    const data = input({ kind: 'council' })
    let arrived!: () => void
    const reached = new Promise<void>((r) => (arrived = r))
    let open!: () => void
    const wait = new Promise<void>((r) => (open = r))
    w.kernel.script('createOrgUnit', { kind: 'gate', arrived, wait, afterGate: { kind: 'problem', status: 503, type: 'customer-unavailable' } })
    const run = w.as(admin, () => createCommittee(data))
    await reached
    // the anchor is committed before the kernel is asked; the unit lands while the answer is on its way
    const [anchor] = (await listOrgUnits()).filter((u) => u.name === data.name)
    const id = anchor!.id
    const [body] = await kernelRead(async (tx) => (await tx<{ body_id: string }[]>`SELECT body_id FROM idt.body WHERE name = ${data.name} LIMIT 1`) as { body_id: string }[])
    await kernelWrite(async (tx) => {
      await tx`INSERT INTO idt.org_unit (org_unit_id, customer_id, body_id, kind_key, name, app_unit_id, created_by_kind, updated_by_kind)
        VALUES (${id}, ${requireTenant().id}, ${body!.body_id}, 'council', ${data.name}, ${id}, 'system', 'system')`
    })
    open()
    expect((await run).id).toBe(id)
    expect(await getOrgUnit(id)).not.toBeNull()
    expect(await idtUnits(id)).toHaveLength(1)
  })

  it('a repeat that the kernel refuses (403) leaves the anchor an earlier attempt made: only the call that inserted an anchor may remove it', async () => {
    const admin = w.account()
    const data = input({ kind: 'council' })
    w.kernel.script('createOrgUnit', { kind: 'problem', status: 500, type: 'internal' })
    const first = await w.as(admin, () => createCommittee(data)).catch((e: unknown) => e)
    const id = (first as { extra: { committeeId: string } }).extra.committeeId
    w.kernel.script('createOrgUnit', { kind: 'problem', status: 403, type: 'forbidden' })
    await expect(w.as(admin, () => createCommittee({ ...data, id }))).rejects.toMatchObject({ code: 'forbidden' })
    expect(await getOrgUnit(id)).not.toBeNull()
  })

  it('the anchor of a committee the kernel holds under ANOTHER org_unit_id (backfilled) is recognised by its app_unit_id: no kernel call, nothing removed', async () => {
    const admin = w.account()
    const k = await w.unit()
    const data = input({ kind: 'council', id: k.appUnitId })
    await getDb().begin(async (tx) => {
      await setRosterWriter(tx, 'structure')
      await insertOrgUnitAnchor(tx, data)
    })
    expect(k.unitId).not.toBe(k.appUnitId)
    w.kernel.script('createOrgUnit', { kind: 'problem', status: 403, type: 'forbidden' })
    const unit = await w.as(admin, () => createCommittee(data))
    expect(unit.id).toBe(k.appUnitId)
    expect(w.kernel.calls).toEqual([])
    expect(await getOrgUnit(k.appUnitId)).not.toBeNull()
  })

  it('delete archives the unit in the kernel (its placements end now), then removes the anchor; a repeat after a half run does not archive twice', async () => {
    const admin = w.account()
    const unit = await w.as(admin, () => createCommittee(input({ kind: 'council' })))
    w.kernel.calls.length = 0
    await w.as(admin, () => deleteCommittee(unit.id))
    expect(ops()).toEqual(['updateOrgUnit'])
    expect(w.kernel.calls[0]!.body).toEqual({ state: 'archived' })
    expect(await getOrgUnit(unit.id)).toBeNull()
    // a delete that archived and then failed before the anchor went: the unit is archived already
    const again = await w.as(admin, () => createCommittee(input({ kind: 'council' })))
    await kernelWrite((tx) => tx`UPDATE idt.org_unit SET state = 'archived', archived_at = now() WHERE org_unit_id = ${again.id}::uuid`)
    w.kernel.calls.length = 0
    await w.as(admin, () => deleteCommittee(again.id))
    expect(ops()).toEqual([])
    expect(await getOrgUnit(again.id)).toBeNull()
  })

  it('the member role of a group is written by the kernel and audited here (the kernel writes no audit entries)', async () => {
    const admin = w.account()
    const group = await w.as(admin, () => createCommittee(input({ kind: 'group' })))
    await w.as(admin, () => setGroupMemberRole(group.id, 'helper'))
    expect(w.kernel.calls.at(-1)!.body).toEqual({ memberRoleKey: 'helper' })
    const rows = (await getDb()<{ user_id: string; new_value: string }[]>`SELECT user_id, new_value FROM audit_log WHERE field = 'org_unit.member_role' AND id > ${auditFloor}`) as { user_id: string; new_value: string }[]
    expect(rows).toEqual([{ user_id: admin, new_value: `${group.id}:helper:ok` }])
    // a refusal writes no entry
    w.kernel.script('updateOrgUnit', { kind: 'problem', status: 403, type: 'self-grant' })
    await expect(w.as(admin, () => setGroupMemberRole(group.id, 'initiative_member'))).rejects.toMatchObject({ code: 'self_grant' })
    expect(((await getDb()`SELECT count(*)::int AS n FROM audit_log WHERE field = 'org_unit.member_role' AND id > ${auditFloor}`) as unknown as { n: number }[])[0]!.n).toBe(1)
  })

  it('without a signed-in request a committee is not made at all in kernel mode: no anchor, no kernel call', async () => {
    const data = input()
    const err = await createCommittee(data).catch((e: unknown) => e)
    // the anchor was committed first (phase A), the kernel step refused for want of a request: the definite refusal removes it again
    expect(err).toMatchObject({ code: 'no_request_context' })
    expect(w.kernel.calls).toEqual([])
    expect((await listOrgUnits()).filter((u) => u.name === data.name)).toEqual([])
  })
})

describe('app mode', () => {
  it('the same function writes only the app tables: the anchor and its event, no kernel unit, no kernel call', async () => {
    await w.close()
    w = await startPortWorld({ flag: 'app' })
    const data = input({ kind: 'council' })
    const unit = await createCommittee(data)
    expect(await getOrgUnit(unit.id)).not.toBeNull()
    expect(await events(unit.id)).toEqual([{ event_type: 'upserted', status: 'pending' }])
    expect(w.kernel.calls).toEqual([])
    expect(((await getDb()`SELECT count(*)::int AS n FROM org_units WHERE id = ${unit.id}`) as unknown as { n: number }[])[0]!.n).toBe(1)
    await deleteCommittee(unit.id)
    expect(await getOrgUnit(unit.id)).toBeNull()
    expect(await legacy.unit({ name: 'x' })).toBeDefined()
  })
})
