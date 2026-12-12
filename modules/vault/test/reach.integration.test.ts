// modules/vault/test/reach.integration.test.ts
//
// Reach and holding, computed in the leaf from the key tree it stores (vault_unit.parent_unit_id,
// written once at creation) and the scope the app sends with every call (the actor and the units the
// actor is a direct member of). The leaf keeps no copy of the kernel tree. Fixtures are raw SQL.
//
//   reachOf          'member' when the unit is in scope.units, 'ancestor' when a stored ancestor of it is,
//                    null otherwise (a 404 in every route). A unit without a row is judged by scope.chain.
//   isHolder         { own, above } from ACTIVE member wraps only, and only for units in scope.units.
//   openedAsCouncil  an ancestor_open row of this actor for this unit from the last 60 minutes.
//   holderProofOk    SHA-256 of the proof equals the stored proof_hash of that version.
//   appendLog        one log row; refuses a detail that repeats the actor or the subject.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { appendLog } from '../src/store/append-log.ts'
import { checkChain, holderProofOk, isHolder, openedAsCouncil, reachOf } from '../src/store/reach.ts'
import type { Scope } from '../src/store/index.ts'
import { APP_ROLE, connectAdmin, connectScratchDb, dropScratchDb, OWNER_ROLE, provisionLikeLifecycle, type ScratchSql } from './support/scratch-pg.ts'
import {
  ALICE,
  BOB,
  CAROL,
  COMMITTEE,
  COMMITTEE_B,
  COUNCIL,
  DAVE,
  filler,
  proofOf,
  seedLog,
  seedMember,
  seedTree,
  seedVersion,
  seedWrap,
  SUBGROUP,
  truncateAll,
  uuidN,
} from './support/seed.ts'

const DB = 'vault_test_reach'
/** A unit that has no key yet. */
const FRESH = uuidN(9)

let admin: ScratchSql
let owner: ScratchSql
let app: ScratchSql

const scope = (actor: string, units: string[], chain: string[] | null = null): Scope => ({ actor, units, chain })

beforeAll(async () => {
  admin = connectAdmin()
  await provisionLikeLifecycle(admin, DB)
  owner = connectScratchDb(DB, { max: 2, role: OWNER_ROLE })
  app = connectScratchDb(DB, { max: 4, role: APP_ROLE })
}, 60_000)

afterAll(async () => {
  await app?.end({ timeout: 5 })
  await owner?.end({ timeout: 5 })
  if (admin) {
    await dropScratchDb(admin, DB)
    await admin.end({ timeout: 5 })
  }
}, 60_000)

beforeEach(async () => {
  await truncateAll(owner)
  await seedTree(owner)
})

describe('reachOf', () => {
  it('is member for a unit in scope.units', async () => {
    expect(await reachOf(app, scope(ALICE, [COMMITTEE]), COMMITTEE)).toBe('member')
  })

  it('is ancestor for a member of a stored ancestor, through the stored parents (a grandchild too)', async () => {
    expect(await reachOf(app, scope(ALICE, [COUNCIL]), COMMITTEE)).toBe('ancestor')
    expect(await reachOf(app, scope(ALICE, [COUNCIL]), SUBGROUP)).toBe('ancestor')
    expect(await reachOf(app, scope(ALICE, [COMMITTEE]), SUBGROUP)).toBe('ancestor')
  })

  it('is member, not ancestor, when the actor is in both the unit and an ancestor', async () => {
    expect(await reachOf(app, scope(ALICE, [COUNCIL, COMMITTEE]), COMMITTEE)).toBe('member')
  })

  it('is null for a member of a child (a child member is not an ancestor), a sibling, a stranger and nobody', async () => {
    expect(await reachOf(app, scope(ALICE, [SUBGROUP]), COMMITTEE)).toBeNull()
    expect(await reachOf(app, scope(ALICE, [SUBGROUP]), COUNCIL)).toBeNull()
    expect(await reachOf(app, scope(ALICE, [COMMITTEE_B]), COMMITTEE)).toBeNull()
    expect(await reachOf(app, scope(ALICE, [uuidN(0x77)]), COMMITTEE)).toBeNull()
    // the it-admin case: no unit in the scope, so nothing is in reach
    expect(await reachOf(app, scope(ALICE, []), COUNCIL)).toBeNull()
  })

  it('judges a unit without a row by scope.chain', async () => {
    const chain = [FRESH, COMMITTEE, COUNCIL]
    expect(await reachOf(app, scope(ALICE, [FRESH], chain), FRESH)).toBe('member')
    expect(await reachOf(app, scope(ALICE, [COUNCIL], chain), FRESH)).toBe('ancestor')
    expect(await reachOf(app, scope(ALICE, [COMMITTEE], chain), FRESH)).toBe('ancestor')
    expect(await reachOf(app, scope(ALICE, [COMMITTEE_B], chain), FRESH)).toBeNull()
    // without a chain only membership counts
    expect(await reachOf(app, scope(ALICE, [FRESH]), FRESH)).toBe('member')
    expect(await reachOf(app, scope(ALICE, [COUNCIL]), FRESH)).toBeNull()
  })

  it('ignores the chain for a keyed unit: a later kernel parent changes nothing the leaf grants', async () => {
    // the app now says SUBGROUP sits under COMMITTEE_B; the leaf keeps the parent it stored
    const moved = [SUBGROUP, COMMITTEE_B, COUNCIL]
    expect(await reachOf(app, scope(ALICE, [COMMITTEE_B], moved), SUBGROUP)).toBeNull()
    expect(await reachOf(app, scope(ALICE, [COMMITTEE], moved), SUBGROUP)).toBe('ancestor')
    expect(await reachOf(app, scope(ALICE, [COUNCIL], moved), SUBGROUP)).toBe('ancestor')
  })

  it('is null for a value that is not a uuid (a 404, never a database error)', async () => {
    expect(await reachOf(app, scope(ALICE, [COUNCIL]), 'not-a-uuid')).toBeNull()
    expect(await reachOf(app, scope(ALICE, [COUNCIL]), '')).toBeNull()
  })
})

describe('checkChain', () => {
  it('accepts a chain that agrees with every stored parent and names the parent of the head', async () => {
    expect(await checkChain(app, [SUBGROUP, COMMITTEE, COUNCIL])).toEqual({ ok: true, parentId: COMMITTEE })
    expect(await checkChain(app, [FRESH, COMMITTEE, COUNCIL])).toEqual({ ok: true, parentId: COMMITTEE })
    expect(await checkChain(app, [COUNCIL])).toEqual({ ok: true, parentId: null })
  })

  it('refuses a chain that names another parent than the stored one with chain_mismatch', async () => {
    expect(await checkChain(app, [SUBGROUP, COMMITTEE_B, COUNCIL])).toEqual({ ok: false, error: 'chain_mismatch' })
    // a keyed ancestor in the middle whose stored parent is another one
    expect(await checkChain(app, [FRESH, COMMITTEE, COMMITTEE_B])).toEqual({ ok: false, error: 'chain_mismatch' })
    // a keyed root claimed to have a parent, and a keyed non-root claimed to be a root
    expect(await checkChain(app, [COUNCIL, COMMITTEE])).toEqual({ ok: false, error: 'chain_mismatch' })
    expect(await checkChain(app, [COMMITTEE])).toEqual({ ok: false, error: 'chain_mismatch' })
  })
})

describe('isHolder', () => {
  it('own: an active wrap on the unit while the unit is in scope.units', async () => {
    await seedWrap(owner, COMMITTEE, ALICE)
    expect(await isHolder(app, scope(ALICE, [COMMITTEE]), COMMITTEE)).toEqual({ own: true, above: false })
  })

  it('above: an active wrap on a stored ancestor that is itself in scope.units', async () => {
    await seedWrap(owner, COUNCIL, ALICE)
    expect(await isHolder(app, scope(ALICE, [COUNCIL]), SUBGROUP)).toEqual({ own: false, above: true })
    expect(await isHolder(app, scope(ALICE, [COUNCIL, SUBGROUP]), SUBGROUP)).toEqual({ own: false, above: true })
  })

  it('a wrap of the unit and one above it count separately', async () => {
    await seedWrap(owner, COUNCIL, ALICE)
    await seedWrap(owner, COMMITTEE, ALICE)
    expect(await isHolder(app, scope(ALICE, [COUNCIL, COMMITTEE]), COMMITTEE)).toEqual({ own: true, above: true })
  })

  it('a person who left a lower unit but still has its wrap holds nothing there', async () => {
    await seedWrap(owner, COMMITTEE, ALICE)
    expect(await isHolder(app, scope(ALICE, []), COMMITTEE)).toEqual({ own: false, above: false })
    expect(await isHolder(app, scope(ALICE, [COUNCIL]), COMMITTEE)).toEqual({ own: false, above: false })
  })

  it('a person who left the council but still has a wrap on it holds nothing above', async () => {
    await seedWrap(owner, COUNCIL, ALICE)
    expect(await isHolder(app, scope(ALICE, [SUBGROUP]), SUBGROUP)).toEqual({ own: false, above: false })
    expect(await isHolder(app, scope(ALICE, []), COUNCIL)).toEqual({ own: false, above: false })
  })

  it('a revoked person holds nothing, whatever wrap rows are left', async () => {
    await seedWrap(owner, COUNCIL, ALICE, { member: 'revoked' })
    expect(await isHolder(app, scope(ALICE, [COUNCIL]), COUNCIL)).toEqual({ own: false, above: false })
    expect(await isHolder(app, scope(ALICE, [COUNCIL]), COMMITTEE)).toEqual({ own: false, above: false })
  })

  it('a roster member without a wrap holds nothing', async () => {
    await seedMember(owner, COMMITTEE, ALICE)
    expect(await isHolder(app, scope(ALICE, [COMMITTEE]), COMMITTEE)).toEqual({ own: false, above: false })
  })

  it('a wrap row without a member row is not an active wrap', async () => {
    await seedWrap(owner, COMMITTEE, ALICE, { member: false })
    expect(await isHolder(app, scope(ALICE, [COMMITTEE]), COMMITTEE)).toEqual({ own: false, above: false })
  })

  it("counts only the actor's own wraps", async () => {
    await seedWrap(owner, COMMITTEE, BOB)
    expect(await isHolder(app, scope(ALICE, [COMMITTEE]), COMMITTEE)).toEqual({ own: false, above: false })
  })

  it('counts an old-version wrap of an active member (the wraps of old versions stay after a rotation)', async () => {
    await owner`UPDATE vault_unit SET current_version = 2 WHERE unit_id = ${COMMITTEE}`
    await seedVersion(owner, COMMITTEE, 2)
    await seedWrap(owner, COMMITTEE, ALICE, { version: 1 })
    expect(await isHolder(app, scope(ALICE, [COMMITTEE]), COMMITTEE)).toEqual({ own: true, above: false })
  })

  it('judges the ancestors of a unit without a row by scope.chain', async () => {
    await seedWrap(owner, COMMITTEE, ALICE)
    expect(await isHolder(app, scope(ALICE, [COMMITTEE], [FRESH, COMMITTEE, COUNCIL]), FRESH)).toEqual({ own: false, above: true })
    expect(await isHolder(app, scope(ALICE, [COMMITTEE]), FRESH)).toEqual({ own: false, above: false })
  })

  it('is false, false for a value that is not a uuid', async () => {
    expect(await isHolder(app, scope(ALICE, [COUNCIL]), 'nope')).toEqual({ own: false, above: false })
  })
})

describe('openedAsCouncil', () => {
  it('is true for an ancestor_open row of this actor and unit from 59 minutes ago, false at 61', async () => {
    await seedLog(owner, ALICE, 'ancestor_open', { unitId: COMMITTEE, minutesAgo: 59 })
    expect(await openedAsCouncil(app, scope(ALICE, [COUNCIL]), COMMITTEE)).toBe(true)
    await truncateAll(owner)
    await seedTree(owner)
    await seedLog(owner, ALICE, 'ancestor_open', { unitId: COMMITTEE, minutesAgo: 61 })
    expect(await openedAsCouncil(app, scope(ALICE, [COUNCIL]), COMMITTEE)).toBe(false)
  })

  it('is false for another actor, another unit and another kind of row', async () => {
    await seedLog(owner, ALICE, 'ancestor_open', { unitId: COMMITTEE, minutesAgo: 5 })
    await seedLog(owner, BOB, 'reveal', { unitId: COMMITTEE_B, minutesAgo: 5 })
    expect(await openedAsCouncil(app, scope(BOB, [COUNCIL]), COMMITTEE)).toBe(false)
    expect(await openedAsCouncil(app, scope(ALICE, [COUNCIL]), COMMITTEE_B)).toBe(false)
    expect(await openedAsCouncil(app, scope(BOB, [COUNCIL]), COMMITTEE_B)).toBe(false)
    expect(await openedAsCouncil(app, scope(ALICE, [COUNCIL]), COMMITTEE)).toBe(true)
  })

  it('is false for a value that is not a uuid', async () => {
    expect(await openedAsCouncil(app, scope(ALICE, [COUNCIL]), 'nope')).toBe(false)
  })
})

describe('holderProofOk', () => {
  it('is true only for the proof whose SHA-256 is the stored proof_hash of that version', async () => {
    await seedVersion(owner, COMMITTEE, 2)
    expect(await holderProofOk(app, COMMITTEE, 1, proofOf(COMMITTEE, 1))).toBe(true)
    expect(await holderProofOk(app, COMMITTEE, 2, proofOf(COMMITTEE, 2))).toBe(true)
    // the proof of another version, another unit, a filler, a short proof
    expect(await holderProofOk(app, COMMITTEE, 2, proofOf(COMMITTEE, 1))).toBe(false)
    expect(await holderProofOk(app, COMMITTEE, 1, proofOf(COMMITTEE_B, 1))).toBe(false)
    expect(await holderProofOk(app, COMMITTEE, 1, filler(32, 0))).toBe(false)
    expect(await holderProofOk(app, COMMITTEE, 1, proofOf(COMMITTEE, 1).subarray(0, 31))).toBe(false)
  })

  it('is false for a version or a unit that has no row', async () => {
    expect(await holderProofOk(app, COMMITTEE, 7, proofOf(COMMITTEE, 7))).toBe(false)
    expect(await holderProofOk(app, FRESH, 1, proofOf(FRESH, 1))).toBe(false)
    expect(await holderProofOk(app, 'nope', 1, proofOf(COMMITTEE, 1))).toBe(false)
  })
})

describe('appendLog', () => {
  it('writes one row with the actor, kind, unit, subject, entry and detail', async () => {
    const entryId = uuidN(0xe10)
    await appendLog(app, { actor: ALICE, kind: 'grant', unitId: COMMITTEE, subject: BOB, entryId, detail: { version: 1, keyId: 'ab12', ids: [entryId] } })
    const rows = await owner<{ actor: string; kind: string; unit_id: string; subject: string; entry_id: string; detail: Record<string, unknown> }[]>`
      SELECT actor, kind, unit_id, subject, entry_id, detail FROM vault_log`
    expect(rows).toEqual([{ actor: ALICE, kind: 'grant', unit_id: COMMITTEE, subject: BOB, entry_id: entryId, detail: { version: 1, keyId: 'ab12', ids: [entryId] } }])
  })

  it('works inside a transaction and rolls back with it', async () => {
    await expect(
      app.begin(async (tx) => {
        await appendLog(tx, { actor: ALICE, kind: 'reveal', unitId: COMMITTEE })
        throw new Error('forced failure after the log insert')
      }),
    ).rejects.toThrow(/forced failure/)
    const [r] = await owner<{ n: number }[]>`SELECT count(*)::int AS n FROM vault_log`
    expect(r!.n).toBe(0)
  })

  it('refuses a detail that repeats the actor or the subject, at any depth', async () => {
    const bad = [
      { who: ALICE },
      { nested: { deeper: [{ by: ALICE }] } },
      { list: ['x', BOB] },
      { [ALICE]: 1 },
    ]
    for (const detail of bad) {
      await expect(appendLog(app, { actor: ALICE, kind: 'grant', unitId: COMMITTEE, subject: BOB, detail }), JSON.stringify(detail)).rejects.toThrow(/detail/)
    }
    const [r] = await owner<{ n: number }[]>`SELECT count(*)::int AS n FROM vault_log`
    expect(r!.n).toBe(0)
    // another person's id is not this row's actor or subject, and a plain count or id is fine
    await appendLog(app, { actor: ALICE, kind: 'revoke', unitId: COMMITTEE, subject: BOB, detail: { count: 2, version: 3, unit: COMMITTEE } })
  })

  it('refuses a kind that is not in the list, and a person id in detail even when only the case differs', async () => {
    await expect(appendLog(app, { actor: ALICE, kind: 'made_up' as never })).rejects.toThrow(/kind/)
    await expect(appendLog(app, { actor: CAROL, kind: 'grant', subject: DAVE, detail: { x: DAVE.toUpperCase() } })).rejects.toThrow(/detail/)
  })
})
