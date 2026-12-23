// The read behind the names on the unplaced card, against the kernel model: the live, customer-wide council admin grants of
// active persons, and nothing else.
//
// The shared test database: every file runs one after another against ONE database. The world rebuilds the kernel model.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetRolloutCacheForTest, setRollout } from '$lib/server/rollout'
import { kernelWrite } from '$lib/server/roster/system-writer'
import { startRightsWorld, type Person, type RightsWorld } from '$lib/server/members-admin/testing/world'

const directory = vi.hoisted(() => ({ users: new Map<string, { firstName: string; lastName: string }>() }))
vi.mock('$lib/server/keycloak-admin', async (original) => ({
  ...(await original<typeof import('$lib/server/keycloak-admin')>()),
  getKeycloakAdminClientForCurrentTenant: () => ({
    getUser: async (id: string) => {
      const u = directory.users.get(id)
      if (!u) throw new Error('User not found')
      return { id, username: 'u', email: 'u@example.org', enabled: true, emailVerified: true, ...u }
    },
  }),
}))

import { councilAdminNames } from './unplaced.server'

let w: RightsWorld

const named = async (firstName: string, o: Parameters<RightsWorld['person']>[0] = {}): Promise<Person> => {
  const p = await w.person(o)
  directory.users.set(p.sub, { firstName, lastName: 'Sample' })
  return p
}
const read = (sub: string) => w.as(sub, councilAdminNames)

beforeEach(async () => {
  directory.users.clear()
  w = await startRightsWorld()
})
afterEach(async () => {
  await w.close()
})

describe('councilAdminNames against the kernel model', () => {
  it('names the council admins and no one else', async () => {
    await named('Grace', { role: 'council_admin' })
    await named('Ada', { role: 'council_admin' })
    await named('Off', { role: 'council_admin', disabled: true })
    await named('Other', { role: 'auditor' })
    const committeeAdmin = await named('Committee')
    await w.bodyAdmin(committeeAdmin, await w.unit())
    const guest = await named('Guest')
    expect(await read(guest.sub)).toEqual(['Ada Sample', 'Grace Sample'])
  })

  it('leaves out a grant that has ended', async () => {
    // two of them: the database refuses to take the grant of the last one
    await named('Stays', { role: 'council_admin' })
    const gone = await named('Gone', { role: 'council_admin' })
    await kernelWrite(async (tx) => {
      await tx`
        UPDATE idt.authz_grant
           SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'system', revoke_reason = 'manual', updated_by_kind = 'system', updated_by = NULL
         WHERE subject_person_id = ${gone.personId}::uuid AND role_key = 'council_admin'`
    })
    expect(await read(gone.sub)).toEqual(['Stays Sample'])
  })

  it('goes by the account state, also while the grant is still live', async () => {
    await named('Stays', { role: 'council_admin' })
    const off = await named('Off', { role: 'council_admin' })
    // only the account state: the world's `disabled` person goes through the writer, which ends the grants with it
    await kernelWrite(async (tx) => {
      await tx`
        UPDATE idt.person SET account_state = 'disabled', disabled_at = now(), updated_by_kind = 'system'
         WHERE person_id = ${off.personId}::uuid`
    })
    expect(await read(off.sub)).toEqual(['Stays Sample'])
  })

  it('reads nothing while the roster is in the app tables', async () => {
    const admin = await named('Ada', { role: 'council_admin' })
    await setRollout('roster.source', 'app', 'test')
    resetRolloutCacheForTest()
    expect(await read(admin.sub)).toBeNull()
  })
})
