// @vitest-environment node
// The turnover proposals: which offices are about to change hands. The table pins the edge cases a real
// install meets (Review Focus 2): null dates (nullable since the kernel's 0010), two holders of one shared
// office, the same person on both sides, a successor who is not created yet (the outgoing assignment is deleted
// on archive, so a missing successor is the normal case), an assignment that ended already.
import { describe, expect, it } from 'vitest'
import type { EventSummary } from './backend/events-client'
import type { TrackView } from './backend/tracks-client'
import { createProposer, type Proposal } from './proposal'
import type { RoleAssignmentRow, UnitMemberRow } from './kernel-reads'

const NOW = new Date('2027-03-01T08:00:00.000Z')
const T1 = '0192f0c4-0000-7000-8000-0000000000a1'
const T2 = '0192f0c4-0000-7000-8000-0000000000a2'
const UNIT = '0192f0c4-1111-7000-8000-00000000000a'
const ROLE = '0192f0c4-2222-7000-8000-00000000000a'

const NAMES: Record<string, string> = { alice: 'Alice Example', bob: 'Bob Example', carla: 'Carla Example' }

const track = (over: Partial<TrackView> = {}): TrackView =>
  ({
    id: T1,
    name: 'Finanzreferat',
    archivedAt: null,
    proposalWindowDays: 60,
    bindings: [{ id: 'b1', kind: 'role', roleId: ROLE, orgUnitId: null, resolvedOrgUnitId: UNIT }],
    modules: [],
    ...over,
  }) as TrackView

const assignment = (id: string, userId: string, startDate: string | null, endDate: string | null, roleId = ROLE): RoleAssignmentRow => ({ id, roleId, userId, startDate, endDate })
const event = (over: Partial<EventSummary> = {}): EventSummary =>
  ({ id: 'e1', trackId: T1, state: 'PREPARING', outgoingUserId: 'alice', incomingUserId: null, termEnd: null, frozen: false, snapshotId: null, createdAt: '', signedAt: null, ...over }) as EventSummary

function run(o: { tracks?: TrackView[]; assignments?: RoleAssignmentRow[]; members?: UnitMemberRow[]; events?: EventSummary[]; windowDays?: number } = {}): Promise<Proposal[]> {
  const proposer = createProposer({
    tracks: { list: async () => o.tracks ?? [track()] },
    // like the leaf: the newest 500 that match the filter
    events: { list: async (_actor, filter) => (o.events ?? []).filter((e) => filter?.trackId === undefined || e.trackId === filter.trackId).slice(0, 500) },
    kernel: {
      roleAssignments: async (roleIds) => (o.assignments ?? []).filter((a) => roleIds.includes(a.roleId)),
      unitMembers: async (unitIds) => (o.members ?? []).filter((m) => unitIds.includes(m.orgUnitId)),
      displayNames: async (ids) => new Map(ids.map((id) => [id, NAMES[id] ?? id])),
    },
  })
  return proposer.proposeTurnovers({ now: NOW, ...(o.windowDays === undefined ? {} : { windowDays: o.windowDays }) })
}

describe('proposeTurnovers, role-bound track (now = 2027-03-01)', () => {
  it('(a) an assignment with no end date proposes nothing, and does not throw', async () => {
    expect(await run({ assignments: [assignment('x1', 'alice', '2026-04-01', null)] })).toEqual([])
    expect(await run({ assignments: [assignment('x1', 'alice', null, null)] })).toEqual([])
  })

  it('(b) an end in 30 days with a successor who starts in 31 days: the successor is the incoming person', async () => {
    const out = await run({ assignments: [assignment('x1', 'alice', '2026-04-01', '2027-03-31'), assignment('x2', 'bob', '2027-04-01', '2028-03-31')] })
    expect(out).toEqual([
      { trackId: T1, roleId: ROLE, unitId: UNIT, outgoing: { userId: 'alice', displayName: 'Alice Example' }, incoming: { userId: 'bob', displayName: 'Bob Example' }, termEnd: '2027-03-31' },
    ])
  })

  it('(c) no successor yet: incoming is null (the normal case)', async () => {
    const out = await run({ assignments: [assignment('x1', 'alice', '2026-04-01', '2027-03-31')] })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ outgoing: { userId: 'alice' }, incoming: null, termEnd: '2027-03-31' })
  })

  it('(d) the same person on both sides: the incoming person is dropped', async () => {
    const out = await run({ assignments: [assignment('x1', 'alice', '2026-04-01', '2027-03-31'), assignment('x2', 'alice', '2027-04-01', '2028-03-31')] })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ outgoing: { userId: 'alice' }, incoming: null })
  })

  it('(e) two holders of one office: one proposal each, by end date', async () => {
    const out = await run({ assignments: [assignment('x1', 'alice', '2026-04-01', '2027-04-15'), assignment('x2', 'bob', '2026-04-01', '2027-03-20')] })
    expect(out.map((p) => [p.outgoing.userId, p.termEnd, p.incoming])).toEqual([
      ['bob', '2027-03-20', null],
      ['alice', '2027-04-15', null],
    ])
  })

  it('(f) an end date of yesterday with no event is still proposed: a late handover', async () => {
    const out = await run({ assignments: [assignment('x1', 'alice', '2025-04-01', '2027-02-28')] })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ outgoing: { userId: 'alice' }, termEnd: '2027-02-28' })
  })

  it('(g) an open event for the same track and outgoing person: not proposed again; a signed one of the same term too', async () => {
    const assignments = [assignment('x1', 'alice', '2026-04-01', '2027-03-31')]
    expect(await run({ assignments, events: [event({ state: 'PREPARING' })] })).toEqual([])
    expect(await run({ assignments, events: [event({ state: 'HANDOFF' })] })).toEqual([])
    expect(await run({ assignments, events: [event({ state: 'SIGNED', termEnd: '2027-03-31' })] })).toEqual([])
    // an event of another person, another track, or a signed one of an earlier term does not hide it
    expect(await run({ assignments, events: [event({ outgoingUserId: 'bob' }), event({ trackId: T2 }), event({ state: 'SIGNED', termEnd: '2025-03-31' })] })).toHaveLength(1)
  })

  it('(g2) an open event is found even when 500 newer events of other tracks fill the leaf list', async () => {
    const assignments = [assignment('x1', 'alice', '2026-04-01', '2027-03-31')]
    const newer = Array.from({ length: 500 }, (_, i) => event({ id: `n${i}`, trackId: T2, state: 'SIGNED', termEnd: '2026-01-01' }))
    const open = event({ id: 'old', state: 'PREPARING' })
    expect(await run({ tracks: [track(), track({ id: T2, bindings: [] })], assignments, events: [...newer, open] })).toEqual([])
  })

  it('(h) an end in 61 days with a window of 60 is not proposed yet; 60 days is', async () => {
    expect(await run({ assignments: [assignment('x1', 'alice', '2026-04-01', '2027-05-01')] })).toEqual([])
    expect(await run({ assignments: [assignment('x1', 'alice', '2026-04-01', '2027-04-30')] })).toHaveLength(1)
  })

  it('an explicit window overrides the one of the track; the track window is the default', async () => {
    const assignments = [assignment('x1', 'alice', '2026-04-01', '2027-05-01')]
    expect(await run({ assignments, windowDays: 61 })).toHaveLength(1)
    expect(await run({ assignments, tracks: [track({ proposalWindowDays: 90 })] })).toHaveLength(1)
  })

  it('today is the end date: proposed (on or after today)', async () => {
    expect(await run({ assignments: [assignment('x1', 'alice', '2026-04-01', '2027-03-01')] })).toHaveLength(1)
  })

  it('the successor is the earliest assignment of the same role that starts on or after the end; a null start is no successor', async () => {
    const out = await run({
      assignments: [
        assignment('x1', 'alice', '2026-04-01', '2027-03-31'),
        assignment('x2', 'carla', '2027-06-01', '2028-03-31'),
        assignment('x3', 'bob', '2027-03-31', '2028-03-31'),
        assignment('x4', 'bob', null, '2028-03-31'),
        assignment('x5', 'carla', '2027-03-30', '2028-03-31'),
      ],
    })
    expect(out.find((p) => p.outgoing.userId === 'alice')?.incoming).toEqual({ userId: 'bob', displayName: 'Bob Example' })
  })

  it('an assignment of another role of the kernel does not count', async () => {
    expect(await run({ assignments: [assignment('x1', 'alice', '2026-04-01', '2027-03-31', '0192f0c4-2222-7000-8000-0000000000ff')] })).toEqual([])
  })

  it('an archived track proposes nothing', async () => {
    expect(await run({ tracks: [track({ archivedAt: '2027-01-01T00:00:00.000Z' })], assignments: [assignment('x1', 'alice', '2026-04-01', '2027-03-31')] })).toEqual([])
  })

  it('a person without a name in the identity provider is proposed under their id', async () => {
    const out = await run({ assignments: [assignment('x1', 'dave', '2026-04-01', '2027-03-31')] })
    expect(out[0]!.outgoing).toEqual({ userId: 'dave', displayName: 'dave' })
  })

  it('one person who holds the role twice and ends twice in the window is proposed once per track', async () => {
    const out = await run({ assignments: [assignment('x1', 'alice', '2026-04-01', '2027-03-31'), assignment('x2', 'alice', '2025-04-01', '2027-03-15')] })
    expect(out).toHaveLength(1)
    expect(out[0]!.termEnd).toBe('2027-03-15')
  })
})

describe('proposeTurnovers, unit-bound track', () => {
  const unitTrack = track({ id: T2, bindings: [{ id: 'b2', kind: 'org_unit', roleId: null, orgUnitId: UNIT, resolvedOrgUnitId: UNIT }] })
  const member = (userId: string, termEnd: string | null): UnitMemberRow => ({ orgUnitId: UNIT, userId, termEnd })

  it('a member whose term ends in the window is proposed, with no incoming person and no role', async () => {
    const out = await run({ tracks: [unitTrack], members: [member('alice', '2027-03-31'), member('bob', '2027-09-30'), member('carla', null)] })
    expect(out).toEqual([{ trackId: T2, roleId: null, unitId: UNIT, outgoing: { userId: 'alice', displayName: 'Alice Example' }, incoming: null, termEnd: '2027-03-31' }])
  })

  it('an open event of that person on that track hides it', async () => {
    expect(await run({ tracks: [unitTrack], members: [member('alice', '2027-03-31')], events: [event({ trackId: T2 })] })).toEqual([])
  })

  it('a term that ended before today is not a proposal of a unit track', async () => {
    expect(await run({ tracks: [unitTrack], members: [member('alice', '2026-12-31')] })).toEqual([])
  })
})
