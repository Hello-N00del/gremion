// @vitest-environment node
// 'board:handover-section': the open cards of the boards of the units a handover is bound to, read through
// the routed board backend (the kernel tables or the board module's own database).
import { describe, expect, it, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  listBoardsForOrgUnits: vi.fn(),
  deckFor: vi.fn(),
  getBoardBackend: vi.fn(),
  resolveScope: vi.fn(),
}))
vi.mock('./backend', () => ({ getBoardBackend: h.getBoardBackend }))
vi.mock('./scope', () => ({ resolveBoardOrgUnitScope: h.resolveScope }))

import { boardHandoverSection } from './handover-section'

const UNIT_A = '0192f0c4-1111-7000-8000-00000000000a'
const UNIT_B = '0192f0c4-1111-7000-8000-00000000000b'
const REQ = { orgUnitIds: [UNIT_A], at: '2026-12-06', actorUserId: 'user-alice' }

const board = (id: string, orgUnitId: string, archived = false) => ({
  id, org_unit_id: orgUnitId, name: `Board ${id}`, archived, created_at: new Date('2026-01-01'),
})
const stack = (id: string, boardId: string, name: string) => ({ id, board_id: boardId, name, sort_order: 0 })
const card = (id: string, stackId: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, stack_id: stackId, title, description: 'beschreibung', assignee_keycloak_id: null, due_date: null,
  label: null, sort_order: 0, protocol_action_item_id: null, created_by: null, created_at: new Date('2026-01-01'), ...extra,
})

/** Two boards in two units; the backend answers for exactly the units it is asked about. */
function fixture() {
  const boards = [board('b-a', UNIT_A), board('b-b', UNIT_B)]
  const decks: Record<string, unknown> = {
    'b-a': {
      board: boards[0],
      stacks: [stack('s-a1', 'b-a', 'Offen'), stack('s-a2', 'b-a', 'Erledigt')],
      cards: [
        card('c1', 's-a1', 'Semesterfahrt planen', { due_date: '2027-02-01', assignee_keycloak_id: 'user-bob' }),
        card('c2', 's-a2', 'Alte Aufgabe'),
        card('c3', 's-a1', 'Raum buchen'),
      ],
    },
    'b-b': { board: boards[1], stacks: [stack('s-b1', 'b-b', 'Offen')], cards: [card('c4', 's-b1', 'Fremde Karte')] },
  }
  h.listBoardsForOrgUnits.mockImplementation(async (ids: string[]) => boards.filter((b) => ids.includes(b.org_unit_id)))
  h.deckFor.mockImplementation(async (id: string) => decks[id])
}

describe('boardHandoverSection', () => {
  beforeEach(() => {
    h.listBoardsForOrgUnits.mockReset()
    h.deckFor.mockReset()
    // The actor may see both units unless a test narrows it: the scope is the board page's own rule.
    h.resolveScope.mockReset().mockResolvedValue([UNIT_A, UNIT_B])
    h.getBoardBackend.mockReset().mockReturnValue({ listBoardsForOrgUnits: h.listBoardsForOrgUnits, deckFor: h.deckFor })
  })

  it('returns open cards of the unit only', async () => {
    fixture()
    const result = await boardHandoverSection(REQ)
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ moduleId: 'board', sectionType: 'open_cards', totalCount: 2, truncated: false, link: null })
    expect(result[0]!.items.map((i) => i.id)).toEqual(['c1', 'c3'])
    expect(h.listBoardsForOrgUnits).toHaveBeenCalledWith([UNIT_A])
    expect(h.deckFor).not.toHaveBeenCalledWith('b-b')
  })

  it('maps a card to an item with its due date, assignee id and board and column, never its description', async () => {
    fixture()
    const [section] = await boardHandoverSection(REQ)
    expect(section!.items[0]).toEqual({
      id: 'c1', title: 'Semesterfahrt planen', detail: 'Board b-a: Offen', dueDate: '2027-02-01', assignee: 'user-bob',
    })
    expect(JSON.stringify(section)).not.toContain('beschreibung')
  })

  it('leaves out cards of the finished columns by their names, both Erledigt and Veroeffentlicht', async () => {
    const b = board('b-x', UNIT_A)
    h.listBoardsForOrgUnits.mockResolvedValue([b])
    h.deckFor.mockResolvedValue({
      board: b,
      stacks: [stack('s1', 'b-x', 'Offen'), stack('s2', 'b-x', 'Erledigt'), stack('s3', 'b-x', 'Veröffentlicht'), stack('s4', 'b-x', 'Wartet')],
      cards: [card('o', 's1', 'offen'), card('e', 's2', 'erledigt'), card('v', 's3', 'veroeffentlicht'), card('w', 's4', 'wartet')],
    })
    const [section] = await boardHandoverSection(REQ)
    expect(section!.items.map((i) => i.id).toSorted()).toEqual(['o', 'w'])
  })

  it('keeps the first 200 of 250 open cards and the real count', async () => {
    const b = board('b-big', UNIT_A)
    h.listBoardsForOrgUnits.mockResolvedValue([b])
    h.deckFor.mockResolvedValue({
      board: b,
      stacks: [stack('s1', 'b-big', 'Offen')],
      cards: Array.from({ length: 250 }, (_, i) => card(`c${i}`, 's1', `Karte ${String(i).padStart(3, '0')}`)),
    })
    const [section] = await boardHandoverSection(REQ)
    expect(section!.items).toHaveLength(200)
    expect(section!.totalCount).toBe(250)
    expect(section!.truncated).toBe(true)
  })

  it('answers with no items and does not touch the backend for no units', async () => {
    const result = await boardHandoverSection({ ...REQ, orgUnitIds: [] })
    expect(result).toEqual([{ moduleId: 'board', sectionType: 'open_cards', items: [], totalCount: 0, truncated: false, link: null }])
    expect(h.getBoardBackend).not.toHaveBeenCalled()
    expect(h.listBoardsForOrgUnits).not.toHaveBeenCalled()
  })

  it('skips archived boards, which the board page does not show either', async () => {
    const archived = board('b-old', UNIT_A, true)
    h.listBoardsForOrgUnits.mockResolvedValue([archived])
    const [section] = await boardHandoverSection(REQ)
    expect(section!.items).toEqual([])
    expect(h.deckFor).not.toHaveBeenCalled()
  })

  it('never returns a card of a unit that was not asked for, even if the backend hands one over', async () => {
    const stray = board('b-stray', UNIT_B)
    h.listBoardsForOrgUnits.mockResolvedValue([stray])
    const [section] = await boardHandoverSection(REQ)
    expect(section!.items).toEqual([])
    expect(h.deckFor).not.toHaveBeenCalled()
  })

  it('rejects when the backend fails: an unanswered question is never read as no cards', async () => {
    h.listBoardsForOrgUnits.mockRejectedValue(new Error('tenant_not_provisioned'))
    await expect(boardHandoverSection(REQ)).rejects.toHaveProperty('message', 'tenant_not_provisioned')
    fixture()
    h.deckFor.mockRejectedValueOnce(new Error('board database blocked'))
    await expect(boardHandoverSection(REQ)).rejects.toHaveProperty('message', 'board database blocked')
  })

  it('keeps a due date whatever form the driver hands over: a Date from the kernel pool, a day, a timestamp', async () => {
    const b = board('b-d', UNIT_A)
    h.listBoardsForOrgUnits.mockResolvedValue([b])
    h.deckFor.mockResolvedValue({
      board: b,
      stacks: [stack('s1', 'b-d', 'Offen')],
      cards: [
        card('date', 's1', 'A', { due_date: new Date('2027-02-01T00:00:00Z') }),
        card('day', 's1', 'B', { due_date: '2027-03-01' }),
        card('stamp', 's1', 'C', { due_date: '2027-04-01T00:00:00.000Z' }),
        card('none', 's1', 'D', { due_date: null }),
        card('bad', 's1', 'E', { due_date: new Date('nonsense') }),
      ],
    })
    const [section] = await boardHandoverSection(REQ)
    const due = Object.fromEntries(section!.items.map((i) => [i.id, i.dueDate]))
    expect(due).toEqual({ date: '2027-02-01', day: '2027-03-01', stamp: '2027-04-01', none: null, bad: null })
    // The cut at 200 depends on the order, which depends on the dates being read.
    expect(section!.items.map((i) => i.id).slice(0, 3)).toEqual(['date', 'day', 'stamp'])
  })

  describe('visibility: the actor gets only the units the board page would show them', () => {
    it('rejects when one of the requested units is outside the actor scope: a denial is never a count of zero', async () => {
      fixture()
      h.resolveScope.mockResolvedValue([UNIT_B])
      await expect(boardHandoverSection({ ...REQ, orgUnitIds: [UNIT_A, UNIT_B] })).rejects.toThrow(UNIT_A)
      expect(h.getBoardBackend).not.toHaveBeenCalled()
      expect(h.listBoardsForOrgUnits).not.toHaveBeenCalled()
    })

    it('rejects when the actor belongs to none of the units, though the units hold open cards', async () => {
      fixture()
      h.resolveScope.mockResolvedValue([UNIT_B])
      await expect(boardHandoverSection(REQ)).rejects.toThrow(/may not read the boards of unit/)
      expect(h.getBoardBackend).not.toHaveBeenCalled()
      expect(h.listBoardsForOrgUnits).not.toHaveBeenCalled()
    })

    it('asks for all requested units when the actor may see all of them', async () => {
      fixture()
      const [section] = await boardHandoverSection({ ...REQ, orgUnitIds: [UNIT_A, UNIT_B] })
      expect(h.resolveScope).toHaveBeenCalledWith({ userId: 'user-alice', roles: [] })
      expect(h.listBoardsForOrgUnits).toHaveBeenCalledWith([UNIT_A, UNIT_B])
      expect(section!.items.map((i) => i.id).toSorted()).toEqual(['c1', 'c3', 'c4'])
    })

    it('hands the actor roles to the scope, so an it-admin sees all, and none when the request has none', async () => {
      fixture()
      await boardHandoverSection({ ...REQ, actorRoles: ['it-admin'] })
      expect(h.resolveScope).toHaveBeenCalledWith({ userId: 'user-alice', roles: ['it-admin'] })
    })

    it('rejects when the scope lookup fails: never an answer for an actor that could not be checked', async () => {
      fixture()
      h.resolveScope.mockRejectedValue(new Error('membership lookup failed'))
      await expect(boardHandoverSection(REQ)).rejects.toHaveProperty('message', 'membership lookup failed')
      expect(h.listBoardsForOrgUnits).not.toHaveBeenCalled()
    })
  })
})
