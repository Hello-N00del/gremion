import { describe, it, expect, beforeEach } from 'vitest'
import { getDb } from '../../db'
import { createOrgUnit } from '../org-units-db'
import {
  ensureResourceRow, getResource, getResources, detachResource,
  markResourceOk, markResourceOkIfUnchanged, getResourceMark, markResourceFailed, recordResourceExternalId, listDueOrgUnitIds,
  postponeResource, requestResync, GIVE_UP_AFTER_SECONDS, keepResourceDue,
  claimResourceExternalId, resourceHeldByAnotherUnit, otherUnitResources, unitIdsHolding, deferResource
} from './ledger'

async function freshUnit() {
  return createOrgUnit({
    name: 'T', description: null, parentId: null, kind: 'group',
    visibility: 'all_members', wantsMatrixRoom: true, wantsNextcloudFolder: true
  })
}

describe('provisioning ledger', () => {
  beforeEach(async () => {
    const sql = getDb()
    await sql`TRUNCATE org_units RESTART IDENTITY CASCADE`
    await sql`DELETE FROM provisioning_resources`
    await sql`DELETE FROM committee_elections`
    await sql`DELETE FROM org_units`
  })

  it('ensureResourceRow is idempotent and starts pending', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'keycloak')
    await ensureResourceRow(u.id, 'keycloak')
    const r = await getResource(u.id, 'keycloak')
    expect(r?.status).toBe('pending')
    expect((await getResources(u.id)).length).toBe(1)
  })

  it('markResourceOk stores the external id and clears retry state', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'matrix')
    await markResourceOk(u.id, 'matrix', '!room:server')
    const r = await getResource(u.id, 'matrix')
    expect(r?.status).toBe('ok')
    expect(r?.external_id).toBe('!room:server')
    expect(r?.next_attempt_at).toBeNull()
  })

  it('markResourceFailed increments attempts and schedules a retry', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'nextcloud')
    await markResourceFailed(u.id, 'nextcloud', 'boom')
    const r = await getResource(u.id, 'nextcloud')
    expect(r?.status).toBe('failed')
    expect(r?.attempts).toBe(1)
    expect(r?.last_error).toBe('boom')
    expect(r?.next_attempt_at).not.toBeNull()
  })

  it('deferResource keeps the row for the time asked for and counts no attempt; a finished row is left alone', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'matrix')
    await markResourceFailed(u.id, 'matrix', 'boom')
    const mark = await getResourceMark(u.id, 'matrix')
    const before = Date.now()
    await deferResource(u.id, 'matrix', 58_000)
    const row = await getResource(u.id, 'matrix')
    expect(row).toMatchObject({ status: 'failed', attempts: 1, last_error: 'boom', first_failed_at: null })
    const wait = row!.next_attempt_at!.getTime() - before
    expect(wait).toBeGreaterThan(48_000)
    expect(wait).toBeLessThan(68_000)
    expect(await getResourceMark(u.id, 'matrix')).toBe(mark)
    expect(await listDueOrgUnitIds()).not.toContain(u.id)

    // a wait of more than an hour is cut to an hour, as the backoff is
    await deferResource(u.id, 'matrix', 7_200_000)
    const capped = (await getResource(u.id, 'matrix'))!.next_attempt_at!.getTime() - before
    expect(capped).toBeGreaterThan(3_590_000)
    expect(capped).toBeLessThan(3_620_000)

    await ensureResourceRow(u.id, 'nextcloud')
    await markResourceOk(u.id, 'nextcloud', '5:ou-a')
    await deferResource(u.id, 'nextcloud', 58_000)
    expect((await getResource(u.id, 'nextcloud'))?.next_attempt_at).toBeNull()
  })

  it('recordResourceExternalId stores the id and leaves status and retry state alone', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'nextcloud')
    await markResourceFailed(u.id, 'nextcloud', 'boom')
    const before = await getResource(u.id, 'nextcloud')
    await recordResourceExternalId(u.id, 'nextcloud', '5:ou-a')
    const after = await getResource(u.id, 'nextcloud')
    expect(after?.external_id).toBe('5:ou-a')
    expect(after?.status).toBe('failed')
    expect(after?.attempts).toBe(before?.attempts)
    expect(after?.last_error).toBe('boom')
    expect(after?.next_attempt_at).toEqual(before?.next_attempt_at)
    // a row that does not exist is not created by it
    await detachResource(undefined, u.id, 'nextcloud')
    await recordResourceExternalId(u.id, 'nextcloud', '6:ou-a')
    expect(await getResource(u.id, 'nextcloud')).toBeNull()
  })

  it('markResourceOkIfUnchanged marks the row ok only while its mark is the one the pass read; recording an id keeps the mark', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'nextcloud')
    const mark = await getResourceMark(u.id, 'nextcloud')
    expect(mark).not.toBeNull()
    await recordResourceExternalId(u.id, 'nextcloud', '5:ou-a')
    expect(await getResourceMark(u.id, 'nextcloud')).toBe(mark)
    // a re-mark in between (a rename asking for a resync) changes it: the pass must not finish the row
    await getDb()`UPDATE provisioning_resources SET updated_at = now() + interval '1 microsecond' WHERE org_unit_id = ${u.id} AND subsystem = 'nextcloud'`
    expect(await markResourceOkIfUnchanged(u.id, 'nextcloud', '5:ou-a', mark!)).toBe(false)
    expect((await getResource(u.id, 'nextcloud'))?.status).toBe('pending')
    // the mark is exact to the microsecond: the very mark that was read finishes it
    const current = await getResourceMark(u.id, 'nextcloud')
    expect(await markResourceOkIfUnchanged(u.id, 'nextcloud', '5:ou-a', current!)).toBe(true)
    expect((await getResource(u.id, 'nextcloud'))?.status).toBe('ok')
  })

  it('recordResourceExternalId joins the caller transaction: a rollback takes the id with it', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'nextcloud')
    await expect(getDb().begin(async (tx) => {
      await recordResourceExternalId(u.id, 'nextcloud', '5:ou-a', tx)
      throw new Error('abort')
    })).rejects.toThrow('abort')
    expect((await getResource(u.id, 'nextcloud'))?.external_id).toBeNull()
  })

  it('listDueOrgUnitIds returns units with a non-ok, due resource', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'keycloak') // pending, next_attempt_at NULL -> due
    expect(await listDueOrgUnitIds()).toContain(u.id)
    await markResourceOk(u.id, 'keycloak', 'g1')
    expect(await listDueOrgUnitIds()).not.toContain(u.id)
  })

  it('listDueOrgUnitIds gives each unit once, a parent before the units made under it', async () => {
    // a chain of eight, so that no order of the random ids passes by chance
    const chain: string[] = []
    for (let i = 0; i < 8; i++) {
      const u = await createOrgUnit({ name: `L${i}`, description: null, parentId: chain.at(-1) ?? null, kind: 'group', visibility: 'all_members', wantsMatrixRoom: true, wantsNextcloudFolder: false })
      chain.push(u.id)
    }
    for (const id of [...chain].reverse()) {
      await ensureResourceRow(id, 'matrix')
      await ensureResourceRow(id, 'keycloak')
    }
    expect(await listDueOrgUnitIds()).toEqual(chain)
  })

  it('postponeResource takes a due row out of the queue for an hour and keeps its id and status; a resync makes it due at once', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'nextcloud')
    await recordResourceExternalId(u.id, 'nextcloud', '5:ou-a')
    const mark = await getResourceMark(u.id, 'nextcloud')
    expect(await listDueOrgUnitIds()).toContain(u.id)
    await postponeResource(u.id, 'nextcloud')
    expect(await listDueOrgUnitIds()).not.toContain(u.id)
    expect(await getResource(u.id, 'nextcloud')).toMatchObject({ status: 'pending', external_id: '5:ou-a', attempts: 0, first_failed_at: null })
    expect(await getResourceMark(u.id, 'nextcloud')).toBe(mark)
    await requestResync(undefined, u.id, ['nextcloud'])
    expect(await listDueOrgUnitIds()).toContain(u.id)
    await getDb()`UPDATE provisioning_resources SET next_attempt_at = now() + interval '61 minutes' WHERE org_unit_id = ${u.id}`
    const later = (await getResource(u.id, 'nextcloud'))?.next_attempt_at
    await postponeResource(u.id, 'nextcloud') // not due: left alone
    expect((await getResource(u.id, 'nextcloud'))?.next_attempt_at).toEqual(later)
    await markResourceOk(u.id, 'nextcloud', '5:ou-a')
    await postponeResource(u.id, 'nextcloud') // finished: left alone
    expect((await getResource(u.id, 'nextcloud'))?.next_attempt_at).toBeNull()
  })

  it('postponeResource restarts the failure clock of a failed row, so a module that is off for a day does not make it give up', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'matrix')
    await markResourceFailed(u.id, 'matrix', 'down')
    await getDb()`UPDATE provisioning_resources SET first_failed_at = now() - interval '23 hours 30 minutes', next_attempt_at = now() - interval '1 minute' WHERE org_unit_id = ${u.id}`
    await postponeResource(u.id, 'matrix')
    const after = await getResource(u.id, 'matrix')
    expect(after).toMatchObject({ status: 'failed', first_failed_at: null })
    expect(after?.attempts).toBe(1)
    // an hour on, with the module still off: the row is due again and has not aged out
    await getDb()`UPDATE provisioning_resources SET next_attempt_at = now() - interval '1 minute', first_failed_at = first_failed_at - interval '1 hour' WHERE org_unit_id = ${u.id}`
    expect(await listDueOrgUnitIds()).toContain(u.id)
    // a failure after the module came back starts the clock afresh
    await markResourceFailed(u.id, 'matrix', 'down again')
    expect((await getResource(u.id, 'matrix'))?.first_failed_at).not.toBeNull()
  })

  it('a failed resource older than GIVE_UP_AFTER is no longer due; a successful retry resets it', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'keycloak')
    await markResourceFailed(u.id, 'keycloak', 'down')
    await getDb()`UPDATE provisioning_resources SET first_failed_at = now() - make_interval(secs => ${GIVE_UP_AFTER_SECONDS + 60}), next_attempt_at = now() - interval '1 minute' WHERE org_unit_id = ${u.id} AND subsystem = 'keycloak'`
    expect((await listDueOrgUnitIds()).includes(u.id)).toBe(false)
    await markResourceOk(u.id, 'keycloak', 'kc-ext-1')
    const rows = await getResources(u.id)
    const row = rows[0]
    expect(row.first_failed_at).toBeNull()
    expect(row.attempts).toBe(0)
  })

  it('keepResourceDue takes a given-up row back into the queue, keeps what it holds and changes its mark; a finished row is left alone', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'matrix')
    await markResourceFailed(u.id, 'matrix', 'member add: boom')
    await getDb()`
      UPDATE provisioning_resources SET first_failed_at = now() - make_interval(secs => ${GIVE_UP_AFTER_SECONDS + 60}), next_attempt_at = now() - interval '1 minute'
      WHERE org_unit_id = ${u.id} AND subsystem = 'matrix'`
    expect(await listDueOrgUnitIds()).not.toContain(u.id)
    const mark = await getResourceMark(u.id, 'matrix')
    expect(await keepResourceDue(u.id, 'matrix')).toBe(true)
    expect(await listDueOrgUnitIds()).toContain(u.id)
    expect(await getResource(u.id, 'matrix')).toMatchObject({ status: 'failed', attempts: 1, last_error: 'member add: boom', first_failed_at: null })
    expect(await getResourceMark(u.id, 'matrix')).not.toBe(mark)

    await markResourceOk(u.id, 'matrix', '!room:server')
    expect(await keepResourceDue(u.id, 'matrix')).toBe(false)
    expect(await keepResourceDue(u.id, 'nextcloud')).toBe(false)
  })

  it('detachResource removes the row (FLOW-MSG-001, TASK-009 lane B)', async () => {
    const u = await freshUnit()
    await ensureResourceRow(u.id, 'matrix')
    await markResourceOk(u.id, 'matrix', '!room:server')
    await detachResource(undefined, u.id, 'matrix')
    expect(await getResource(u.id, 'matrix')).toBeNull()
    // idempotent — detaching an already-gone row is a no-op, not an error
    await detachResource(undefined, u.id, 'matrix')
  })
})

describe('claimResourceExternalId', () => {
  beforeEach(async () => {
    const sql = getDb()
    await sql`TRUNCATE org_units RESTART IDENTITY CASCADE`
    await sql`DELETE FROM provisioning_resources`
    await sql`DELETE FROM org_units`
  })

  async function row(subsystem: 'keycloak' | 'matrix' = 'matrix') {
    const u = await freshUnit()
    await ensureResourceRow(u.id, subsystem)
    return u.id
  }

  it('records a free id on the row and leaves the mark alone', async () => {
    const u = await row()
    const mark = await getResourceMark(u, 'matrix')
    expect(await claimResourceExternalId(u, 'matrix', '!a:s')).toBe(true)
    expect((await getResource(u, 'matrix'))?.external_id).toBe('!a:s')
    expect((await getResource(u, 'matrix'))?.status).toBe('pending')
    expect(await getResourceMark(u, 'matrix')).toBe(mark)
    expect(await claimResourceExternalId(u, 'matrix', '!a:s')).toBe(true)
  })

  it.each(['pending', 'ok', 'failed'] as const)('refuses an id that the %s row of another unit holds', async (status) => {
    const a = await row()
    if (status === 'ok') await markResourceOk(a, 'matrix', '!a:s')
    else await recordResourceExternalId(a, 'matrix', '!a:s')
    if (status === 'failed') await markResourceFailed(a, 'matrix', 'down')
    const b = await row()
    expect(await claimResourceExternalId(b, 'matrix', '!a:s')).toBe(false)
    expect((await getResource(b, 'matrix'))?.external_id).toBeNull()
    expect(await resourceHeldByAnotherUnit(b, 'matrix', '!a:s')).toBe(true)
    expect(await resourceHeldByAnotherUnit(a, 'matrix', '!a:s')).toBe(false)
  })

  it('looks at rows of the same subsystem only', async () => {
    const a = await row('keycloak')
    await markResourceOk(a, 'keycloak', 'same-id')
    const b = await row('matrix')
    expect(await claimResourceExternalId(b, 'matrix', 'same-id')).toBe(true)
  })

  it('gives an id that several units ask for at the same time to exactly one of them', async () => {
    const units = [await row(), await row(), await row(), await row()]
    const answers = await Promise.all(units.map((u) => claimResourceExternalId(u, 'matrix', '!a:s')))
    expect(answers.filter(Boolean)).toHaveLength(1)
    const holders = await getDb()`SELECT 1 FROM provisioning_resources WHERE external_id = '!a:s'`
    expect(holders).toHaveLength(1)
  })
})

describe('what other units hold', () => {
  beforeEach(async () => {
    await getDb()`TRUNCATE org_units RESTART IDENTITY CASCADE`
    await getDb()`DELETE FROM provisioning_resources`
  })

  it('finds the units that hold a room, by subsystem and exact id', async () => {
    const [mine, other] = [await freshUnit(), await freshUnit()]
    await ensureResourceRow(mine.id, 'matrix')
    await ensureResourceRow(other.id, 'nextcloud')
    await markResourceOk(mine.id, 'matrix', '!a:s')
    await markResourceOk(other.id, 'nextcloud', '!a:s')

    expect(await unitIdsHolding('matrix', '!a:s')).toEqual([mine.id])
    expect(await unitIdsHolding('matrix', '!b:s')).toEqual([])
  })

  it('lists the other rows of the subsystem that hold an id, and no row of the unit itself', async () => {
    const [mine, other, empty] = [await freshUnit(), await freshUnit(), await freshUnit()]
    for (const u of [mine, other, empty]) await ensureResourceRow(u.id, 'nextcloud')
    await ensureResourceRow(other.id, 'matrix')
    await markResourceOk(mine.id, 'nextcloud', '5:ou-mine')
    await markResourceOk(other.id, 'nextcloud', '5:ou-other')
    await markResourceOk(other.id, 'matrix', '!a:server')
    expect(await otherUnitResources(mine.id, 'nextcloud')).toEqual([{ org_unit_id: other.id, external_id: '5:ou-other' }])
    expect(await getDb().begin((tx) => otherUnitResources(other.id, 'matrix', tx))).toEqual([])
  })
})
