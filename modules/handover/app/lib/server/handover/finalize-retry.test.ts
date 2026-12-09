// @vitest-environment node
// The finish of a handover spans two databases (the leaf and the kernel's audit chain) that cannot share a
// transaction, so the order is fixed and every step is safe to repeat: freeze, then the audit entry, then
// finalize. Here a stand-in leaf and a stand-in audit trail with the same find-or-insert rule as
// appendAuditOnce take injected failures at every seam. The audit statement itself is proven on a real
// database in gremion-ui/src/lib/server/audit-db.once.integration.test.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventsServiceError, type EventView } from './backend/events-client'
import { HandoverServiceError } from './backend/http'

const h = vi.hoisted(() => ({
  audit: [] as { id: number; rowHash: string; field: string; newValue: string }[],
  auditCalls: [] as { entry: Record<string, unknown>; lockKey: string }[],
  auditFailure: null as Error | null,
  queue: Promise.resolve() as Promise<unknown>,
}))

vi.mock('$lib/server/audit-db', () => ({
  // the same rule as the real one: callers of one lock key run one after the other, and the second finds the first's row
  appendAuditOnce: (entry: { userId: string; field: string; oldValue: string | null; newValue: string }, lockKey: string) => {
    const run = async () => {
      h.auditCalls.push({ entry, lockKey })
      if (h.auditFailure) throw h.auditFailure
      await Promise.resolve()
      let row = h.audit.find((r) => r.field === entry.field && r.newValue === entry.newValue)
      if (!row) {
        row = { id: h.audit.length + 1, rowHash: `hash-${h.audit.length + 1}`.padEnd(64, '0'), field: entry.field, newValue: entry.newValue }
        h.audit.push(row)
      }
      return { id: row.id, rowHash: row.rowHash }
    }
    const next = h.queue.then(run, run)
    h.queue = next.catch(() => undefined)
    return next
  },
}))

import { createFinisher } from './finish'

const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
const USER = { id: 'alice', roles: ['member'] }

interface LeafState {
  state: 'HANDOFF' | 'SIGNED'
  frozen: boolean
  anchor: { auditLogId: string; auditRowHash: string } | null
  freezeFailure: Error | null
  finalizeFailures: Error[]
  freezes: number
  finalizes: number
}

function fakeLeaf() {
  const s: LeafState = { state: 'HANDOFF', frozen: false, anchor: null, freezeFailure: null, finalizeFailures: [], freezes: 0, finalizes: 0 }
  const view = (): EventView =>
    ({ id: EVENT, state: s.state, frozen: s.frozen, snapshotPending: s.frozen && s.state !== 'SIGNED', snapshotId: s.frozen ? 'snap-1' : null }) as EventView
  const events = {
    async freeze() {
      s.freezes += 1
      if (s.freezeFailure) throw s.freezeFailure
      s.frozen = true
      return { snapshotId: 'snap-1', contentHash: 'content-hash-1' }
    },
    async finalize(_actor: string, _eventId: string, anchor: { auditLogId: number | string; auditRowHash: string }) {
      s.finalizes += 1
      const failure = s.finalizeFailures.shift()
      if (failure) throw failure
      const next = { auditLogId: String(anchor.auditLogId), auditRowHash: anchor.auditRowHash }
      if (s.anchor && (s.anchor.auditLogId !== next.auditLogId || s.anchor.auditRowHash !== next.auditRowHash)) throw new HandoverServiceError(409, 'audit_mismatch')
      s.anchor = next
      s.state = 'SIGNED'
      return view()
    },
  }
  return { s, view, events }
}

beforeEach(() => {
  h.audit = []
  h.auditCalls = []
  h.auditFailure = null
  h.queue = Promise.resolve()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

describe('finishEvent: freeze, audit entry, finalize', () => {
  it('writes the entry the design names between the two halves, and finalizes with its id and hash', async () => {
    const { s, events } = fakeLeaf()
    const view = await createFinisher({ events: events as never }).finishEvent(USER, EVENT)
    expect(view.state).toBe('SIGNED')
    expect(h.auditCalls).toEqual([
      { entry: { userId: 'alice', field: 'handover.signed', oldValue: null, newValue: `${EVENT}:content-hash-1` }, lockKey: EVENT },
    ])
    expect(s.anchor).toEqual({ auditLogId: String(h.audit[0]!.id), auditRowHash: h.audit[0]!.rowHash })
  })

  it('an audit write that fails after the freeze is a 502 audit_pending; the event stays in HANDOFF with the snapshot pending', async () => {
    const { s, view, events } = fakeLeaf()
    const finisher = createFinisher({ events: events as never })
    h.auditFailure = new Error('connection terminated')
    const err = await finisher.finishEvent(USER, EVENT).catch((e) => e)
    expect(err).toBeInstanceOf(EventsServiceError)
    expect({ status: err.status, code: err.code }).toEqual({ status: 502, code: 'audit_pending' })
    expect(view()).toMatchObject({ state: 'HANDOFF', frozen: true, snapshotPending: true })
    expect(h.audit).toHaveLength(0)
    expect(s.finalizes).toBe(0)

    h.auditFailure = null
    const done = await finisher.finishEvent(USER, EVENT)
    expect(done).toMatchObject({ state: 'SIGNED', snapshotPending: false })
    expect(h.audit).toHaveLength(1)
  })

  it('a crash after the audit write but before finalize: the next call gets the same id and hash and finalizes', async () => {
    const { s, events } = fakeLeaf()
    const finisher = createFinisher({ events: events as never })
    s.finalizeFailures = [new TypeError('fetch failed')]
    await expect(finisher.finishEvent(USER, EVENT)).rejects.toThrow('fetch failed')
    expect(h.audit).toHaveLength(1)
    const written = { ...h.audit[0]! }
    expect(s.state).toBe('HANDOFF')

    const view = await finisher.finishEvent(USER, EVENT)
    expect(view.state).toBe('SIGNED')
    expect(h.audit).toHaveLength(1)
    expect(s.anchor).toEqual({ auditLogId: String(written.id), auditRowHash: written.rowHash })
  })

  it('two concurrent finishes end in one audit row and one SIGNED state', async () => {
    const { s, events } = fakeLeaf()
    const finisher = createFinisher({ events: events as never })
    const [a, b] = await Promise.all([finisher.finishEvent(USER, EVENT), finisher.finishEvent({ id: 'bob', roles: [] }, EVENT)])
    expect([a.state, b.state]).toEqual(['SIGNED', 'SIGNED'])
    expect(h.audit).toHaveLength(1)
    expect(s.anchor?.auditLogId).toBe('1')
  })

  it('a call after the event is SIGNED changes nothing', async () => {
    const { events } = fakeLeaf()
    const finisher = createFinisher({ events: events as never })
    await finisher.finishEvent(USER, EVENT)
    const again = await finisher.finishEvent(USER, EVENT)
    expect(again.state).toBe('SIGNED')
    expect(h.audit).toHaveLength(1)
  })

  it('audit_mismatch is surfaced as it is, never swallowed or retried', async () => {
    const { s, events } = fakeLeaf()
    const mismatch = new HandoverServiceError(409, 'audit_mismatch')
    s.finalizeFailures = [mismatch]
    await expect(createFinisher({ events: events as never }).finishEvent(USER, EVENT)).rejects.toBe(mismatch)
    expect(s.finalizes).toBe(1)
  })

  it('a refused freeze (the gate or the signing floor is not met) writes no audit entry and passes the leaf refusal on', async () => {
    const { s, events } = fakeLeaf()
    const refusal = new HandoverServiceError(422, 'gate_open', { blocking: ['x'] })
    s.freezeFailure = refusal
    await expect(createFinisher({ events: events as never }).finishEvent(USER, EVENT)).rejects.toBe(refusal)
    expect(h.auditCalls).toHaveLength(0)
  })
})
