// @vitest-environment node
// The designation screen: admin only. 404 for an event the person cannot see, 403 for a visible one they may not designate;
// the picker is fed from the members of the units of the track plus the people the roster knows; the witness path (no
// successor) saves the designation AND the 'no successor' gap, and refuses to save without the person's confirmation.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'
import { EVENT, OTHER_UNIT, TRACK, UNIT, eventView, signatory, trackView } from '$lib/server/handover/screen.testkit'

vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => Object.assign(async () => [], {}) }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))

const h = vi.hoisted(() => ({
  events: { get: vi.fn(), designate: vi.fn(), addGap: vi.fn() },
  tracks: { get: vi.fn(), list: vi.fn(), listSections: vi.fn() },
  scope: { admin: false, unitIds: [] as string[] },
  members: [] as { user_keycloak_id: string }[],
  known: [] as { userId: string; unitIds: string[] }[],
}))

vi.mock('$lib/server/handover/backend/events-client', async (orig) => ({ ...(await orig<typeof import('$lib/server/handover/backend/events-client')>()), eventsClient: h.events }))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.tracks }))
vi.mock('$lib/server/handover/access', () => {
  const access = { visibleUnitIds: async () => h.scope }
  return { handoverAccess: access, visibleUnitIds: access.visibleUnitIds, HANDOVER_ADMIN_ROLE: 'it-admin' }
})
vi.mock('$lib/server/handover/kernel-reads', () => ({
  displayNamesOf: async (ids: string[]) => new Map(ids.map((id) => [id, id === 'alice' ? 'Alice Example' : id === 'bob' ? 'Bob Example' : id === 'carla' ? 'Carla Example' : id])),
  knownPeople: async () => h.known,
  kernelReads: {},
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: async () => null,
  getOrgUnitIdsForUser: async () => [],
  listOrgUnits: async () => [],
  listOrgUnitMembers: async (unit: string) => (unit === UNIT ? h.members : []),
}))

import { actions, load } from './+page.server'

type Data = Awaited<ReturnType<typeof import('$lib/server/handover/event-screens').loadDesignateScreen>>
const locals = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const run = (user: unknown, id = EVENT) => (load as unknown as (e: unknown) => Promise<Data>)({ locals: locals(user), params: { id } })

const root = { id: 'root', roles: ['member', 'it-admin'], loa: 1, authTime: 0 }
const alice = { id: 'alice', roles: ['member'], loa: 1, authTime: 0 }
const carla = { id: 'carla', roles: ['member'], loa: 1, authTime: 0 }

beforeEach(() => {
  for (const fn of [...Object.values(h.events), ...Object.values(h.tracks)]) fn.mockReset()
  h.scope = { admin: true, unitIds: [] }
  h.members = [{ user_keycloak_id: 'alice' }, { user_keycloak_id: 'bob' }]
  h.known = [
    { userId: 'alice', unitIds: [UNIT] },
    { userId: 'bob', unitIds: [UNIT] },
    { userId: 'carla', unitIds: [OTHER_UNIT] },
  ]
  h.events.get.mockImplementation(async (_a: string, id: string) => {
    if (id === EVENT) return eventView({ state: 'READY' })
    throw new HandoverServiceError(404, 'event_not_found')
  })
  h.tracks.get.mockResolvedValue(trackView({ countersignRequired: true }))
  h.tracks.list.mockResolvedValue([trackView()])
  h.tracks.listSections.mockResolvedValue([])
})

describe('designate screen load', () => {
  it('is 403 for somebody who sees the event but is no admin, and 404 for somebody who does not see it', async () => {
    h.scope = { admin: false, unitIds: [] }
    await expect(run(alice)).rejects.toMatchObject({ status: 403 })
    await expect(run(carla)).rejects.toMatchObject({ status: 404 })
    expect(h.events.designate).not.toHaveBeenCalled()
  })

  it('is 403 / 404 the same for a person who is not signed in as a member', async () => {
    await expect(run(null)).rejects.toMatchObject({ status: 403 })
    await expect(run(root, 'not-a-guid')).rejects.toMatchObject({ status: 404 })
  })

  it('feeds the picker: the members of the units of the track first, everybody else apart, names resolved', async () => {
    const d = await run(root)
    expect(d.unitIds).toEqual([UNIT])
    expect(d.members.map((p) => [p.userId, p.name])).toEqual([['alice', 'Alice Example'], ['bob', 'Bob Example']])
    expect(d.others.map((p) => p.userId)).toEqual(['carla'])
    expect(d.track).toEqual({ id: TRACK, name: 'Finanzreferat', countersignRequired: true })
    expect(d.locked).toBe(false)
  })

  it('a designation is locked once somebody signed, unless a signatory who still had to sign was erased', async () => {
    h.events.get.mockResolvedValue(eventView({ state: 'HANDOFF', signatories: [signatory({ signedAt: '2027-03-31T10:00:00.000Z', capacity: 'x' }), signatory({ id: 'c2', partyKind: 'incoming', userId: 'bob' })] }))
    expect((await run(root)).locked).toBe(true)
    h.events.get.mockResolvedValue(eventView({ state: 'HANDOFF', signatories: [signatory({ signedAt: '2027-03-31T10:00:00.000Z', capacity: 'x' }), signatory({ id: 'c2', partyKind: 'incoming', userId: 'erased-0123456789abcdef' })] }))
    expect((await run(root)).locked).toBe(false)
    h.events.get.mockResolvedValue(eventView({ state: 'HANDOFF', frozen: true }))
    expect((await run(root)).locked).toBe(true)
  })
})

const form = (fields: Record<string, string>) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(fields)) f.set(k, v)
  return f
}
const act = (user: unknown, fields: Record<string, string>) =>
  (actions.designate as unknown as (e: unknown) => Promise<unknown>)({ locals: locals(user), params: { id: EVENT }, request: { formData: async () => form(fields) } })

describe('designate action', () => {
  beforeEach(() => {
    h.events.designate.mockResolvedValue(eventView())
    h.events.addGap.mockResolvedValue({})
  })

  it('saves outgoing, incoming and countersignature, with the names the identity provider knows, then goes back to the event', async () => {
    const outcome = await act(root, { outgoing: 'alice', incoming: 'bob', witness: '', countersign: 'carla' }).catch((e: unknown) => e)
    expect(h.events.designate).toHaveBeenCalledWith('root', EVENT, [
      { partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example' },
      { partyKind: 'incoming', userId: 'bob', displayName: 'Bob Example' },
      { partyKind: 'countersign', userId: 'carla', displayName: 'Carla Example' },
    ])
    expect(h.events.addGap).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ status: 303, location: `/handover/events/${EVENT}` })
  })

  it('the witness path: no successor, a witness and the confirmation save the designation and the no-successor gap', async () => {
    await act(root, { outgoing: 'alice', incoming: '', witness: 'carla', countersign: '', noSuccessor: 'on' }).catch(() => undefined)
    expect(h.events.designate).toHaveBeenCalledWith('root', EVENT, [
      { partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example' },
      { partyKind: 'witness', userId: 'carla', displayName: 'Carla Example' },
    ])
    expect(h.events.addGap).toHaveBeenCalledWith('root', EVENT, { code: 'no_successor' })
  })

  it('a witness without the confirmation that there is no successor is refused, and nothing is saved', async () => {
    const outcome = await act(root, { outgoing: 'alice', incoming: '', witness: 'carla', noSuccessor: '' })
    expect(outcome).toMatchObject({ status: 422, data: { action: 'designate', error: 'no_successor_required' } })
    expect(h.events.designate).not.toHaveBeenCalled()
    expect(h.events.addGap).not.toHaveBeenCalled()
  })

  it('a witness next to a named successor is dropped: the floor takes a witness only when there is none', async () => {
    await act(root, { outgoing: 'alice', incoming: 'bob', witness: 'carla' }).catch(() => undefined)
    const list = h.events.designate.mock.calls[0]![2] as { partyKind: string }[]
    expect(list.map((s) => s.partyKind)).toEqual(['outgoing', 'incoming'])
  })

  it('the confirmation without a witness records no gap: there is nothing to confirm', async () => {
    await act(root, { outgoing: 'alice', incoming: '', witness: '', noSuccessor: 'on' }).catch(() => undefined)
    expect(h.events.addGap).not.toHaveBeenCalled()
  })

  it('replacing an erased person after a signature sends every other row as it is', async () => {
    h.events.get.mockResolvedValue(eventView({ state: 'HANDOFF', signatories: [signatory({ signedAt: '2027-03-31T10:00:00.000Z', capacity: 'x' }), signatory({ id: 'c2', partyKind: 'incoming', userId: 'erased-0123456789abcdef' })] }))
    await act(root, { outgoing: 'alice', incoming: 'bob', witness: '' }).catch(() => undefined)
    expect(h.events.designate).toHaveBeenCalledWith('root', EVENT, [
      { partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example' },
      { partyKind: 'incoming', userId: 'bob', displayName: 'Bob Example' },
    ])
  })

  it('replacing an erased successor by a witness after a signature sends the other rows as they are, the witness and the no-successor gap', async () => {
    h.events.get.mockResolvedValue(eventView({ state: 'HANDOFF', signatories: [signatory({ signedAt: '2027-03-31T10:00:00.000Z', capacity: 'x' }), signatory({ id: 'c2', partyKind: 'incoming', userId: 'erased-0123456789abcdef' })] }))
    await act(root, { outgoing: 'alice', incoming: '', witness: 'carla', noSuccessor: 'on' }).catch(() => undefined)
    expect(h.events.designate).toHaveBeenCalledWith('root', EVENT, [
      { partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example' },
      { partyKind: 'witness', userId: 'carla', displayName: 'Carla Example' },
    ])
    expect(h.events.addGap).toHaveBeenCalledWith('root', EVENT, { code: 'no_successor' })
  })

  it('a refusal of the leaf comes back as its status and code, and nothing else is written', async () => {
    h.events.designate.mockRejectedValue(new HandoverServiceError(409, 'signatories_locked'))
    const outcome = await act(root, { outgoing: 'alice', incoming: 'bob' })
    expect(outcome).toMatchObject({ status: 409, data: { action: 'designate', error: 'signatories_locked' } })
    expect(h.events.addGap).not.toHaveBeenCalled()
  })

  it('a person who is no admin cannot designate: 403, nothing reaches the leaf', async () => {
    h.scope = { admin: false, unitIds: [] }
    expect(await act(alice, { outgoing: 'alice', incoming: 'bob' })).toMatchObject({ status: 403, data: { error: 'forbidden' } })
    expect(h.events.designate).not.toHaveBeenCalled()
  })

  it('an event the person cannot see is 404 for the action too', async () => {
    h.scope = { admin: false, unitIds: [OTHER_UNIT] }
    expect(await act(carla, { outgoing: 'alice' })).toMatchObject({ status: 404 })
  })
})
