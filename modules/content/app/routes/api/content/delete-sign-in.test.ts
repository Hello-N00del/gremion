// Deleting another person's post, a distribution list, a list member or a news entry asks for a recent sign-in.
// An own post is not asked.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'

const h = vi.hoisted(() => ({
  getPost: vi.fn(),
  deletePost: vi.fn(),
  deleteMailingList: vi.fn(),
  removeListMember: vi.fn(),
  getNewsPostById: vi.fn(),
  deleteNewsPost: vi.fn(),
}))

vi.mock('$lib/server/content/backend/resolve', () => ({ resolveContentBackendOr503: () => h }))
vi.mock('$lib/server/content/route-auth', () => ({
  requireContentRead: vi.fn(),
  requireContentAuthor: vi.fn(),
  requireContentPublish: vi.fn(),
  requireContentPublishInstagram: vi.fn(),
}))
vi.mock('$lib/server/content/ids', () => ({ requireContentId: (id: string) => id }))
vi.mock('$lib/server/news/news-db', () => ({
  getNewsPostById: h.getNewsPostById,
  deleteNewsPost: h.deleteNewsPost,
  updateNewsBodyHtml: vi.fn(),
  publishNewsPost: vi.fn(),
  unpublishNewsPost: vi.fn(),
}))

const post = await import('./posts/[id]/+server')
const list = await import('./lists/[id]/+server')
const member = await import('./lists/[id]/members/[memberId]/+server')
const news = await import('../news/[id]/+server')

const now = () => Math.floor(Date.now() / 1000)
const locals = (signInAt: number) => {
  const user = { id: 'u-admin', roles: [Role.CouncilAdmin], loa: 1, authTime: 0, signInAt }
  return { user, auth: async () => ({ user }) }
}
const stale = () => locals(now() - 3600)
const fresh = () => locals(now() - 5)
const call = (handler: unknown, params: Record<string, string>, who: object) =>
  (handler as (e: unknown) => Promise<Response>)({ params, locals: who })

async function refused(res: Response) {
  expect(res.status).toBe(403)
  expect(((await res.json()) as { code: string }).code).toBe('SIGN_IN_AGAIN')
}

beforeEach(() => {
  vi.clearAllMocks()
  h.getPost.mockResolvedValue({ id: 'p1', created_by: 'u-other' })
  h.getNewsPostById.mockResolvedValue({ id: 3 })
})

describe.each([
  ['a distribution list', list.DELETE, { id: 'l1' }, h.deleteMailingList],
  ['a list member', member.DELETE, { id: 'l1', memberId: 'm1' }, h.removeListMember],
  ['a news entry', news.DELETE, { id: '3' }, h.deleteNewsPost],
  ["another person's post", post.DELETE, { id: 'p1' }, h.deletePost],
] as const)('deleting %s', (_, handler, params, write) => {
  it('asks to sign in again when the sign-in is old, and deletes nothing', async () => {
    await refused(await call(handler, params, stale()))
    expect(write).not.toHaveBeenCalled()
  })

  it('goes ahead right after a sign-in', async () => {
    expect((await call(handler, params, fresh())).status).toBe(200)
    expect(write).toHaveBeenCalled()
  })
})

describe('deleting an own post', () => {
  it('never asks', async () => {
    h.getPost.mockResolvedValue({ id: 'p1', created_by: 'u-admin' })
    expect((await call(post.DELETE, { id: 'p1' }, stale())).status).toBe(200)
    expect(h.deletePost).toHaveBeenCalledWith('p1')
  })
})
