// @vitest-environment node
// Who may read what the modules contributed. The refresh asks the providers with the rights of the person who asks
// (the outgoing person or an admin), and the stored answer is part of the event, which a witness, the incoming
// person and the members of the track's units can read. The stored content is therefore handed out in full only to
// an admin or to a person who belongs to EVERY unit it covers; everybody else gets the entry without its content.
import { describe, expect, it, vi } from 'vitest'
import type { EventView, SnapshotView } from './backend/events-client'
import { HandoverServiceError } from './backend/http'
import { createContributionVisibility, hasContent, WITHHELD_PAYLOAD } from './contribution-visibility'

const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const UNIT_A = '0192f0c4-1111-7000-8000-00000000000a'
const UNIT_B = '0192f0c4-1111-7000-8000-00000000000b'
const UNIT_OLD = '0192f0c4-1111-7000-8000-00000000000c'

const item = { id: 'c1', title: 'Entwurf nur fuer den Ausschuss', detail: null, dueDate: null, assignee: null }
const filled = (over: Record<string, unknown> = {}) => ({ items: [item], totalCount: 1, truncated: false, link: null, ...over })
const contribution = (payload: unknown, status = 'ok', moduleId = 'minutes') => ({ moduleId, sectionType: 'open_action_items', status, payload, fetchedAt: '2027-03-01T10:00:00.000Z' })

function setup(o: { scope?: { admin: boolean; unitIds: string[] }; bindings?: { resolvedOrgUnitId: string | null; orgUnitId: string | null }[]; trackGet?: () => Promise<unknown> } = {}) {
  const tracksGet = vi.fn(
    o.trackGet ?? (async () => ({ id: TRACK, bindings: o.bindings ?? [{ resolvedOrgUnitId: UNIT_A, orgUnitId: null }, { resolvedOrgUnitId: UNIT_B, orgUnitId: UNIT_B }] })),
  )
  const visibleUnitIds = vi.fn(async () => o.scope ?? { admin: false, unitIds: [] })
  const svc = createContributionVisibility({ access: { visibleUnitIds }, tracks: { get: tracksGet } as never })
  return { svc, tracksGet, visibleUnitIds }
}
const user = { id: 'carla', roles: ['member'] }

describe('hasContent', () => {
  it('is true for items or a count, false for an empty answer, a status without payload and anything that is no payload', () => {
    expect(hasContent(contribution(filled()) as never)).toBe(true)
    expect(hasContent(contribution({ items: [], totalCount: 3, truncated: true, link: null }) as never)).toBe(true)
    expect(hasContent(contribution({ items: [], totalCount: 0, truncated: false, link: null }) as never)).toBe(false)
    expect(hasContent(contribution(null, 'unavailable') as never)).toBe(false)
    expect(hasContent(contribution('text') as never)).toBe(true)
  })
})

describe('the content of the stored contributions', () => {
  it('goes to an admin in full, and the track is not even read', async () => {
    const { svc, tracksGet } = setup({ scope: { admin: true, unitIds: [] } })
    const list = [contribution(filled())]
    expect(await svc.forContributions(user, TRACK, list as never)).toEqual(list)
    expect(tracksGet).not.toHaveBeenCalled()
  })

  it('goes to a member of every unit it covers', async () => {
    const { svc } = setup({ scope: { admin: false, unitIds: [UNIT_A, UNIT_B, 'other'] } })
    const list = [contribution(filled())]
    expect(await svc.forContributions(user, TRACK, list as never)).toEqual(list)
  })

  it('is withheld from a person who belongs to none of the units (a witness, the incoming person): the entry stays, the content goes', async () => {
    const { svc } = setup({ scope: { admin: false, unitIds: [] } })
    const out = await svc.forContributions(user, TRACK, [contribution(filled())] as never)
    expect(out).toEqual([contribution(WITHHELD_PAYLOAD)])
    expect(JSON.stringify(out)).not.toContain('Ausschuss')
    expect(WITHHELD_PAYLOAD).toEqual({ items: [], totalCount: 0, truncated: false, link: null, withheld: true })
  })

  it('is withheld from a member of only one of two bound units (the minutes of the other unit may be closed)', async () => {
    const { svc } = setup({ scope: { admin: false, unitIds: [UNIT_A] } })
    const out = await svc.forContributions(user, TRACK, [contribution(filled())] as never)
    expect(out[0]!.payload).toEqual(WITHHELD_PAYLOAD)
  })

  it('also covers the units the answer was fetched for when the bindings changed after the refresh', async () => {
    const { svc } = setup({ scope: { admin: false, unitIds: [UNIT_A, UNIT_B] } })
    const out = await svc.forContributions(user, TRACK, [contribution(filled({ orgUnitIds: [UNIT_OLD, UNIT_A] }))] as never)
    expect(out[0]!.payload).toEqual(WITHHELD_PAYLOAD)
    const member = setup({ scope: { admin: false, unitIds: [UNIT_A, UNIT_B, UNIT_OLD] } })
    expect((await member.svc.forContributions(user, TRACK, [contribution(filled({ orgUnitIds: [UNIT_OLD, UNIT_A] }))] as never))[0]!.payload).toMatchObject({ items: [item] })
  })

  it('is withheld when it covers no unit at all (bindings that resolve to none, an answer without orgUnitIds): only an admin reads it', async () => {
    const { svc } = setup({ scope: { admin: false, unitIds: [UNIT_A] }, bindings: [{ resolvedOrgUnitId: null, orgUnitId: null }] })
    const out = await svc.forContributions(user, TRACK, [contribution(filled())] as never)
    expect(out[0]!.payload).toEqual(WITHHELD_PAYLOAD)
    const none = setup({ scope: { admin: false, unitIds: [] }, bindings: [] })
    expect((await none.svc.forContributions(user, TRACK, [contribution(filled())] as never))[0]!.payload).toEqual(WITHHELD_PAYLOAD)
  })

  it('leaves an unavailable, inactive or empty entry as it is: there is nothing to hide, and nothing is read for it', async () => {
    const { svc, tracksGet, visibleUnitIds } = setup()
    const list = [contribution(null, 'unavailable'), contribution(null, 'inactive', 'files'), contribution({ items: [], totalCount: 0, truncated: false, link: null }, 'ok', 'calendar')]
    expect(await svc.forContributions(user, TRACK, list as never)).toEqual(list)
    expect(tracksGet).not.toHaveBeenCalled()
    expect(visibleUnitIds).not.toHaveBeenCalled()
  })

  it('is withheld when the track is gone, and a failing read is thrown, never read as "may see"', async () => {
    const gone = setup({
      trackGet: async () => {
        throw new HandoverServiceError(404, 'not_found')
      },
    })
    expect((await gone.svc.forContributions(user, TRACK, [contribution(filled())] as never))[0]!.payload).toEqual(WITHHELD_PAYLOAD)
    const down = setup({
      trackGet: async () => {
        throw new HandoverServiceError(503, 'tenant_unavailable')
      },
    })
    await expect(down.svc.forContributions(user, TRACK, [contribution(filled())] as never)).rejects.toThrow('tenant_unavailable')
  })

  it('is cut out of the contributions of an event view and of a sealed snapshot document the same way', async () => {
    const { svc } = setup({ scope: { admin: false, unitIds: [] } })
    const view = { id: 'e1', trackId: TRACK, state: 'SIGNED', contributions: [contribution(filled())] }
    const seen = await svc.forView(user, view as unknown as EventView)
    expect(seen.contributions[0]!.payload).toEqual(WITHHELD_PAYLOAD)
    expect(seen.state).toBe('SIGNED')
    expect(view.contributions[0]!.payload).toEqual(filled()) // the input is not changed

    const snapshot = { id: 's1', eventId: 'e1', document: { track: { name: 'Vorstand' }, contributions: [contribution(filled())] } }
    const sealed = await svc.forSnapshot(user, TRACK, snapshot as unknown as SnapshotView)
    expect(JSON.stringify(sealed)).not.toContain('Ausschuss')
    expect((sealed.document as { track: { name: string } }).track.name).toBe('Vorstand')
    expect(await svc.forSnapshot(user, TRACK, { id: 's2', eventId: 'e1', document: null } as unknown as SnapshotView)).toMatchObject({ document: null })
  })
})
