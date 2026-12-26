// TEMPORARY, never merged: a committee gets its files folder AFTER a committee below it has one, against the Nextcloud of the files import proof
// (.github/workflows/proof-files-import.yml). It shares that proof's harness and stand-ins (files-import-harness.ts, files-import.setup.ts).
//
// The folders are made and filled by the app's own files subsystem (ensureResource, reconcileMembers): what attachSubsystem calls for the button
// "Create files folder". The route, the ledger and the unit lock are not part of this case; the route has its own test (folder.test.ts).
//
// The members have not opened Nextcloud before they are added, as on a new installation.
//
// THE REMOVAL CASES run the app's own removal pass (reconcileRemovals) and outbox drain (drainDueMemberOps) on that Nextcloud. This job has no
// database: the ledger, the outbox rows and the roster are the stand-ins below, in memory. What the pass and the drain do with a real database is
// what reconcile-removals.kernel.integration.test.ts proves; what Nextcloud answers is what only this run can.
// The first case calls the app's file route, which reaches some of the same modules: the stand-ins answer only while a removal case runs, and the
// ledger's otherwise answers as the one in files-import.setup.ts does.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createNextcloudClient } from '$lib/server/files/nextcloud-client'
import { createNextcloudSubsystem } from '$lib/server/files/provisioning/nextcloud-subsystem'
import { currentTenantKey } from '$lib/server/files/namespace'
import { oidcProviderIdFor } from '$lib/server/files/oidc-provider'
import type { OrgUnit } from '$lib/server/governance/org-units-db'
import { drainDueMemberOps } from '$lib/server/governance/provisioning/worker'
import { reconcileRemovals } from '$lib/server/governance/provisioning/reconcile-removals'
import { filesPath, ls, nc, newPerson, putWhole, sha256, stored, world, type Person } from './files-import-harness'

interface Row { id: string; org_unit_id: string; user_keycloak_id: string; subsystem: string; status: string; due: boolean; first_failed_at: null; updated_at: string; last_error?: string }

const { db, during } = vi.hoisted(() => {
  const db = {
    /** set while a removal case runs */
    standIn: false,
    /** the ledger, where it says something else than the folder giveFolder made. No unit has a sign-in group: these people are in the folder alone */
    folders: new Map<string, string>(),
    /** provisioning_member_ops */
    rows: [] as Row[],
    /** the roster: people whose membership has ended by date, and people whose membership runs */
    ended: new Set<string>(),
    running: new Set<string>()
  }
  /** The app's module, with these functions answered from memory while a removal case runs. */
  const during = async (importOriginal: () => Promise<unknown>, stand: Record<string, (...args: never[]) => unknown>) => {
    const real = (await importOriginal()) as Record<string, (...args: unknown[]) => unknown>
    const swapped = Object.entries(stand).map(([name, fn]) =>
      [name, (...args: unknown[]) => (db.standIn ? (fn as (...a: unknown[]) => unknown)(...args) : real[name]!(...args))] as const)
    return { ...real, ...Object.fromEntries(swapped) }
  }
  return { db, during }
})

vi.mock('$lib/server/db', (original) => during(original, { getDb: () => async () => [] }))
vi.mock('$lib/server/audit-db', (original) => during(original, { writeAuditEntry: async () => {} }))
vi.mock('$lib/server/rollout', (original) => during(original, { getRolloutFresh: async () => 'kernel' }))
vi.mock('$lib/server/roster/ids', (original) => during(original, { unitIdFor: async () => 'kernel-unit' }))
// the one read of the pass that goes there: the people with an ended membership
vi.mock('$lib/server/roster/kernel-read', (original) =>
  during(original, {
    kernelRead: async (fn: (tx: unknown) => Promise<unknown>) => fn(async () => [...db.ended].map((subject) => ({ subject })))
  }))
vi.mock('$lib/server/governance/provisioning/placed', () => ({
  isPlacedInKernel: async (_unit: string, subject: string) => db.running.has(subject),
  placementOf: async (_unit: string, subject: string) => (db.running.has(subject) ? 'member' : null),
  withOpenMembership: async (_unit: string, subjects: string[]) => new Set(subjects.filter((s) => db.running.has(s))),
  lastPlacementEnd: async () => null
}))
vi.mock('$lib/server/governance/provisioning/ledger', async (importOriginal) => {
  const rows = (unit: string) => {
    const ref = db.folders.get(unit) ?? world.units.find((u) => u.id === unit)?.externalId
    return ref ? [{ subsystem: 'nextcloud', external_id: ref }] : []
  }
  return {
    ...(await importOriginal<object>()),
    GIVE_UP_AFTER_SECONDS: 24 * 3600,
    getResource: async (unit: string, subsystem: string) => rows(unit).find((r) => r.subsystem === subsystem) ?? null,
    getResources: async (unit: string) => rows(unit),
    resourceHeldByAnotherUnit: async () => false,
    markResourceFailed: async () => {},
    listDueOrgUnitIds: async () => []
  }
})
vi.mock('$lib/server/governance/provisioning/member-ops', () => {
  const set = (id: string, change: Partial<Row>) => Object.assign(db.rows.find((r) => r.id === id)!, change)
  return {
    getMemberOps: async (unit: string) => db.rows.filter((r) => r.org_unit_id === unit),
    listDueMemberOps: async () => db.rows.filter((r) => r.status !== 'ok' && r.due),
    markMemberOpOk: async (id: string) => { set(id, { status: 'ok' }) },
    markMemberOpFailed: async (id: string, error: string) => { set(id, { status: 'failed', due: false, last_error: error }) },
    postponeMemberOp: async (id: string) => { set(id, { due: false }) },
    reviveGivenUpRemoveOps: async () => []
  }
})
vi.mock('$lib/server/governance/provisioning/member-remove-guard', () => ({
  enqueueDormantRemoveOps: async (unit: string, subject: string, subsystems: string[]) =>
    subsystems.map((subsystem) => {
      const id = `row-${db.rows.length + 1}`
      db.rows.push({ id, org_unit_id: unit, user_keycloak_id: subject, subsystem, status: 'pending', due: false, first_failed_at: null, updated_at: new Date().toISOString() })
      return id
    }),
  activateRemoveOps: async (ids: string[]) => { for (const r of db.rows) if (ids.includes(r.id)) r.due = true },
  dropRemoveOps: async (ids: string[]) => { db.rows = db.rows.filter((r) => !ids.includes(r.id)) }
}))
vi.mock('$lib/server/governance/provisioning/mutex', () => ({ withUnitLock: async (_id: string, fn: () => Promise<unknown>) => fn() }))
vi.mock('$lib/server/governance/provisioning/orchestrator', () => ({ defaultAdapters: () => ({}), provisionOrgUnit: async () => {} }))
vi.mock('$lib/server/tenant/worker-fleet', () => ({ forEachActiveTenant: async () => {} }))

const folderIdOf = (externalId: string) => Number(externalId.slice(0, externalId.indexOf(':')))

function subsystem() {
  const kc = {
    getUser: async (id: string) => {
      const username = world.people.find((p) => p.id === id)!.username
      return { id, username, firstName: 'Proof', lastName: username, email: `${username}@proof.test` }
    },
  }
  return createNextcloudSubsystem({ nc: createNextcloudClient(), kc: kc as never }, oidcProviderIdFor(), { key: currentTenantKey })
}

const unitRow = (id: string, name: string, parentId: string | null) =>
  ({ id, name, parent_id: parentId, wants_nextcloud_folder: true, wants_matrix_room: false }) as unknown as OrgUnit

/** The folder of a committee, as the button makes it: the folder, then its members. */
async function giveFolder(unit: OrgUnit, members: Person[], existing: string | null = null): Promise<string> {
  const files = subsystem()
  const ids = members.map((m) => m.id)
  const ctx = { parentKeycloakGroupId: null, unitPeople: async () => ({ add: ids, keep: ids }) }
  const { externalId } = await files.ensureResource(unit, ctx, existing)
  await files.reconcileMembers(externalId, ids)
  if (!world.units.some((u) => u.id === unit.id)) world.units.push({ id: unit.id, name: unit.name, externalId })
  return externalId
}

async function opens(who: Person): Promise<string[]> {
  const res = await nc(who, `${filesPath(who, '')}/`, { method: 'PROPFIND', headers: { Depth: '0' } })
  expect(res.status, `Nextcloud takes the token of ${who.username}`).toBe(207)
  return [...(await ls(who, '')).keys()]
}

async function mountOf(externalId: string): Promise<string> {
  const folder = (await createNextcloudClient().listGroupFolders()).find((f) => f.id === folderIdOf(externalId))
  return folder!.mountPoint.normalize('NFC')
}

async function writes(who: Person, unitId: string, mount: string, text: string): Promise<void> {
  const res = await putWhole(who, `${unitId}/note.txt`, new Blob([text]), true)
  expect(res.status, `${who.username} writes into the folder: ${await res.clone().text()}`).toBeLessThan(300)
  expect((await stored(who, `${mount}/note.txt`)).sha).toBe(sha256(text))
}

describe('a folder for an existing committee', () => {
  it('a top committee gets a folder after a committee below it has one, and its member can write there', async () => {
    const admin = createNextcloudClient()
    const mountOf = async (externalId: string) => (await admin.listGroupFolders()).find((f) => f.id === folderIdOf(externalId))!.mountPoint
    const below = newPerson('below')
    const above = newPerson('above')
    const topId = randomUUID()
    const childId = randomUUID()
    const top = unitRow(topId, 'Studierendenrat', null)
    const child = unitRow(childId, 'Referat Finanzen', topId)

    const childRef = await giveFolder(child, [below])
    await opens(below)
    const childMount = await mountOf(childRef)
    await writes(below, childId, childMount, 'from below')

    const topRef = await giveFolder(top, [above])
    await opens(above)
    const topMount = await mountOf(topRef)

    // the two folders lie beside each other: nothing is nested, moved or renamed
    expect(folderIdOf(topRef)).not.toBe(folderIdOf(childRef))
    expect(await mountOf(childRef)).toBe(childMount)
    expect(topMount).not.toContain('/')
    expect(childMount).not.toContain('/')
    expect((await stored(below, `${childMount}/note.txt`)).sha).toBe(sha256('from below'))

    await writes(above, topId, topMount, 'from above')

    // each member opens the folder of their own committee and not the other one
    expect(await opens(above)).toContain(topMount.normalize('NFC'))
    expect(await opens(above)).not.toContain(childMount.normalize('NFC'))
    expect(await opens(below)).toContain(childMount.normalize('NFC'))
    expect(await opens(below)).not.toContain(topMount.normalize('NFC'))

    // a repeat, with the recorded id or without it, makes no second folder
    const count = (await admin.listGroupFolders()).length
    expect(await giveFolder(top, [above], topRef)).toBe(topRef)
    // a folder taken up without its recorded id: whoever has no place in the committee is out of its group
    const topGroup = topRef.slice(topRef.indexOf(':') + 1)
    await admin.addUserToGroup(below.id, topGroup)
    expect(await giveFolder(top, [above], null)).toBe(topRef)
    expect(await admin.listGroupMembers(topGroup)).toEqual([above.id])
    expect((await admin.listGroupFolders()).length).toBe(count)
  })
})

describe('a membership that has ended, against Nextcloud', () => {
  beforeAll(() => { db.standIn = true })
  afterAll(() => { db.standIn = false })

  it('a person only in the group of the folder is out of it after one pass and one drain; a running membership keeps the folder', async () => {
    const gone = newPerson('gone')
    const stays = newPerson('stays')
    const unitId = randomUUID()
    const ref = await giveFolder(unitRow(unitId, 'Referat Kultur', null), [gone, stays])
    const files = subsystem()
    // the member list answers with the ids the app added, so that the pass finds its own people in it
    expect([...(await files.listMembers!(ref))].sort()).toEqual([gone.id, stays.id].sort())
    const mount = await mountOf(ref)
    expect(await opens(gone)).toContain(mount)

    db.ended.add(gone.id)
    db.running.add(stays.id)
    const readFacts = async () => ({ voting: [], nonVoting: [], members: [{ userId: stays.id }], holders: [] }) as never
    const report = await reconcileRemovals(unitId, { adapters: { nextcloud: files } as never, readFacts })
    expect(report).toMatchObject({ skipped: null, queued: [gone.id], failed: 0 })
    await drainDueMemberOps({ nextcloud: files } as never)

    expect(db.rows.filter((r) => r.org_unit_id === unitId).map((r) => [r.user_keycloak_id, r.status])).toEqual([[gone.id, 'ok']])
    expect(await files.listMembers!(ref)).toEqual([stays.id])
    expect(await opens(gone)).not.toContain(mount)
    expect(await opens(stays)).toContain(mount)
  })

  it('a removal Nextcloud refuses ends as failed, not as done; an account it does not know is done', async () => {
    const person = newPerson('refused')
    const unitId = randomUUID()
    const ref = await giveFolder(unitRow(unitId, 'Referat Sport', null), [person])
    const files = subsystem()
    const row = (id: string, subject: string): Row =>
      ({ id, org_unit_id: unitId, user_keycloak_id: subject, subsystem: 'nextcloud', status: 'pending', due: true, first_failed_at: null, updated_at: new Date().toISOString() })

    // the ledger names a group this Nextcloud does not have: it refuses the removal
    db.folders.set(unitId, `${folderIdOf(ref)}:ou-proof-no-such-group`)
    db.rows = [row('refused', person.id)]
    await drainDueMemberOps({ nextcloud: files } as never)
    expect(db.rows[0]).toMatchObject({ status: 'failed', last_error: 'Nextcloud remove account from group \u2192 OCS status 102' })
    expect(await files.listMembers!(ref)).toEqual([person.id])

    db.folders.set(unitId, ref)
    db.rows = [row('unknown-account', randomUUID())]
    await drainDueMemberOps({ nextcloud: files } as never)
    expect(db.rows[0]).toMatchObject({ status: 'ok' })
  })

  it('what is there already, or gone already, is no error: a group made twice, a folder and its group removed twice', async () => {
    const admin = createNextcloudClient()
    const groupId = `ou-proof-${randomUUID()}`
    await admin.createGroup(groupId)
    await admin.createGroup(groupId)
    const folder = await admin.createGroupFolder(`Proof ${groupId}`)
    await admin.assignGroupFolderPermissions(folder.id, groupId)
    const files = subsystem()
    await files.removeResource(`${folder.id}:${groupId}`)
    await files.removeResource(`${folder.id}:${groupId}`)
    expect((await admin.listGroupFolders()).map((f) => f.id)).not.toContain(folder.id)
    // and a refusal is one: nobody can be added to the group that is gone
    await expect(admin.addUserToGroup(newPerson('late').id, groupId)).rejects.toThrow(/OCS status 10[23]$/)
  })
})
