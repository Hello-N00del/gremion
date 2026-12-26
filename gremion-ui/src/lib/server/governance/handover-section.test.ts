// @vitest-environment node
// 'minutes:handover-section': the open action items of the units' protocols and the resolutions passed in the
// term. WHO MAY READ a unit is decided in code with the one rule of governance/visibility.ts, per requested unit:
// an actor who may not see a requested unit in full gets a rejection, never an empty or a thinned answer, so a
// non-public protocol never reaches someone who could not open it in the minutes and a denial is never read as
// "nothing open". The unit filter itself is proven on a real database in handover-section.integration.test.ts.
import { describe, expect, it, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  actionRows: [] as unknown[],
  resolutionRows: [] as unknown[],
  calls: [] as { text: string; values: unknown[] }[],
  dbError: null as Error | null,
  /** The visibility of the units the stand-in database knows; a unit that is not listed does not exist. */
  units: {} as Record<string, 'all_members' | 'committee_only'>,
  getOrgUnitIdsForUser: vi.fn(),
  isMemberOf: vi.fn(),
}))
vi.mock('../db', () => ({
  getDb: () => async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?')
    h.calls.push({ text, values })
    if (h.dbError) throw h.dbError
    if (text.includes('FROM org_units')) {
      const asked = values[0] as string[]
      return Object.entries(h.units).filter(([id]) => asked.includes(id)).map(([id, visibility]) => ({ id, visibility }))
    }
    return text.includes('protocol_action_items') ? h.actionRows : h.resolutionRows
  },
}))
vi.mock('./org-units-db', () => ({ getOrgUnitIdsForUser: h.getOrgUnitIdsForUser, isMemberOf: h.isMemberOf }))

import { minutesHandoverSection } from './handover-section'
import type { HandoverSectionRequest } from '$lib/server/modules/runtime-registry'

const UNIT_A = '0192f0c4-1111-7000-8000-00000000000a'
const UNIT_B = '0192f0c4-1111-7000-8000-00000000000b'
const REQ = { orgUnitIds: [UNIT_A], at: '2026-12-06', actorUserId: 'user-alice' }

interface Row {
  id: string; text: string; assignee: string | null; dueDate: string | null; committeeId: string
  protocolTitle: string; meetingDate: string
}
const row = (id: string, over: Partial<Row> = {}): Row => ({
  id, text: `Text ${id}`, assignee: null, dueDate: null, committeeId: UNIT_A,
  protocolTitle: 'Sitzung 12', meetingDate: '2026-05-12', ...over,
})

const section = async (req: HandoverSectionRequest = REQ) => {
  const [open, resolutions] = await minutesHandoverSection(req)
  return { open: open!, resolutions: resolutions! }
}

describe('minutesHandoverSection', () => {
  beforeEach(() => {
    h.actionRows = []
    h.resolutionRows = []
    h.calls = []
    h.dbError = null
    h.units = { [UNIT_A]: 'all_members', [UNIT_B]: 'all_members' }
    h.getOrgUnitIdsForUser.mockReset().mockResolvedValue([UNIT_A])
    h.isMemberOf.mockReset().mockResolvedValue(true)
  })

  it('answers with both section types, always, even for no units, without touching the database', async () => {
    const empty = await minutesHandoverSection({ ...REQ, orgUnitIds: [] })
    expect(empty).toEqual([
      { moduleId: 'minutes', sectionType: 'open_action_items', items: [], totalCount: 0, truncated: false, link: null },
      { moduleId: 'minutes', sectionType: 'resolutions_in_term', items: [], totalCount: 0, truncated: false, link: null },
    ])
    expect(h.calls).toEqual([])
    const none = await section()
    expect([none.open.sectionType, none.resolutions.sectionType]).toEqual(['open_action_items', 'resolutions_in_term'])
    expect([none.open.totalCount, none.resolutions.totalCount]).toEqual([0, 0])
  })

  it('maps an action item and a resolution to items', async () => {
    h.actionRows = [row('ai1', { text: 'Raum buchen', assignee: 'user-bob', dueDate: '2027-01-31' })]
    h.resolutionRows = [row('r1', { text: 'Der Haushalt wird beschlossen.' })]
    const { open, resolutions } = await section()
    expect(open).toMatchObject({ moduleId: 'minutes', sectionType: 'open_action_items', totalCount: 1, truncated: false, link: null })
    expect(open.items).toEqual([{
      id: 'ai1', title: 'Raum buchen', detail: 'Sitzung 12 (12.05.2026)', dueDate: '2027-01-31', assignee: 'user-bob',
    }])
    expect(resolutions.items).toEqual([{
      id: 'r1', title: 'Der Haushalt wird beschlossen.', detail: 'Sitzung 12 (12.05.2026)', dueDate: null, assignee: null,
    }])
  })

  it('asks the database for the units, for not-completed items, for passed resolutions, and for the term as a window', async () => {
    h.getOrgUnitIdsForUser.mockResolvedValue([UNIT_A, UNIT_B])
    await section({ ...REQ, orgUnitIds: [UNIT_A, UNIT_A, 'not-a-uuid', UNIT_B] })
    const actions = h.calls.find((c) => c.text.includes('protocol_action_items'))
    const resolutions = h.calls.find((c) => c.text.includes('protocol_resolutions'))
    expect(actions!.text).toMatch(/completed\s*=\s*false/)
    expect(actions!.values).toContainEqual([UNIT_A, UNIT_B])
    expect(resolutions!.text).toMatch(/result\s*=\s*'passed'/)
    // only PUBLISHED protocols: the Beschlussbuch's definition (protocols-db listBeschluesse); the open action items stay as they are
    expect(resolutions!.text).toMatch(/p\.status\s*=\s*'published'/)
    expect(actions!.text).not.toMatch(/status\s*=\s*'published'/)
    expect(resolutions!.values).toContainEqual([UNIT_A, UNIT_B])
    // twelve months before the date, up to and including the date
    expect(resolutions!.values).toContain('2025-12-06')
    expect(resolutions!.values).toContain('2026-12-06')
  })

  it('reads a unit id in upper case as the same unit: the answer is not silently empty', async () => {
    h.actionRows = [row('ai1')]
    const upper = UNIT_A.toUpperCase()
    const { open } = await section({ ...REQ, orgUnitIds: [upper] })
    expect(open.items.map((i) => i.id)).toEqual(['ai1'])
    expect(h.calls.find((c) => c.text.includes('protocol_action_items'))!.values).toContainEqual([UNIT_A])
  })

  it('takes the term start from the request when it has one', async () => {
    await section({ ...REQ, termFrom: '2026-03-01' })
    expect(h.calls.find((c) => c.text.includes('protocol_resolutions'))!.values).toContain('2026-03-01')
    await expect(minutesHandoverSection({ ...REQ, termFrom: 'spring' })).rejects.toThrow(/termFrom/)
  })

  it('rejects a date it cannot read', async () => {
    await expect(minutesHandoverSection({ ...REQ, at: 'soon' })).rejects.toThrow(/at/)
  })

  it('clips a long text and keeps the first 200 of 250 resolutions with the real count', async () => {
    h.actionRows = [row('long', { text: 'x'.repeat(500) })]
    h.resolutionRows = Array.from({ length: 250 }, (_, i) => row(`r${i}`, { text: `Beschluss ${String(i).padStart(3, '0')}` }))
    const { open, resolutions } = await section()
    expect(open.items[0]!.title.length).toBeLessThanOrEqual(200)
    expect(open.items[0]!.title.endsWith('…')).toBe(true)
    expect(resolutions.items).toHaveLength(200)
    expect(resolutions.totalCount).toBe(250)
    expect(resolutions.truncated).toBe(true)
  })

  describe('visibility: an actor who may not read a requested unit gets a rejection, not an empty answer', () => {
    const closed = () => { h.units[UNIT_A] = 'committee_only' }
    const denied = /may not read the minutes of unit/

    it('a member of the unit sees everything of it, a committee-only unit included', async () => {
      closed()
      h.actionRows = [row('ai1')]
      h.resolutionRows = [row('r1')]
      const { open, resolutions } = await section()
      expect([open.items.length, resolutions.items.length]).toEqual([1, 1])
    })

    it('rejects for someone who is not a member of a committee-only unit that holds open items', async () => {
      closed()
      h.getOrgUnitIdsForUser.mockResolvedValue([UNIT_B])
      h.actionRows = [row('ai1')]
      h.resolutionRows = [row('r1')]
      await expect(section({ ...REQ, actorRoles: ['member'] })).rejects.toThrow(denied)
      // the same rejection with nothing in it: the call does not say whether hidden rows exist
      h.actionRows = []
      h.resolutionRows = []
      await expect(section({ ...REQ, actorRoles: ['member'] })).rejects.toThrow(denied)
    })

    it('rejects for a guest who is not a member, even of an all-members unit', async () => {
      h.getOrgUnitIdsForUser.mockResolvedValue([])
      h.actionRows = [row('ai1')]
      await expect(section({ ...REQ, actorRoles: ['guest'] })).rejects.toThrow(denied)
    })

    it('rejects for a member of the realm who is not on the roster of an all-members unit: its drafts are not theirs', async () => {
      h.getOrgUnitIdsForUser.mockResolvedValue([])
      h.actionRows = [row('a'), row('b')]
      await expect(section({ ...REQ, actorRoles: ['member'] })).rejects.toThrow(denied)
      expect(h.calls.some((c) => c.text.includes('protocol_action_items'))).toBe(false)
      // the same rejection with nothing in it: the call does not say whether there are drafts
      h.actionRows = []
      await expect(section({ ...REQ, actorRoles: ['member'] })).rejects.toThrow(denied)
    })

    it('a member on the roster of an all-members unit sees everything of it', async () => {
      h.actionRows = [row('a'), row('b')]
      const { open } = await section({ ...REQ, actorRoles: ['member'] })
      expect(open.items.map((i) => i.id).toSorted()).toEqual(['a', 'b'])
    })

    it('knowing no roles never widens access: an actor without roles who is no member is refused', async () => {
      h.getOrgUnitIdsForUser.mockResolvedValue([])
      h.actionRows = [row('ai1')]
      await expect(section()).rejects.toThrow(denied)
    })

    it('a council admin sees everything of the units without being a member, and no membership is read', async () => {
      closed()
      h.getOrgUnitIdsForUser.mockResolvedValue([])
      h.actionRows = [row('ai1')]
      h.resolutionRows = [row('r1')]
      const { open, resolutions } = await section({ ...REQ, actorRoles: ['council-admin'] })
      expect([open.items.length, resolutions.items.length]).toEqual([1, 1])
      expect(h.getOrgUnitIdsForUser).not.toHaveBeenCalled()
    })

    it('decides per unit: a member of A who asks for A and the closed unit B is refused as a whole, and asks nothing', async () => {
      h.units[UNIT_B] = 'committee_only'
      h.actionRows = [row('a1'), row('b1', { committeeId: UNIT_B })]
      await expect(section({ ...REQ, orgUnitIds: [UNIT_A, UNIT_B] })).rejects.toThrow(UNIT_B)
      expect(h.calls.some((c) => c.text.includes('protocol_action_items'))).toBe(false)
    })

    it('drops a row of a unit that was not asked for, even if the database hands one over', async () => {
      h.getOrgUnitIdsForUser.mockResolvedValue([UNIT_A, UNIT_B])
      h.actionRows = [row('a1'), row('b1', { committeeId: UNIT_B })]
      h.resolutionRows = [row('rb', { committeeId: UNIT_B })]
      const { open, resolutions } = await section()
      expect(open.items.map((i) => i.id)).toEqual(['a1'])
      expect(resolutions.items).toEqual([])
    })

    it('a requested unit that does not exist holds nothing and is not a denial', async () => {
      h.units = {}
      const { open, resolutions } = await section()
      expect([open.totalCount, resolutions.totalCount]).toEqual([0, 0])
    })

    it('rejects when the membership cannot be read: never an answer built from a guess', async () => {
      h.getOrgUnitIdsForUser.mockRejectedValue(new Error('database down'))
      h.actionRows = [row('ai1')]
      await expect(section()).rejects.toHaveProperty('message', 'database down')
    })
  })

  it('rejects when the database fails, never answering empty for it', async () => {
    h.dbError = new Error('minutes database down')
    await expect(section()).rejects.toThrow('minutes database down')
  })
})
