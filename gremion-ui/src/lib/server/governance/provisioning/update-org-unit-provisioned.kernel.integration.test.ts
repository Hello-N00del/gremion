// updateOrgUnitProvisioned as the MIRROR writer (user management, U11): in kernel mode the kernel model already holds the
// rename or the move (the committee PATCH route calls the kernel first, U10b); this function brings the anchor row
// (org_units: name, parent_id) and the provisioning event in line, under `gremion.roster_writer = 'structure'`, and never
// writes idt. In app mode it is today's writer.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../../db'
import { isRosterFrozenError } from '../../roster/cutover-lock'
import { inKernel } from '../../roster/testing/idt-fixture'
import { getRollout } from '../../rollout'
import { getOrgUnit } from '../org-units-db'
import { prepareKernel, seedKernelUnit, setRosterMode } from '../testing/kernel-mode'
import { ensureResourceRow, getResource, markResourceOk } from './ledger'
import { updateOrgUnitProvisioned } from './orchestrator'
import type { Adapters, ProvisioningSubsystem } from './types'

function adapter(name: ProvisioningSubsystem['name'], seen: string[]): ProvisioningSubsystem {
  return {
    name,
    async ensureResource(unit, _ctx, existing) { seen.push(unit.name); return { externalId: existing ?? `${name}-${unit.id}` } },
    async removeResource() {}, async addMember() {}, async removeMember() {}, async reconcileMembers() {},
  }
}
const adapters = (seen: string[]): Adapters => ({ keycloak: adapter('keycloak', seen), matrix: adapter('matrix', seen), nextcloud: adapter('nextcloud', seen) })

let customerId: string

beforeAll(async () => {
  await setRosterMode('app')
  customerId = await prepareKernel()
}, 120_000)
beforeEach(async () => { await setRosterMode('app') })
afterEach(async () => {
  delete process.env.NATS_URL
  await setRosterMode('app')
  await getDb()`DELETE FROM roster_cutover_run`
})
afterAll(async () => {
  await setRosterMode('app')
  await getDb()`DELETE FROM org_unit_event_outbox`
  await getDb()`DELETE FROM provisioning_resources`
  await getDb()`TRUNCATE org_units RESTART IDENTITY CASCADE`
})

const outboxFor = async (id: string) => getDb()<{ event_type: string; payload: { name: string; parent_id: string | null } }[]>`
  SELECT event_type, payload FROM org_unit_event_outbox WHERE aggregate_id = ${id} ORDER BY id`

describe('updateOrgUnitProvisioned in kernel mode', () => {
  it('a rename sets the anchor name under the structure writer, enqueues one provisioning event and never writes idt', async () => {
    const u = await seedKernelUnit(customerId, { name: 'Vorstand' })
    await getDb()`UPDATE org_units SET wants_nextcloud_folder = true WHERE id = ${u.anchor.id}`
    await ensureResourceRow(u.anchor.id, 'nextcloud')
    await markResourceOk(u.anchor.id, 'nextcloud', '7:ou-x')
    // the kernel model holds the new name already (the route called it first)
    await inKernel(getDb(), customerId, async (tx) => { await tx`UPDATE idt.org_unit SET name = 'Praesidium', updated_by_kind = 'system' WHERE org_unit_id = ${u.unitId}` })
    await setRosterMode('kernel')
    process.env.NATS_URL = 'nats://localhost:4222' // only the events of the rename itself
    const seen: string[] = []

    const out = await updateOrgUnitProvisioned(u.anchor.id, { name: 'Praesidium' }, adapters(seen))

    expect(out?.name).toBe('Praesidium')
    expect((await getOrgUnit(u.anchor.id))?.name).toBe('Praesidium') // the anchor equals the kernel unit
    expect(await outboxFor(u.anchor.id)).toEqual([{ event_type: 'upserted', payload: { id: u.anchor.id, name: 'Praesidium', kind: 'committee', parent_id: null } }])
    expect(seen).toContain('Praesidium') // the pass the rename marked due ran against the new name
    expect((await getResource(u.anchor.id, 'nextcloud'))?.status).toBe('ok')
    const kernelName = await inKernel(getDb(), customerId, async (tx) => (await tx`SELECT name FROM idt.org_unit WHERE org_unit_id = ${u.unitId}`)[0]!.name)
    expect(kernelName).toBe('Praesidium') // untouched by this function (it only wrote the anchor)
  })

  it('reads the source fresh behind the lock: a cache that still says app does not make the rename fail', async () => {
    const u = await seedKernelUnit(customerId, { name: 'Vorstand' })
    await getRollout('roster.source') // the process caches `app`
    await getDb()`INSERT INTO rollout_flag (key, value, set_by) VALUES ('roster.source', 'kernel', 'u11-test')` // flipped behind the cache's back
    expect(await getRollout('roster.source')).toBe('app')
    expect((await updateOrgUnitProvisioned(u.anchor.id, { name: 'Praesidium' }, adapters([])))?.name).toBe('Praesidium')
  })

  it('a move sets parent_id of the anchor to the parent the kernel unit has', async () => {
    const parent = await seedKernelUnit(customerId, { name: 'Rat', kind: 'council' })
    const u = await seedKernelUnit(customerId, { name: 'Referat' })
    await setRosterMode('kernel')
    const out = await updateOrgUnitProvisioned(u.anchor.id, { parentId: parent.anchor.id }, adapters([]))
    expect(out?.parent_id).toBe(parent.anchor.id)
    expect((await getOrgUnit(u.anchor.id))?.parent_id).toBe(parent.anchor.id)
  })

  it('a move takes the sign-in group of the unit under the group of the new parent, and a rename leaves it', async () => {
    const parent = await seedKernelUnit(customerId, { name: 'Rat', kind: 'council' })
    const u = await seedKernelUnit(customerId, { name: 'Referat' })
    await ensureResourceRow(u.anchor.id, 'keycloak')
    await markResourceOk(u.anchor.id, 'keycloak', 'group-unit')
    await ensureResourceRow(parent.anchor.id, 'keycloak')
    await markResourceOk(parent.anchor.id, 'keycloak', 'group-parent')
    await setRosterMode('kernel')
    const moves: Array<[string, string]> = []
    const using = adapters([])
    using.keycloak.moveResource = async (id, under) => { moves.push([id, under]) }

    await updateOrgUnitProvisioned(u.anchor.id, { parentId: parent.anchor.id }, using)
    expect(moves).toEqual([['group-unit', 'group-parent']])
    expect((await getResource(u.anchor.id, 'keycloak'))?.status).toBe('ok')

    await updateOrgUnitProvisioned(u.anchor.id, { name: 'Praesidium' }, using)
    await updateOrgUnitProvisioned(u.anchor.id, { parentId: parent.anchor.id }, using) // the parent it has already
    expect(moves).toHaveLength(1)
  })

  it('the same UPDATE without the structure setting raises roster_frozen', async () => {
    const u = await seedKernelUnit(customerId, { name: 'Vorstand' })
    await setRosterMode('kernel')
    await expect(getDb()`UPDATE org_units SET name = 'Direct' WHERE id = ${u.anchor.id}`).rejects.toSatisfy(isRosterFrozenError)
    expect((await getOrgUnit(u.anchor.id))?.name).toBe('Vorstand')
  })

  it('a patch without name and parentId (description, visibility, child term) works and writes nothing to the mirror columns', async () => {
    const u = await seedKernelUnit(customerId, { name: 'Vorstand' })
    await setRosterMode('kernel')
    const out = await updateOrgUnitProvisioned(u.anchor.id, { description: 'neu', childTerm: 'Referate', visibility: 'committee_only' }, adapters([]))
    expect(out).toMatchObject({ name: 'Vorstand', description: 'neu', child_term: 'Referate', visibility: 'committee_only' })
  })

  it('refuses a move that closes a cycle and leaves the anchor as it was', async () => {
    const a = await seedKernelUnit(customerId, { name: 'A' })
    const b = await seedKernelUnit(customerId, { name: 'B' })
    await getDb()`UPDATE org_units SET parent_id = ${a.anchor.id} WHERE id = ${b.anchor.id}`
    await setRosterMode('kernel')
    await expect(updateOrgUnitProvisioned(a.anchor.id, { parentId: b.anchor.id }, adapters([]))).rejects.toMatchObject({ code: 'org_unit_cycle' })
    expect((await getOrgUnit(a.anchor.id))?.parent_id).toBeNull()
  })
})

describe('updateOrgUnitProvisioned in app mode', () => {
  it('renames as today', async () => {
    const u = await seedKernelUnit(customerId, { name: 'Vorstand' })
    expect((await updateOrgUnitProvisioned(u.anchor.id, { name: 'Praesidium' }, adapters([])))?.name).toBe('Praesidium')
  })

  it('behaves as on the base while a cutover runs: a rename and a description both go through (the freeze trigger, not a refusal, is the fence once the roster has moved)', async () => {
    const u = await seedKernelUnit(customerId, { name: 'Vorstand' })
    await getDb()`INSERT INTO roster_cutover_run (state, started_by) VALUES ('running', 'u11-test')`
    expect((await updateOrgUnitProvisioned(u.anchor.id, { name: 'Praesidium' }, adapters([])))?.name).toBe('Praesidium')
    expect((await updateOrgUnitProvisioned(u.anchor.id, { description: 'neu' }, adapters([])))?.description).toBe('neu')
  })
})
