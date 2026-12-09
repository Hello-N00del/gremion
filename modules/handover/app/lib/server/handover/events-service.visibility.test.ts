// @vitest-environment node
// What the modules contributed leaves the event service only for people who may read it (contribution-visibility.ts):
// the outgoing person refreshes with their own rights, a witness or the incoming person reads the event. Every
// way out is covered: the event, the answer of a signature, the finish, a transition, the refresh, the snapshot.
import { describe, expect, it, vi } from 'vitest'
import { createEventsService, type EventsServiceDeps } from './events-service'
import { WITHHELD_PAYLOAD } from './contribution-visibility'

vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [] }))

const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
const SNAP = '0192f0c4-0000-7000-8000-0000000000f1'
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const UNIT = '0192f0c4-1111-7000-8000-00000000000a'
const SECRET = 'Entwurf nur fuer den Ausschuss'

const stored = () => [
  {
    moduleId: 'minutes',
    sectionType: 'open_action_items',
    status: 'ok',
    payload: { items: [{ id: 'i1', title: SECRET, detail: null, dueDate: null, assignee: null }], totalCount: 1, truncated: false, link: null },
    fetchedAt: '2027-03-01T10:00:00.000Z',
  },
]
const view = () => ({ id: EVENT, trackId: TRACK, state: 'READY', outgoingUserId: 'alice', incomingUserId: 'bob', signatories: [], contributions: stored() })
const snapshot = () => ({ id: SNAP, eventId: EVENT, document: { contributions: stored() } })

function setup(who: { admin: boolean; unitIds: string[] }) {
  const events = {
    get: vi.fn(async () => view()),
    transition: vi.fn(async () => view()),
    getSnapshot: vi.fn(async () => snapshot()),
  }
  const deps = {
    events,
    tracks: { get: vi.fn(async () => ({ id: TRACK, bindings: [{ resolvedOrgUnitId: UNIT, orgUnitId: UNIT }] })) },
    access: { visibleUnitIds: vi.fn(async () => who) },
    authorize: vi.fn(async () => ({ view: view(), relations: new Set(['signatory']), admin: who.admin })),
    requireAdmin: vi.fn(async () => undefined),
    visibleTrackIds: vi.fn(async () => new Set<string>()),
    names: vi.fn(async () => new Map()),
    refresh: vi.fn(async () => stored()),
    sign: vi.fn(async () => view()),
    finish: vi.fn(async () => view()),
    proposals: vi.fn(async () => []),
    now: () => new Date('2027-03-01T10:00:00.000Z'),
  }
  return createEventsService(deps as unknown as EventsServiceDeps)
}

const witness = { id: 'carla', roles: ['member'] }
const signUser = { ...witness, loa: 2, authTime: 0 }

describe('the content of the contributions, by way out', () => {
  const outsider = { admin: false, unitIds: [] as string[] }

  it('getEvent withholds it from a person outside the units', async () => {
    const seen = await setup(outsider).getEvent(witness, EVENT)
    expect(seen.contributions[0]!.payload).toEqual(WITHHELD_PAYLOAD)
    expect(JSON.stringify(seen)).not.toContain(SECRET)
  })

  it('the answer of a signature, a finish and a transition withhold it too', async () => {
    const svc = setup(outsider)
    expect(JSON.stringify(await svc.sign(signUser, EVENT, { signatoryId: SNAP, capacity: 'Zeuge' }))).not.toContain(SECRET)
    expect(JSON.stringify(await svc.finish(witness, EVENT))).not.toContain(SECRET)
    expect(JSON.stringify(await svc.transition(witness, EVENT, { to: 'HANDOFF' }))).not.toContain(SECRET)
  })

  it('the refresh answers the person who asked without what they may not read', async () => {
    const out = await setup(outsider).refresh(witness, EVENT)
    expect(JSON.stringify(out)).not.toContain(SECRET)
    expect(out[0]!.payload).toEqual(WITHHELD_PAYLOAD)
  })

  it('a sealed snapshot read by a witness has the content cut out of its document', async () => {
    const seen = await setup(outsider).readSnapshot(witness, SNAP)
    expect(JSON.stringify(seen)).not.toContain(SECRET)
  })

  it('a member of the unit and an admin read everything, on every way out', async () => {
    for (const scope of [{ admin: false, unitIds: [UNIT] }, { admin: true, unitIds: [] }]) {
      const svc = setup(scope)
      expect(JSON.stringify(await svc.getEvent(witness, EVENT))).toContain(SECRET)
      expect(JSON.stringify(await svc.refresh(witness, EVENT))).toContain(SECRET)
      expect(JSON.stringify(await svc.readSnapshot(witness, SNAP))).toContain(SECRET)
    }
  })
})
