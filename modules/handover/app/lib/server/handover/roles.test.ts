// @vitest-environment node
// The role matrix of the handover event, cell by cell, and the event access every route goes through:
// 404 (never 403) for an event the person cannot see, identical to an id that does not exist; 403 only when
// the person can see the event but lacks the role.
import { describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from './backend/http'
import { EventsServiceError, type EventView } from './backend/events-client'
import { ROLE_MATRIX, createEventAccess, createTrackVisibility, mayDo, relationsOf, type EventAction, type Relation } from './roles'

const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
const OTHER_EVENT = '0192f0c4-0000-7000-8000-0000000000e2'
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const ALICE = { id: 'alice', roles: ['member'] } // outgoing
const BOB = { id: 'bob', roles: ['member'] } // incoming
const CARLA = { id: 'carla', roles: ['member'] } // witness
const DAN = { id: 'dan', roles: ['member'] } // sees the track through the unit only
const EVE = { id: 'eve', roles: ['member'] } // nothing to do with it
const ROOT = { id: 'root', roles: ['it-admin', 'member'] }

const view = (over: Partial<EventView> = {}): EventView =>
  ({
    id: EVENT,
    trackId: TRACK,
    state: 'PREPARING',
    outgoingUserId: 'alice',
    incomingUserId: 'bob',
    termEnd: '2027-03-31',
    signatories: [
      { id: 's1', partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example', capacity: null, stepUpAt: null, signedAt: null },
      { id: 's2', partyKind: 'incoming', userId: 'bob', displayName: 'Bob Example', capacity: null, stepUpAt: null, signedAt: null },
      { id: 's3', partyKind: 'witness', userId: 'carla', displayName: 'Carla Example', capacity: null, stepUpAt: null, signedAt: null },
    ],
    gaps: [],
    steps: [],
    contributions: [],
    questions: [],
    gate: { ok: true, items: [] },
    floor: { ok: false, missing: [] },
    frozen: false,
    snapshotPending: false,
    snapshotId: null,
    createdAt: '2027-03-01T10:00:00.000Z',
    signedAt: null,
    ...over,
  }) as EventView

function access(opts: { visibleTrackFor?: string[]; hidden?: string[] } = {}) {
  const get = vi.fn(async (_actor: string, id: string) => {
    if (id === EVENT) return view()
    throw new HandoverServiceError(404, 'event_not_found')
  })
  const trackVisible = vi.fn(async (user: { id: string }) => (opts.visibleTrackFor ?? ['dan']).includes(user.id))
  const adminOf = async (u: { roles: readonly string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: [] })
  return { get, trackVisible, svc: createEventAccess({ events: { get } as never, access: { visibleUnitIds: adminOf }, trackVisible }) }
}

const ACTIONS = Object.keys(ROLE_MATRIX) as EventAction[]
const allowed = (action: EventAction): Relation[] => [...ROLE_MATRIX[action]]

describe('the role matrix', () => {
  it('is one table: admin-only, outgoing-or-admin, incoming only, outgoing only, readers, signers', () => {
    expect(Object.fromEntries(ACTIONS.map((a) => [a, allowed(a)]))).toEqual({
      create: ['admin'],
      designate: ['admin'],
      removeIncoming: ['admin'],
      transition: ['admin', 'outgoing'],
      gap: ['admin', 'outgoing'],
      step: ['admin', 'outgoing'],
      refresh: ['admin', 'outgoing'],
      ask: ['incoming'],
      answer: ['outgoing'],
      read: ['admin', 'outgoing', 'incoming', 'signatory'],
      sign: ['signatory'],
      finish: ['admin', 'outgoing', 'signatory'],
    })
  })

  const cell = (who: { id: string; roles: string[] }, admin: boolean) => new Set(relationsOf(who.id, view(), admin))

  it.each([
    ['alice (outgoing)', ALICE, false, { create: false, designate: false, removeIncoming: false, transition: true, gap: true, step: true, refresh: true, ask: false, answer: true, read: true, sign: true, finish: true }],
    ['bob (incoming)', BOB, false, { create: false, designate: false, removeIncoming: false, transition: false, gap: false, step: false, refresh: false, ask: true, answer: false, read: true, sign: true, finish: true }],
    ['carla (witness)', CARLA, false, { create: false, designate: false, removeIncoming: false, transition: false, gap: false, step: false, refresh: false, ask: false, answer: false, read: true, sign: true, finish: true }],
    ['root (admin, no party)', ROOT, true, { create: true, designate: true, removeIncoming: true, transition: true, gap: true, step: true, refresh: true, ask: false, answer: false, read: true, sign: false, finish: true }],
    ['eve (nobody)', EVE, false, { create: false, designate: false, removeIncoming: false, transition: false, gap: false, step: false, refresh: false, ask: false, answer: false, read: false, sign: false, finish: false }],
  ])('%s', (_name, who, admin, expected) => {
    const relations = cell(who, admin)
    expect(Object.fromEntries(ACTIONS.map((a) => [a, mayDo(a, relations)]))).toEqual(expected)
  })

  it('the incoming person asks but does not answer; the outgoing person answers but does not ask', () => {
    expect([mayDo('ask', cell(BOB, false)), mayDo('answer', cell(BOB, false))]).toEqual([true, false])
    expect([mayDo('ask', cell(ALICE, false)), mayDo('answer', cell(ALICE, false))]).toEqual([false, true])
  })

  it('an admin who is also the outgoing person answers; an admin alone neither asks nor answers', () => {
    expect(mayDo('answer', cell(ALICE, true))).toBe(true)
    expect([mayDo('ask', cell(ROOT, true)), mayDo('answer', cell(ROOT, true))]).toEqual([false, false])
  })
})

describe('the access of an event', () => {
  it('a person who is a party sees the event without the track being asked', async () => {
    const { svc, trackVisible } = access()
    const seen = await svc.seeing(BOB, EVENT)
    expect(seen?.view.id).toBe(EVENT)
    expect(trackVisible).not.toHaveBeenCalled()
  })

  it('a person who sees the track (a member of its unit) reads, and may do nothing else', async () => {
    const { svc } = access()
    expect((await svc.authorize(DAN, EVENT, 'read')).view.id).toBe(EVENT)
    await expect(svc.authorize(DAN, EVENT, 'transition')).rejects.toMatchObject({ status: 403, code: 'forbidden' })
    await expect(svc.authorize(DAN, EVENT, 'ask')).rejects.toMatchObject({ status: 403, code: 'forbidden' })
  })

  it('an admin sees every event', async () => {
    const { svc } = access({ visibleTrackFor: [] })
    expect((await svc.authorize(ROOT, EVENT, 'read')).admin).toBe(true)
  })

  it('an event the person cannot see is 404 not_found, the same error as an id that does not exist, for every action', async () => {
    const { svc } = access()
    for (const action of ACTIONS.filter((a) => a !== 'create')) {
      const hidden = await svc.authorize(EVE, EVENT, action).catch((e) => e)
      const random = await svc.authorize(EVE, OTHER_EVENT, action).catch((e) => e)
      expect(hidden, action).toBeInstanceOf(EventsServiceError)
      expect({ status: hidden.status, code: hidden.code, details: hidden.details }, action).toEqual({ status: 404, code: 'not_found', details: {} })
      expect({ status: random.status, code: random.code, details: random.details }, action).toEqual({ status: 404, code: 'not_found', details: {} })
    }
  })

  it('an id that is no uuid is 404 and the leaf is not asked', async () => {
    const { svc, get } = access()
    for (const id of ['a/b', '..', 'not-a-uuid', '']) await expect(svc.authorize(ROOT, id, 'read')).rejects.toMatchObject({ status: 404, code: 'not_found' })
    expect(get).not.toHaveBeenCalled()
  })

  it('a leaf that is down is not read as "not found"', async () => {
    const down = new HandoverServiceError(503, 'tenant_unavailable')
    const svc = createEventAccess({
      events: { get: vi.fn().mockRejectedValue(down) } as never,
      access: { visibleUnitIds: async () => ({ admin: false, unitIds: [] }) },
      trackVisible: async () => false,
    })
    await expect(svc.authorize(ALICE, EVENT, 'read')).rejects.toBe(down)
  })

  it('a blocked leaf database (404 tenant_not_provisioned) is not "no such event" either: only event_not_found is', async () => {
    const blocked = new HandoverServiceError(404, 'tenant_not_provisioned')
    const svc = createEventAccess({
      events: { get: vi.fn().mockRejectedValue(blocked) } as never,
      access: { visibleUnitIds: async () => ({ admin: false, unitIds: [] }) },
      trackVisible: async () => false,
    })
    await expect(svc.authorize(ALICE, EVENT, 'read')).rejects.toBe(blocked)
  })

  it('create and designate need an admin, and there is no event to hide behind: 403', async () => {
    const { svc } = access()
    await expect(svc.requireAdmin(ALICE)).rejects.toMatchObject({ status: 403, code: 'forbidden' })
    await expect(svc.requireAdmin(ROOT)).resolves.toBeUndefined()
    await expect(svc.authorize(ALICE, EVENT, 'designate')).rejects.toMatchObject({ status: 403, code: 'forbidden' })
    await expect(svc.authorize(ROOT, EVENT, 'designate')).resolves.toMatchObject({ admin: true })
  })

  it('the outgoing person transitions, the incoming person does not (403: they can see the event)', async () => {
    const { svc } = access()
    await expect(svc.authorize(ALICE, EVENT, 'transition')).resolves.toBeDefined()
    await expect(svc.authorize(BOB, EVENT, 'transition')).rejects.toMatchObject({ status: 403, code: 'forbidden' })
  })
})

// The leaf makes a track visible to the designated signatories of ANY event of it, so that a signatory can open
// their own handover. Events are not tracks: a witness of event A must not read event B of the same track (Review
// Focus 4: a signatory sees only their events). Event visibility therefore asks the track's UNITS, with the
// install's own read of the track, never the leaf's per-person rule.
describe('which events the track makes visible', () => {
  const UNIT = '0192f0c4-1111-7000-8000-00000000000a'
  const OTHER_UNIT = '0192f0c4-1111-7000-8000-00000000000b'
  const track = (over: Record<string, unknown> = {}) => ({
    id: TRACK,
    archivedAt: null,
    bindings: [
      { id: 'b1', kind: 'role', roleId: 'r1', orgUnitId: null, resolvedOrgUnitId: UNIT },
      { id: 'b2', kind: 'org_unit', roleId: null, orgUnitId: OTHER_UNIT, resolvedOrgUnitId: OTHER_UNIT },
    ],
    ...over,
  })
  const unitsOf: Record<string, string[]> = { dan: [UNIT], viv: [OTHER_UNIT], wit: [], eve: ['0192f0c4-1111-7000-8000-0000000000ff'] }
  function visibility(tracks: unknown[] = [track()]) {
    const get = vi.fn(async (_actor: string, _scope: unknown, id: string) => {
      const found = (tracks as { id: string }[]).find((t) => t.id === id)
      if (!found) throw new HandoverServiceError(404, 'not_found')
      return found
    })
    const list = vi.fn(async () => tracks)
    const access = { visibleUnitIds: async (u: { id: string; roles: readonly string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: unitsOf[u.id] ?? [] }) }
    return { get, list, ...createTrackVisibility({ tracks: { get, list } as never, access }) }
  }

  it('a member of a unit the track is bound to (by a role or by the unit) sees it; a signatory of one of its events does not by that', async () => {
    const v = visibility()
    expect(await v.trackVisible({ id: 'dan', roles: ['member'] }, TRACK)).toBe(true)
    expect(await v.trackVisible({ id: 'viv', roles: ['member'] }, TRACK)).toBe(true)
    expect(await v.trackVisible({ id: 'wit', roles: ['member'] }, TRACK)).toBe(false)
    expect(await v.trackVisible({ id: 'eve', roles: ['member'] }, TRACK)).toBe(false)
  })

  it('the track is read with the install scope, never with the person: the leaf rule would show it to any signatory', async () => {
    const v = visibility()
    await v.trackVisible({ id: 'wit', roles: ['member'] }, TRACK)
    expect(v.get).toHaveBeenCalledWith('wit', { admin: true, unitIds: [] }, TRACK)
  })

  it('an archived track is visible to an admin only', async () => {
    const v = visibility([track({ archivedAt: '2027-01-01T00:00:00.000Z' })])
    expect(await v.trackVisible({ id: 'dan', roles: ['member'] }, TRACK)).toBe(false)
    expect(await v.trackVisible({ id: 'root', roles: ['it-admin'] }, TRACK)).toBe(true)
  })

  it('a track that does not exist is not visible, and a leaf that is down is not read as "not visible"', async () => {
    const v = visibility([])
    expect(await v.trackVisible({ id: 'dan', roles: ['member'] }, TRACK)).toBe(false)
    const down = new HandoverServiceError(503, 'tenant_unavailable')
    const broken = createTrackVisibility({ tracks: { get: vi.fn().mockRejectedValue(down), list: vi.fn() } as never, access: { visibleUnitIds: async () => ({ admin: false, unitIds: [UNIT] }) } })
    await expect(broken.trackVisible({ id: 'dan', roles: ['member'] }, TRACK)).rejects.toBe(down)
  })

  it('the tracks a person sees in the event list are those of their units: archived hidden, an admin sees all', async () => {
    const tracks = [track(), track({ id: 'track-2', bindings: [{ id: 'b', kind: 'org_unit', roleId: null, orgUnitId: OTHER_UNIT, resolvedOrgUnitId: OTHER_UNIT }] }), track({ id: 'track-3', archivedAt: '2027-01-01T00:00:00.000Z' })]
    const v = visibility(tracks)
    expect([...(await v.visibleTrackIds({ id: 'dan', roles: ['member'] }))].sort()).toEqual([TRACK])
    expect([...(await v.visibleTrackIds({ id: 'viv', roles: ['member'] }))].sort()).toEqual([TRACK, 'track-2'].sort())
    expect([...(await v.visibleTrackIds({ id: 'wit', roles: ['member'] }))]).toEqual([])
    expect([...(await v.visibleTrackIds({ id: 'root', roles: ['it-admin'] }))].sort()).toEqual([TRACK, 'track-2', 'track-3'].sort())
  })

  it('a witness of event A gets 404 for event B on the same track; a member of the unit sees B', async () => {
    const v = visibility()
    const eventB = view({ id: OTHER_EVENT })
    const svc = createEventAccess({
      events: { get: vi.fn(async () => eventB) } as never,
      access: { visibleUnitIds: async (u) => ({ admin: false, unitIds: unitsOf[u.id] ?? [] }) },
      trackVisible: v.trackVisible,
    })
    // 'wit' is a signatory of event A only (the leaf would show them the track); B names alice, bob and carla
    await expect(svc.authorize({ id: 'wit', roles: ['member'] }, OTHER_EVENT, 'read')).rejects.toMatchObject({ status: 404, code: 'not_found' })
    expect(await svc.seeing({ id: 'dan', roles: ['member'] }, OTHER_EVENT)).not.toBeNull()
  })
})
