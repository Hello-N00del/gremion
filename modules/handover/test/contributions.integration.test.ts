// modules/handover/test/contributions.integration.test.ts
//
// PUT /events/:id/contributions/:moduleId over HTTP against a real tenant database as the app role: what a
// module's provider answered is stored per (event, module, section type), idempotently, until the event is
// frozen. The app half decides WHAT to store (who may refresh, the 5 s limit, the cap of 200 items); the leaf
// keeps the shape, the lock and the freeze.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEvent, expectRefusal, frozenEvent, getEvent, rowCount, seedTrack, startLeaf, uid, type EventLeaf } from './support/event-leaf.ts'

let l: EventLeaf

beforeAll(async () => {
  l = await startLeaf()
}, 90_000)

afterAll(async () => {
  await l?.stop()
}, 60_000)

const OK = (...types: string[]) => ({
  status: 'ok',
  sections: types.map((sectionType) => ({ sectionType, payload: { items: [{ id: 'c1', title: 'Karte 1' }], totalCount: 1, truncated: false, link: null } })),
})

async function openEvent(): Promise<string> {
  const { trackId } = await seedTrack(l)
  return (await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })).id
}

describe('PUT /events/:id/contributions/:moduleId', () => {
  it('stores one row per section type and shows them in the event view', async () => {
    const id = await openEvent()
    const r = await l.call('PUT', `/events/${id}/contributions/minutes`, OK('open_action_items', 'resolutions_in_term'))
    expect(r.status).toBe(200)
    expect(r.body.data.map((c: any) => [c.moduleId, c.sectionType, c.status])).toEqual([
      ['minutes', 'open_action_items', 'ok'],
      ['minutes', 'resolutions_in_term', 'ok'],
    ])
    const view = await getEvent(l, id)
    expect(view.contributions).toHaveLength(2)
    expect(view.contributions[0].payload.items[0].title).toBe('Karte 1')
  })

  it('is idempotent per (event, module, section type): the same call again is an update, not a second row', async () => {
    const id = await openEvent()
    await l.call('PUT', `/events/${id}/contributions/board`, OK('open_cards'))
    const again = await l.call('PUT', `/events/${id}/contributions/board`, {
      status: 'ok',
      sections: [{ sectionType: 'open_cards', payload: { items: [], totalCount: 0, truncated: false, link: null } }],
    })
    expect(again.status).toBe(200)
    const view = await getEvent(l, id)
    expect(view.contributions).toHaveLength(1)
    expect(view.contributions[0].payload.items).toEqual([])
    const [n] = await l.root<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_event_contribution WHERE event_id = ${id}`
    expect(n!.n).toBe(1)
  })

  it('a later unavailable answer replaces the old one and drops its payload; inactive stores no payload either', async () => {
    const id = await openEvent()
    await l.call('PUT', `/events/${id}/contributions/calendar`, OK('upcoming_events'))
    const down = await l.call('PUT', `/events/${id}/contributions/calendar`, { status: 'unavailable', sections: [{ sectionType: 'upcoming_events' }] })
    expect(down.status).toBe(200)
    const off = await l.call('PUT', `/events/${id}/contributions/files`, { status: 'inactive', sections: [{ sectionType: 'unit_folder' }] })
    expect(off.status).toBe(200)
    const view = await getEvent(l, id)
    const byModule = Object.fromEntries(view.contributions.map((c: any) => [c.moduleId, c]))
    expect(byModule.calendar).toMatchObject({ status: 'unavailable', payload: null })
    expect(byModule.files).toMatchObject({ status: 'inactive', payload: null })
  })

  it('an ok answer with a payload that is not an object, or an unavailable one that carries a payload, is refused', async () => {
    const id = await openEvent()
    expectRefusal(await l.call('PUT', `/events/${id}/contributions/board`, { status: 'ok', sections: [{ sectionType: 'open_cards' }] }), 422, 'payload_required')
    expectRefusal(await l.call('PUT', `/events/${id}/contributions/board`, { status: 'ok', sections: [{ sectionType: 'open_cards', payload: 'text' }] }), 422, 'invalid_payload')
    expectRefusal(
      await l.call('PUT', `/events/${id}/contributions/board`, { status: 'unavailable', sections: [{ sectionType: 'open_cards', payload: { items: [] } }] }),
      422,
      'payload_not_allowed',
    )
    expect((await getEvent(l, id)).contributions).toEqual([])
  })

  it('refuses a malformed module id, section type, status or an empty or doubled list', async () => {
    const id = await openEvent()
    expectRefusal(await l.call('PUT', `/events/${id}/contributions/Bad%20Module`, OK('open_cards')), 422, 'invalid_module')
    expectRefusal(await l.call('PUT', `/events/${id}/contributions/board`, OK('Open Cards')), 422, 'invalid_section_type')
    expect((await l.call('PUT', `/events/${id}/contributions/board`, { status: 'maybe', sections: [] })).status).toBe(400)
    expectRefusal(await l.call('PUT', `/events/${id}/contributions/board`, { status: 'inactive', sections: [] }), 422, 'sections_required')
    expectRefusal(await l.call('PUT', `/events/${id}/contributions/board`, OK('open_cards', 'open_cards')), 422, 'duplicate_section_type')
    expect((await getEvent(l, id)).contributions).toEqual([])
  })

  it('refuses a payload past the size bound without storing anything', async () => {
    const id = await openEvent()
    const big = { status: 'ok', sections: [{ sectionType: 'open_cards', payload: { items: [{ id: 'x', title: 'x'.repeat(600_000) }] } }] }
    expectRefusal(await l.call('PUT', `/events/${id}/contributions/board`, big), 422, 'payload_too_large')
    expect((await getEvent(l, id)).contributions).toEqual([])
  })

  it('needs the actor, and an unknown or malformed event is 404 event_not_found', async () => {
    const id = await openEvent()
    expectRefusal(await l.call('PUT', `/events/${id}/contributions/board`, OK('open_cards'), null), 400, 'actor_required')
    expectRefusal(await l.call('PUT', `/events/${uid()}/contributions/board`, OK('open_cards')), 404, 'event_not_found')
    expectRefusal(await l.call('PUT', `/events/not-a-uuid/contributions/board`, OK('open_cards')), 404, 'event_not_found')
    expect((await getEvent(l, id)).contributions).toEqual([])
  })

  it('is 409 frozen once the event is frozen: the sealed snapshot cannot be outrun by a late refresh', async () => {
    const { view } = await frozenEvent(l)
    const before = await rowCount(l, 'handover_event_contribution')
    expectRefusal(await l.call('PUT', `/events/${view.id}/contributions/board`, OK('open_cards')), 409, 'frozen')
    expect(await rowCount(l, 'handover_event_contribution')).toBe(before)
  })

  it('a stored contribution of an ok module opens the module section of the gate', async () => {
    const { trackId } = await seedTrack(l)
    await l.app`INSERT INTO handover_section (track_id, section_type, source_kind, module_id, title, required, sort_order)
                VALUES (${trackId}, 'open_cards', 'module', 'board', 'Offene Karten', true, 1)`
    const event = await createEvent(l, { trackId, outgoing: uid(), incoming: uid() })
    expect(event.gate.ok).toBe(false)
    await l.call('PUT', `/events/${event.id}/contributions/board`, { status: 'unavailable', sections: [{ sectionType: 'open_cards' }] })
    expect((await getEvent(l, event.id)).gate.ok).toBe(false)
    await l.call('PUT', `/events/${event.id}/contributions/board`, OK('open_cards'))
    expect((await getEvent(l, event.id)).gate.ok).toBe(true)
  })
})
