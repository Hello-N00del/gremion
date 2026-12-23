// The provisioning worker in kernel mode (user management, U11): it reads the roster through the port (the supersession check
// of a removal op) and runs the subtractive reconcile pass on its tick.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '../../db'
import { endKernelMembership, prepareKernel, seedKernelMembership, seedKernelPerson, seedKernelUnit, setRosterMode } from '../testing/kernel-mode'
import { ensureResourceRow, markResourceOk } from './ledger'
import { enqueueMemberRemoveOps, getMemberOps } from './member-ops'
import { drainDueMemberOps, provisionDuePending } from './worker'
import type { Adapters, ProvisioningSubsystem } from './types'

function recording() {
  const removed: string[] = []
  const sub: ProvisioningSubsystem = {
    name: 'keycloak',
    async ensureResource() { return { externalId: 'kc-group' } },
    async removeResource() {}, async addMember() {}, async removeMember(_e, u) { removed.push(u) }, async reconcileMembers() {},
  }
  return { adapters: { keycloak: sub, matrix: sub, nextcloud: sub } as Adapters, removed }
}

let customerId: string

async function clearLedger() {
  await getDb()`DELETE FROM provisioning_member_ops`
  await getDb()`DELETE FROM provisioning_resources`
}

beforeAll(async () => {
  await setRosterMode('app')
  customerId = await prepareKernel()
}, 120_000)
beforeEach(async () => {
  await setRosterMode('app')
  await clearLedger()
})
afterEach(async () => { await setRosterMode('app') })
afterAll(async () => {
  await setRosterMode('app')
  await clearLedger()
  await getDb()`TRUNCATE org_units RESTART IDENTITY CASCADE`
})

async function unitWithGroup() {
  const u = await seedKernelUnit(customerId)
  await ensureResourceRow(u.anchor.id, 'keycloak')
  await markResourceOk(u.anchor.id, 'keycloak', 'kc-group')
  return u
}

describe('the removal drain asks the roster port (kernel mode)', () => {
  it('a removal op for a person who is not placed is carried out', async () => {
    const u = await unitWithGroup()
    const p = await seedKernelPerson(customerId)
    await getDb().begin(async (tx) => { await enqueueMemberRemoveOps(tx, u.anchor.id, p.subject, ['keycloak']) })
    await setRosterMode('kernel')
    const f = recording()
    await drainDueMemberOps(f.adapters)
    expect(f.removed).toEqual([p.subject])
    expect((await getMemberOps(u.anchor.id))[0]!.status).toBe('ok')
  })

  it('a removal op superseded by a later placement in the kernel model is closed without removing a live member (the legacy table is not the source)', async () => {
    const u = await unitWithGroup()
    const p = await seedKernelPerson(customerId)
    await seedKernelMembership(customerId, u, p) // placed again, in idt only
    await getDb().begin(async (tx) => { await enqueueMemberRemoveOps(tx, u.anchor.id, p.subject, ['keycloak']) })
    await setRosterMode('kernel')
    const f = recording()
    await drainDueMemberOps(f.adapters)
    expect(f.removed).toEqual([])
    expect((await getMemberOps(u.anchor.id))[0]!.status).toBe('ok')
  })
})

describe('the tick runs the subtractive pass in kernel mode', () => {
  it('takes out a person the roster ended, and a failing pass never fails the tick', async () => {
    const u = await unitWithGroup()
    const gone = await seedKernelPerson(customerId)
    await endKernelMembership(customerId, await seedKernelMembership(customerId, u, gone))
    await setRosterMode('kernel')
    const f = recording()
    await provisionDuePending(f.adapters, { getGroupMembers: vi.fn(async () => [{ id: gone.subject }]) } as never)
    expect(f.removed).toEqual([gone.subject])

    const down = recording()
    await expect(provisionDuePending(down.adapters, { getGroupMembers: vi.fn(async () => { throw new Error('keycloak down') }) } as never)).resolves.toBeUndefined()
    expect(down.removed).toEqual([])
  })

  it('a pass that cannot read the group, or fails a removal, is logged with the unit and the reason, and never with a person', async () => {
    const u = await unitWithGroup()
    const gone = await seedKernelPerson(customerId)
    await endKernelMembership(customerId, await seedKernelMembership(customerId, u, gone))
    await setRosterMode('kernel')
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await provisionDuePending(recording().adapters, { getGroupMembers: vi.fn(async () => { throw new Error('keycloak down') }) } as never)
      const lines = spy.mock.calls.map((c) => c.map(String).join(' '))
      expect(lines.some((l) => l.includes(u.anchor.id) && l.includes('group_unreadable') && l.includes('keycloak down'))).toBe(true)

      spy.mockClear()
      const failing = recording()
      failing.adapters.keycloak.removeMember = async (_e, subject) => { throw new Error(`user ${subject} refused`) }
      await provisionDuePending(failing.adapters, { getGroupMembers: vi.fn(async () => [{ id: gone.subject }]) } as never)
      const failed = spy.mock.calls.map((c) => c.map(String).join(' '))
      expect(failed.some((l) => l.includes(u.anchor.id) && l.includes('1 removal(s) failed') && l.includes('refused'))).toBe(true)
      expect(failed.join('\n')).not.toContain(gone.subject)
    } finally {
      spy.mockRestore()
    }
  })

  it('does nothing in app mode', async () => {
    const u = await unitWithGroup()
    const gone = await seedKernelPerson(customerId)
    await endKernelMembership(customerId, await seedKernelMembership(customerId, u, gone))
    const f = recording()
    const kc = { getGroupMembers: vi.fn(async () => [{ id: gone.subject }]) }
    await provisionDuePending(f.adapters, kc as never)
    expect(f.removed).toEqual([])
    expect(kc.getGroupMembers).not.toHaveBeenCalled()
  })
})
