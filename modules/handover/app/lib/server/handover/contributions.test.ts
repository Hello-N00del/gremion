// @vitest-environment node
// What the modules contribute to an event: one provider call per selected module with the org units of the
// TRACK's stored bindings, the rights of the person who asks, a 5 s limit, a cap of 200 items; the answer is
// stored per module through the leaf. A failing, slow or absent provider is a stored status, never an error
// of the page: unavailable (the gate keeps a required section open until a gap is documented) or inactive.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from './backend/http'
import type { TrackView, SectionView } from './backend/tracks-client'
import { createContributions, requiredStepsFor } from './contributions'

const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const UNIT_A = '0192f0c4-1111-7000-8000-00000000000a'
const UNIT_B = '0192f0c4-1111-7000-8000-00000000000b'
const NOW = new Date('2027-03-01T10:00:00.000Z')
const ACTOR = { id: 'alice', roles: ['member'] }

const track = (over: Partial<TrackView> = {}): TrackView =>
  ({
    id: TRACK,
    modules: ['board', 'minutes', 'calendar', 'files'],
    bindings: [
      { id: 'b1', kind: 'role', roleId: 'r1', orgUnitId: null, resolvedOrgUnitId: UNIT_A },
      { id: 'b2', kind: 'org_unit', roleId: null, orgUnitId: UNIT_B, resolvedOrgUnitId: UNIT_B },
      { id: 'b3', kind: 'org_unit', roleId: null, orgUnitId: UNIT_A, resolvedOrgUnitId: UNIT_A },
    ],
    ...over,
  }) as TrackView

const moduleSection = (moduleId: string, sectionType: string, required = true): SectionView =>
  ({ id: `sec-${moduleId}-${sectionType}`, sourceKind: 'module', moduleId, sectionType, required }) as SectionView

const result = (moduleId: string, sectionType: string, count = 1, over: Record<string, unknown> = {}) => ({
  moduleId,
  sectionType,
  items: Array.from({ length: count }, (_, i) => ({ id: `${sectionType}-${i}`, title: `Eintrag ${i}`, detail: null, dueDate: null, assignee: null })),
  totalCount: count,
  truncated: false,
  link: null,
  ...over,
})

interface Setup {
  providers?: Record<string, (req: any) => Promise<any>>
  trackOver?: Partial<TrackView>
  sections?: SectionView[]
  putFailure?: Error
  /** what the module gate says per module id; default: served */
  served?: (moduleId: string) => Promise<{ served: true } | { served: false; reason: string }>
}

function setup(o: Setup = {}) {
  const puts: { moduleId: string; input: any }[] = []
  const putContributions = vi.fn(async (_actor: string, _event: string, moduleId: string, input: any) => {
    if (o.putFailure) throw o.putFailure
    puts.push({ moduleId, input })
    return input.sections.map((s: any) => ({ moduleId, sectionType: s.sectionType, status: input.status, payload: s.payload ?? null, fetchedAt: NOW.toISOString() }))
  })
  const get = vi.fn(async () => ({ id: EVENT, trackId: TRACK }))
  const tracksGet = vi.fn(async () => track(o.trackOver))
  const listSections = vi.fn(async () => o.sections ?? [])
  const provider = vi.fn((moduleId: string) => o.providers?.[moduleId])
  const svc = createContributions({
    events: { get, putContributions } as never,
    tracks: { get: tracksGet, listSections } as never,
    provider: provider as never,
    served: (o.served ?? (async () => ({ served: true as const }))) as never,
    now: () => NOW,
  })
  return { svc, puts, putContributions, tracksGet, listSections, provider, get }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('refreshContributions: the question to a provider', () => {
  it('asks with the org units of the TRACK bindings (resolved unit of a role, the unit itself, each once), the actor, their roles and the time', async () => {
    const seen: any[] = []
    const { svc } = setup({
      trackOver: { modules: ['board'] },
      providers: { board: async (req) => (seen.push(req), [result('board', 'open_cards')]) },
    })
    await svc.refreshContributions(ACTOR, EVENT)
    expect(seen).toEqual([{ orgUnitIds: [UNIT_A, UNIT_B], at: NOW.toISOString(), actorUserId: 'alice', actorRoles: ['member'] }])
  })

  it('reads the track as the install does, not as the person: the bindings do not depend on what the actor may see', async () => {
    const { svc, tracksGet } = setup({ trackOver: { modules: [] } })
    await svc.refreshContributions(ACTOR, EVENT)
    expect(tracksGet).toHaveBeenCalledWith('alice', { admin: true, unitIds: [] }, TRACK)
  })

  it('a client cannot name the org units: the function takes none, an extra argument is not read', async () => {
    const seen: any[] = []
    const { svc } = setup({ trackOver: { modules: ['board'] }, providers: { board: async (req) => (seen.push(req), [result('board', 'open_cards')]) } })
    await (svc.refreshContributions as (...a: unknown[]) => Promise<unknown>)(ACTOR, EVENT, { orgUnitIds: ['0192f0c4-9999-7000-8000-0000000000ff'] })
    expect(seen[0].orgUnitIds).toEqual([UNIT_A, UNIT_B])
  })

  it('a track without modules stores nothing', async () => {
    const { svc, putContributions } = setup({ trackOver: { modules: [] } })
    expect(await svc.refreshContributions(ACTOR, EVENT)).toEqual([])
    expect(putContributions).not.toHaveBeenCalled()
  })
})

describe('refreshContributions: what is stored', () => {
  it('stores an answer as ok, one section per section type of the module, with items, total, truncated and link', async () => {
    const { svc, puts } = setup({
      trackOver: { modules: ['minutes'] },
      providers: { minutes: async () => [result('minutes', 'open_action_items', 2), result('minutes', 'resolutions_in_term', 1, { link: '/minutes' })] },
    })
    const stored = await svc.refreshContributions(ACTOR, EVENT)
    expect(puts).toHaveLength(1)
    expect(puts[0]!.moduleId).toBe('minutes')
    expect(puts[0]!.input.status).toBe('ok')
    expect(puts[0]!.input.sections.map((s: any) => s.sectionType)).toEqual(['open_action_items', 'resolutions_in_term'])
    expect(puts[0]!.input.sections[0].payload).toMatchObject({ totalCount: 2, truncated: false, link: null })
    expect(puts[0]!.input.sections[0].payload.items).toHaveLength(2)
    expect(puts[0]!.input.sections[1].payload.link).toBe('/minutes')
    expect(stored).toHaveLength(2)
  })

  it('stores the org units the answer was fetched for with it, so a later reader is held to the units of the time', async () => {
    const { svc, puts } = setup({
      trackOver: { modules: ['minutes'] },
      providers: { minutes: async () => [result('minutes', 'open_action_items', 1)] },
    })
    await svc.refreshContributions(ACTOR, EVENT)
    expect(puts[0]!.input.sections[0].payload.orgUnitIds).toEqual([UNIT_A, UNIT_B])
  })

  it('500 items from a provider are stored as 200 with truncated and the real count', async () => {
    const { svc, puts } = setup({ trackOver: { modules: ['board'] }, providers: { board: async () => [result('board', 'open_cards', 500)] } })
    await svc.refreshContributions(ACTOR, EVENT)
    const payload = puts[0]!.input.sections[0].payload
    expect(payload.items).toHaveLength(200)
    expect(payload).toMatchObject({ totalCount: 500, truncated: true })
  })

  it('a title or detail of any length is cut so one card cannot make the answer too large for the leaf', async () => {
    const long = 'x'.repeat(5000)
    const { svc, puts } = setup({
      trackOver: { modules: ['board'] },
      providers: { board: async () => [{ ...result('board', 'open_cards', 0), items: [{ id: 'c', title: long, detail: long, dueDate: null, assignee: null }], totalCount: 1 }] },
    })
    await svc.refreshContributions(ACTOR, EVENT)
    const item = puts[0]!.input.sections[0].payload.items[0]
    expect(item.title.length).toBeLessThanOrEqual(300)
    expect(item.detail.length).toBeLessThanOrEqual(500)
  })

  it('a provider with nothing to say (an empty list) is ok with the empty section of its module', async () => {
    const { svc, puts } = setup({ trackOver: { modules: ['calendar'] }, providers: { calendar: async () => [] } })
    await svc.refreshContributions(ACTOR, EVENT)
    expect(puts[0]!.input).toMatchObject({ status: 'ok', sections: [{ sectionType: 'upcoming_events', payload: { items: [], totalCount: 0, truncated: false, link: null } }] })
  })
})

describe('refreshContributions: failure, slowness, absence', () => {
  it('a provider that rejects is stored as unavailable and the refresh still answers', async () => {
    const { svc, puts } = setup({ trackOver: { modules: ['board', 'files'] }, providers: { board: async () => Promise.reject(new Error('boom')), files: async () => [result('files', 'unit_folder')] } })
    const stored = await svc.refreshContributions(ACTOR, EVENT)
    expect(puts.find((p) => p.moduleId === 'board')!.input).toEqual({ status: 'unavailable', sections: [{ sectionType: 'open_cards' }] })
    expect(puts.find((p) => p.moduleId === 'files')!.input.status).toBe('ok')
    expect(stored.map((c) => [c.moduleId, c.status])).toEqual(expect.arrayContaining([['board', 'unavailable'], ['files', 'ok']]))
  })

  it('a provider that throws before it returns a promise is unavailable too', async () => {
    const { svc, puts } = setup({
      trackOver: { modules: ['board'] },
      providers: {
        board: () => {
          throw new Error('sync boom')
        },
      },
    })
    await svc.refreshContributions(ACTOR, EVENT)
    expect(puts[0]!.input.status).toBe('unavailable')
  })

  it('a module without a provider (switched off or never installed) is stored as inactive', async () => {
    const { svc, puts } = setup({ trackOver: { modules: ['files'] }, providers: {} })
    await svc.refreshContributions(ACTOR, EVENT)
    expect(puts[0]!.input).toEqual({ status: 'inactive', sections: [{ sectionType: 'unit_folder' }] })
  })

  it('a module the tenant switched off at runtime is inactive even though its provider is still registered: the provider is never asked', async () => {
    const board = vi.fn(async () => [result('board', 'open_cards')])
    const { svc, puts } = setup({
      trackOver: { modules: ['board', 'calendar'] },
      providers: { board, calendar: async () => [result('calendar', 'upcoming_events')] },
      served: async (moduleId) => (moduleId === 'board' ? { served: false, reason: 'level2-off' } : { served: true }),
    })
    await svc.refreshContributions(ACTOR, EVENT)
    expect(board).not.toHaveBeenCalled()
    expect(puts.find((p) => p.moduleId === 'board')!.input).toEqual({ status: 'inactive', sections: [{ sectionType: 'open_cards' }] })
    expect(puts.find((p) => p.moduleId === 'calendar')!.input.status).toBe('ok')
  })

  it('a module the platform has not enabled (level 1) is inactive too', async () => {
    const { svc, puts } = setup({
      trackOver: { modules: ['files'] },
      providers: { files: async () => [result('files', 'unit_folder')] },
      served: async () => ({ served: false, reason: 'level1-off' }),
    })
    await svc.refreshContributions(ACTOR, EVENT)
    expect(puts[0]!.input.status).toBe('inactive')
  })

  it('a module whose state cannot be read is unavailable, not inactive: an outage keeps a required section open, it is never read as nothing to hand over', async () => {
    const provider = vi.fn(async () => [result('files', 'unit_folder')])
    const unreadable = setup({ trackOver: { modules: ['files'] }, providers: { files: provider }, served: async () => ({ served: false, reason: 'unavailable' }) })
    await unreadable.svc.refreshContributions(ACTOR, EVENT)
    expect(unreadable.puts[0]!.input.status).toBe('unavailable')
    const thrown = setup({
      trackOver: { modules: ['files'] },
      providers: { files: provider },
      served: async () => {
        throw new Error('platform down')
      },
    })
    await thrown.svc.refreshContributions(ACTOR, EVENT)
    expect(thrown.puts[0]!.input.status).toBe('unavailable')
    expect(provider).not.toHaveBeenCalled()
  })

  it('a provider that answers after 6 seconds is unavailable; one that answers within 5 is ok', async () => {
    vi.useFakeTimers()
    const slow = () => new Promise((resolve) => setTimeout(() => resolve([result('board', 'open_cards')]), 6000))
    const quick = () => new Promise((resolve) => setTimeout(() => resolve([result('calendar', 'upcoming_events')]), 4000))
    const { svc, puts } = setup({ trackOver: { modules: ['board', 'calendar'] }, providers: { board: slow, calendar: quick } })
    const running = svc.refreshContributions(ACTOR, EVENT)
    await vi.advanceTimersByTimeAsync(6000)
    await running
    expect(puts.find((p) => p.moduleId === 'board')!.input.status).toBe('unavailable')
    expect(puts.find((p) => p.moduleId === 'calendar')!.input.status).toBe('ok')
  })

  it('an unavailable module stores the section types of the playbook for it, so the gate keeps a required section open until a gap is documented', async () => {
    const { svc, puts } = setup({
      trackOver: { modules: ['board'] },
      sections: [moduleSection('board', 'open_cards_special'), moduleSection('minutes', 'open_action_items'), { ...moduleSection('board', 'open_cards'), required: false }],
      providers: { board: async () => Promise.reject(new Error('down')) },
    })
    await svc.refreshContributions(ACTOR, EVENT)
    expect(puts[0]!.input.status).toBe('unavailable')
    expect(puts[0]!.input.sections.map((s: any) => s.sectionType).sort()).toEqual(['open_cards', 'open_cards_special'])
    expect(puts[0]!.input.sections.every((s: any) => s.payload === undefined)).toBe(true)
  })

  it('the leaf refusing the write (the event is frozen) is not hidden', async () => {
    const frozen = new HandoverServiceError(409, 'frozen')
    const { svc } = setup({ trackOver: { modules: ['board'] }, providers: { board: async () => [result('board', 'open_cards')] }, putFailure: frozen })
    await expect(svc.refreshContributions(ACTOR, EVENT)).rejects.toBe(frozen)
  })

  it('the leaf of the tracks answering 404 for the track is passed on, not turned into an empty refresh', async () => {
    const gone = new HandoverServiceError(404, 'not_found')
    const svc = createContributions({
      events: { get: async () => ({ id: EVENT, trackId: TRACK }), putContributions: vi.fn() } as never,
      tracks: { get: async () => Promise.reject(gone), listSections: async () => [] } as never,
      provider: (() => undefined) as never,
      served: (async () => ({ served: true })) as never,
      now: () => NOW,
    })
    await expect(svc.refreshContributions(ACTOR, EVENT)).rejects.toBe(gone)
  })
})

describe('the steps a handover must complete', () => {
  const manifests = [
    { id: 'board', handover: { requiredSteps: [{ id: 'archive_cards', labelKey: 'x' }] } },
    { id: 'files', handover: { requiredSteps: [] } },
    { id: 'calendar' },
    { id: 'other', handover: { requiredSteps: [{ id: 'never', labelKey: 'y' }] } },
  ] as never

  it('are the required steps of the manifests of the selected modules only', () => {
    expect(requiredStepsFor(['board', 'files', 'calendar'], manifests)).toEqual([{ moduleId: 'board', stepId: 'archive_cards' }])
    expect(requiredStepsFor([], manifests)).toEqual([])
  })
})
