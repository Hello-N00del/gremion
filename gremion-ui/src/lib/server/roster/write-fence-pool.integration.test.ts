// A roster write inside a caller's own transaction uses that one connection for the flag and the lookups: it finishes on a pool of one.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { resetRolloutCacheForTest } from '../rollout'
import { addOrgUnitMember, listOrgUnitMembers, removeOrgUnitMember, type AddOrgUnitMemberData } from '../governance/org-units-db'
import type { PgTransaction } from '../db/tx'
import { legacy } from './testing/backfill-world'
import { withOneConnection, within } from './testing/one-connection'
import { startPortWorld, type PortWorld } from './testing/port-world'

let w: PortWorld
afterEach(async () => {
  await w.close()
  await getDb()`DELETE FROM rollout_flag`
})

const member = (unit: string, sub: string, o: Partial<AddOrgUnitMemberData> = {}): AddOrgUnitMemberData => ({ orgUnitId: unit, userKeycloakId: sub, membershipType: 'unelected', termStart: null, termEnd: null, ...o })
const inTx = <T>(fn: (tx: PgTransaction) => Promise<T>): Promise<T> => getDb().begin((tx) => within(fn(tx as unknown as PgTransaction))) as Promise<T>

describe('app mode, a pool of one connection', () => {
  beforeEach(async () => {
    w = await startPortWorld({ flag: 'app' })
  }, 120_000)

  it('a placement and a removal on the caller\'s transaction finish with a cold flag cache', { timeout: 30_000 }, async () => {
    const unit = await legacy.unit({ name: 'Finanzen' })
    const sub = w.account()
    await withOneConnection(async () => {
      resetRolloutCacheForTest()
      await inTx((tx) => addOrgUnitMember(tx, member(unit, sub)))
      resetRolloutCacheForTest()
      expect((await listOrgUnitMembers(unit)).map((m) => m.user_keycloak_id)).toEqual([sub])
      resetRolloutCacheForTest()
      await inTx((tx) => removeOrgUnitMember(tx, unit, sub))
      expect(await listOrgUnitMembers(unit)).toEqual([])
    })
  })
})

describe('kernel mode, a pool of one connection', () => {
  beforeEach(async () => {
    w = await startPortWorld()
  }, 120_000)

  it('the lookups of a write on the caller\'s transaction run on it; the follow-ups do not hold the write back', { timeout: 30_000 }, async () => {
    const admin = w.account()
    const unit = await w.unit()
    const sub = w.account()
    await withOneConnection(async () => {
      resetRolloutCacheForTest()
      const row = await w.as(admin, () => inTx((tx) => addOrgUnitMember(tx, member(unit.appUnitId, sub, { voting: true }))))
      expect(row).toMatchObject({ user_keycloak_id: sub, voting: true })
      resetRolloutCacheForTest()
      await w.as(admin, () => inTx((tx) => removeOrgUnitMember(tx, unit.appUnitId, sub)))
      expect(w.kernel.calls.map((c) => c.op)).toEqual(['ensurePerson', 'startMembership', 'endMembership'])
      // the realm role of the placed person follows once the connection is free again
      for (let i = 0; i < 100 && !w.realm.held.get(sub)?.has('member'); i++) await new Promise((r) => setTimeout(r, 20))
      expect(w.realm.held.get(sub)?.has('member')).toBe(true)
    })
  })
})
