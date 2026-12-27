// Deleting a card somebody else created asks for a recent sign-in; an own card does not. "Own" is the card's
// created_by.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.stubEnv('BOARD_BACKEND', 'inprocess')
afterAll(() => vi.unstubAllEnvs())

const { deleteCard, deckFor } = vi.hoisted(() => ({ deleteCard: vi.fn(), deckFor: vi.fn() }))

vi.mock('$lib/server/board/scope', () => ({ resolveBoardOrgUnitScope: async () => ['ou-1'] }))
vi.mock('$lib/server/governance/org-units-db', () => ({ isMemberOf: vi.fn() }))
vi.mock('$lib/server/board/board-db', () => ({
  boardDb: { getBoard: async () => ({ id: 'b1', org_unit_id: 'ou-1' }), deckFor, deleteCard },
}))
import { DELETE } from './[id]/cards/+server'

const now = () => Math.floor(Date.now() / 1000)
const del = (signInAt: number) => {
  const user = { id: 'u1', roles: ['member'], loa: 1, authTime: 0, signInAt }
  return DELETE({
    params: { id: 'b1' },
    url: new URL('http://x/api/board/b1/cards?cardId=c1'),
    request: new Request('http://x', { method: 'DELETE' }),
    locals: { user, auth: async () => ({ user }) },
  } as never)
}
const createdBy = (id: string | null) =>
  deckFor.mockResolvedValue({ board: { id: 'b1', org_unit_id: 'ou-1' }, stacks: [], cards: [{ id: 'c1', created_by: id }] })

beforeEach(() => {
  vi.clearAllMocks()
  deleteCard.mockResolvedValue(true)
})

describe('deleting a card', () => {
  it.each([['someone else', 'u2'], ['nobody known', null]])("asks to sign in again for a card of %s, and deletes nothing", async (_, by) => {
    createdBy(by)
    const res = await del(now() - 3600)
    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe('SIGN_IN_AGAIN')
    expect(deleteCard).not.toHaveBeenCalled()
  })

  it("deletes another person's card right after a sign-in", async () => {
    createdBy('u2')
    expect((await del(now() - 5)).status).toBe(200)
    expect(deleteCard).toHaveBeenCalledWith('c1')
  })

  it('never asks for an own card', async () => {
    createdBy('u1')
    expect((await del(now() - 3600)).status).toBe(200)
    expect(deleteCard).toHaveBeenCalledWith('c1')
  })
})
