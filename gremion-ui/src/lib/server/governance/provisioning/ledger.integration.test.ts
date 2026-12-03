import { describe, it, expect, beforeEach } from 'vitest'
import { getDb } from '../../db'
import { createOrgUnit } from '../org-units-db'
import {
  ensureResourceRow, getResource, getResources, detachResource,
  markResourceOk, markResourceOkIfUnchanged, getResourceMark, markResourceFailed, recordResourceExternalId, listDueOrgUnitIds,
  GIVE_UP_AFTER_SECONDS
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
