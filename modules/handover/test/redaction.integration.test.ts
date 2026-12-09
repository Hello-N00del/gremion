// modules/handover/test/redaction.integration.test.ts
//
// Redaction of one snapshot field: the value and its salt go, the commitment and the content hash stay, a
// redaction row says who and why, a repeat adds nothing, and the snapshot still verifies.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { verifySnapshot } from '../src/logic/snapshot.ts'
import { expectRefusal, frozenEvent, startLeaf, storedSnapshot, type EventLeaf } from './support/event-leaf.ts'

let l: EventLeaf

beforeAll(async () => {
  l = await startLeaf()
}, 90_000)

afterAll(async () => {
  await l?.stop()
}, 60_000)

async function pathOf(snapshotId: string, value: string): Promise<string> {
  const { values } = await storedSnapshot(l, snapshotId)
  const hit = values.find((v) => v.value === value)
  if (!hit) throw new Error(`no snapshot value ${value}`)
  return hit.path
}

describe('redaction', () => {
  it('keeps the content hash, writes one redaction row, and the snapshot still verifies', async () => {
    const { snapshotId, contentHash } = await frozenEvent(l)
    const path = await pathOf(snapshotId, 'Frau Muster, Raum 12')
    const before = await storedSnapshot(l, snapshotId)

    const r = await l.call('POST', `/snapshots/${snapshotId}/redactions`, { path, reason: 'erasure_request' }, 'actor-dpo')
    expect(r.status).toBe(200)
    expect(r.body.data).toMatchObject({ path, redacted: true })

    const after = await storedSnapshot(l, snapshotId)
    expect(after.snap.content_hash).toBe(contentHash)
    expect(after.snap.payload).toEqual(before.snap.payload)
    expect(after.values.find((v) => v.path === path)).toEqual({ path, value: null, salt: null })
    expect(after.values.filter((v) => v.value !== null)).toHaveLength(before.values.length - 1)
    expect(after.redactions).toEqual([{ path, reason: 'erasure_request', actor: 'actor-dpo' }])
    expect(verifySnapshot(after.snap.payload, after.values, after.redactions.map((x) => x.path), after.snap.content_hash)).toEqual({ ok: true, badPaths: [] })
  })

  it('is idempotent per path: a repeat writes no second redaction row, another path adds one', async () => {
    const { snapshotId } = await frozenEvent(l)
    const p1 = await pathOf(snapshotId, 'Frau Muster, Raum 12')
    const p2 = await pathOf(snapshotId, 'Referent Finanzen')
    for (let i = 0; i < 3; i++) expect((await l.call('POST', `/snapshots/${snapshotId}/redactions`, { path: p1, reason: 'erasure_request' }, 'actor-dpo')).status).toBe(200)
    expect((await storedSnapshot(l, snapshotId)).redactions).toHaveLength(1)
    expect((await l.call('POST', `/snapshots/${snapshotId}/redactions`, { path: p2, reason: 'rectification' }, 'actor-dpo')).status).toBe(200)
    expect((await storedSnapshot(l, snapshotId)).redactions.map((x) => x.reason).sort()).toEqual(['erasure_request', 'rectification'])
  })

  it('works on a finalized snapshot and shows null at the path in the document, with the redaction listed', async () => {
    const { view, snapshotId } = await frozenEvent(l)
    await l.call('POST', `/events/${view.id}/finalize`, { auditLogId: 5, auditRowHash: 'c'.repeat(64) })
    const path = await pathOf(snapshotId, 'Frau Muster, Raum 12')
    expect((await l.call('POST', `/snapshots/${snapshotId}/redactions`, { path, reason: 'erasure_request' }, 'actor-dpo')).status).toBe(200)
    const read = await l.call('GET', `/snapshots/${snapshotId}`)
    expect(read.body.data.document.sections[0].body).toBeNull()
    expect(read.body.data.redactions).toEqual([expect.objectContaining({ path, reason: 'erasure_request', actor: 'actor-dpo' })])
    expect(read.body.data.verification).toEqual({ ok: true, badPaths: [] })
    expect(read.body.data.auditLogId).toBe('5')
  })

  it('refuses an unknown path (404), a reason outside the closed set (422), a missing actor (400), a bad snapshot id (404)', async () => {
    const { snapshotId } = await frozenEvent(l)
    const path = await pathOf(snapshotId, 'Frau Muster, Raum 12')
    expectRefusal(await l.call('POST', `/snapshots/${snapshotId}/redactions`, { path: '/nope/0', reason: 'erasure_request' }, 'a'), 404, 'value_not_found')
    const free = await l.call('POST', `/snapshots/${snapshotId}/redactions`, { path, reason: 'Frau Muster wollte es so' }, 'a')
    expect(free.status).toBe(422)
    expect(free.body.error).toBe('invalid_reason')
    const noActor = await l.call('POST', `/snapshots/${snapshotId}/redactions`, { path, reason: 'erasure_request' }, null)
    expect(noActor.status).toBe(400)
    expectRefusal(await l.call('POST', '/snapshots/not-a-uuid/redactions', { path, reason: 'erasure_request' }, 'a'), 404, 'snapshot_not_found')
    expect((await storedSnapshot(l, snapshotId)).redactions).toHaveLength(0)
  })

  it('the redaction log and the reason can never name a person: the reason is a code, never free text', async () => {
    const { snapshotId } = await frozenEvent(l)
    const path = await pathOf(snapshotId, 'Frau Muster, Raum 12')
    expect((await l.call('POST', `/snapshots/${snapshotId}/redactions`, { path, reason: 'erasure_request' }, 'actor-dpo')).status).toBe(200)
    const rows = await l.app<{ reason: string }[]>`SELECT reason FROM handover_snapshot_redaction WHERE snapshot_id = ${snapshotId}`
    expect(rows).toEqual([{ reason: 'erasure_request' }])
  })
})
