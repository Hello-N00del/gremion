// Deleting a poll asks for a recent sign-in.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'

const h = vi.hoisted(() => ({ getPoll: vi.fn(), deletePoll: vi.fn(), referenced: vi.fn() }))
vi.mock('$lib/server/polls/polls-client', () => ({
  createPollsClient: vi.fn(),
  NextcloudPollsClient: { getPoll: h.getPoll, deletePoll: h.deletePoll, closePoll: vi.fn() },
}))
vi.mock('$lib/server/protocols/protocol-db', () => ({ protocolReferencesPoll: h.referenced }))
vi.mock('$lib/server/polls/tenant-scope', () => ({ pollAccessStatus: () => null }))
vi.mock('$lib/server/polls/running-polls-cache', () => ({ forgetRunningPolls: vi.fn() }))

const { DELETE } = await import('./[id]/+server')

const now = () => Math.floor(Date.now() / 1000)
const del = (signInAt: number) => {
  const user = { id: 'u-admin', roles: [Role.CouncilAdmin], loa: 1, authTime: 0, signInAt }
  return DELETE({ params: { id: '7' }, locals: { user, auth: async () => ({ user }) } } as never)
}

beforeEach(() => {
  vi.clearAllMocks()
  h.referenced.mockResolvedValue(false)
})

describe('deleting a poll', () => {
  it('asks to sign in again when the sign-in is old, and deletes nothing', async () => {
    const res = await del(now() - 3600)
    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe('SIGN_IN_AGAIN')
    expect(h.deletePoll).not.toHaveBeenCalled()
  })

  it('goes ahead right after a sign-in', async () => {
    expect((await del(now() - 5)).status).toBe(200)
    expect(h.deletePoll).toHaveBeenCalledWith(7)
  })
})
