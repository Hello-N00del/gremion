import { describe, it, expect, beforeEach } from 'vitest'
import { getDb } from '../../db'
import { createOrgUnit, updateOrgUnit } from '../org-units-db'
import { getResource, listDueOrgUnitIds, requestResync } from './ledger'
import { provisionOrgUnit, updateOrgUnitProvisioned } from './orchestrator'
import type { Adapters, ProvisioningSubsystem } from './types'

// Renaming a unit changes what its external resources must be called. A finished ledger row is never
// asked again, so the rename marks the Nextcloud row due (keeping its recorded folder id) in the SAME
// transaction as the name, and the adapter reconciles the folder against the new name.

interface Seen { name: string; existing: string | null }

function adapter(name: ProvisioningSubsystem['name'], id: string, seen?: Seen[], failing = { on: false }): ProvisioningSubsystem {
  return {
    name,
    async ensureResource(unit, _ctx, existing) {
      seen?.push({ name: unit.name, existing })
      if (failing.on) throw new Error('folder rename refused')
      return { externalId: existing ?? id }
    },
    async removeResource() {},
    async addMember() {}, async removeMember() {},
    async reconcileMembers() {},
  }
}

function adapters(seen: Seen[], failing = { on: false }): Adapters {
  return { keycloak: adapter('keycloak', 'kc1'), matrix: adapter('matrix', '!r:s'), nextcloud: adapter('nextcloud', '7:ou-x', seen, failing) }
}

async function unit(over = {}) {
  return createOrgUnit({
    name: 'Vorstand', description: null, parentId: null, kind: 'committee',
    visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: true, ...over,
  })
}

describe('a unit rename reaches its Nextcloud folder', () => {
  beforeEach(async () => {
    const sql = getDb()
    await sql`DELETE FROM provisioning_resources`
    await sql`DELETE FROM org_unit_members`
    await sql`DELETE FROM committee_elections`
    await sql`TRUNCATE org_units RESTART IDENTITY CASCADE`
  })

  it('marks the finished folder due again, hands the adapter the recorded id and the new name, and ends ok on the same id', async () => {
    const u = await unit()
    const seen: Seen[] = []
    await provisionOrgUnit(u.id, adapters(seen))
    expect((await getResource(u.id, 'nextcloud'))?.status).toBe('ok')
    seen.length = 0

    const renamed = await updateOrgUnitProvisioned(u.id, { name: 'Präsidium' }, adapters(seen))

    expect(renamed?.name).toBe('Präsidium')
    expect(seen).toEqual([{ name: 'Präsidium', existing: '7:ou-x' }])
    const row = await getResource(u.id, 'nextcloud')
    expect(row?.status).toBe('ok')
    expect(row?.external_id).toBe('7:ou-x')
  })

  it('a refused rename leaves the row due with its folder id kept, and the next pass heals it', async () => {
    const u = await unit()
    const seen: Seen[] = []
    const failing = { on: false }
    await provisionOrgUnit(u.id, adapters(seen, failing))
    seen.length = 0

    failing.on = true
    const renamed = await updateOrgUnitProvisioned(u.id, { name: 'Präsidium' }, adapters(seen, failing))
    expect(renamed?.name).toBe('Präsidium') // the name is saved whatever Nextcloud says
    const failed = await getResource(u.id, 'nextcloud')
    expect(failed?.status).toBe('failed')
    expect(failed?.external_id).toBe('7:ou-x')
    expect(failed?.last_error).toContain('folder rename refused')

    failing.on = false
    await getDb()`UPDATE provisioning_resources SET next_attempt_at = now() - interval '1 second' WHERE org_unit_id = ${u.id} AND subsystem = 'nextcloud'`
    expect(await listDueOrgUnitIds()).toContain(u.id)
    await provisionOrgUnit(u.id, adapters(seen, failing))
    expect((await getResource(u.id, 'nextcloud'))?.status).toBe('ok')
    expect(seen.at(-1)).toEqual({ name: 'Präsidium', existing: '7:ou-x' })
  })

  it('a second rename committed while the first pass is inside the adapter is not lost: the row stays due and the next pass carries the new name', async () => {
    const u = await unit()
    const seen: Seen[] = []
    await provisionOrgUnit(u.id, adapters(seen))
    seen.length = 0

    // the second rename commits (name + mark in one transaction) while the adapter is busy with the first
    let interrupted = false
    const racing = adapters(seen)
    const plain = racing.nextcloud
    racing.nextcloud = {
      ...plain,
      async ensureResource(unit, ctx, existing) {
        const out = await plain.ensureResource(unit, ctx, existing)
        if (!interrupted) {
          interrupted = true
          await getDb().begin(async (tx) => {
            await updateOrgUnit(tx, u.id, { name: 'Rat' })
            await requestResync(tx, u.id, ['nextcloud'])
          })
        }
        return out
      },
    }
    await updateOrgUnitProvisioned(u.id, { name: 'Präsidium' }, racing)

    expect((await getResource(u.id, 'nextcloud'))?.status).toBe('pending')
    expect((await getResource(u.id, 'nextcloud'))?.external_id).toBe('7:ou-x')
    expect(await listDueOrgUnitIds()).toContain(u.id)

    // the pass of the second rename (or the worker)
    await provisionOrgUnit(u.id, adapters(seen))
    expect(seen.map((s) => s.name)).toEqual(['Präsidium', 'Rat'])
    expect((await getResource(u.id, 'nextcloud'))?.status).toBe('ok')
  })

  it('a pass that was not interrupted marks the row ok, and the adapter recording its id does not count as an interruption', async () => {
    const u = await unit()
    const rec = adapters([])
    rec.nextcloud = {
      ...rec.nextcloud,
      async ensureResource(_unit, ctx) {
        await ctx.recordExternalId?.('9:ou-half')
        return { externalId: '9:ou-half' }
      },
    }
    await provisionOrgUnit(u.id, rec)
    const row = await getResource(u.id, 'nextcloud')
    expect(row?.status).toBe('ok')
    expect(row?.external_id).toBe('9:ou-half')
  })

  it('a patch that keeps the name leaves a finished folder alone', async () => {
    const u = await unit()
    const seen: Seen[] = []
    await provisionOrgUnit(u.id, adapters(seen))
    seen.length = 0
    await updateOrgUnitProvisioned(u.id, { description: 'neu', name: 'Vorstand' }, adapters(seen))
    expect(seen).toEqual([])
    expect((await getResource(u.id, 'nextcloud'))?.status).toBe('ok')
  })

  it('a unit without a Nextcloud folder is renamed without provisioning anything', async () => {
    const u = await unit({ wantsNextcloudFolder: false })
    const seen: Seen[] = []
    await provisionOrgUnit(u.id, adapters(seen))
    const renamed = await updateOrgUnitProvisioned(u.id, { name: 'Präsidium' }, adapters(seen))
    expect(renamed?.name).toBe('Präsidium')
    expect(seen).toEqual([])
  })

  it('answers null for a unit that does not exist', async () => {
    expect(await updateOrgUnitProvisioned('00000000-0000-4000-8000-000000000000', { name: 'X' }, adapters([]))).toBeNull()
  })
})
