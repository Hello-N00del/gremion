// TEMPORARY, never merged: a committee gets its files folder AFTER a committee below it has one, against the Nextcloud of the files import proof
// (.github/workflows/proof-files-import.yml). It shares that proof's harness and stand-ins (files-import-harness.ts, files-import.setup.ts).
//
// The folders are made and filled by the app's own files subsystem (ensureResource, reconcileMembers): what attachSubsystem calls for the button
// "Create files folder". The route, the ledger and the unit lock are not part of this case; the route has its own test (folder.test.ts).
//
// The members have not opened Nextcloud before they are added, as on a new installation.
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createNextcloudClient } from '$lib/server/files/nextcloud-client'
import { createNextcloudSubsystem } from '$lib/server/files/provisioning/nextcloud-subsystem'
import { currentTenantKey } from '$lib/server/files/namespace'
import { oidcProviderIdFor } from '$lib/server/files/oidc-provider'
import type { OrgUnit } from '$lib/server/governance/org-units-db'
import { filesPath, ls, nc, newPerson, putWhole, sha256, stored, world, type Person } from './files-import-harness'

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
