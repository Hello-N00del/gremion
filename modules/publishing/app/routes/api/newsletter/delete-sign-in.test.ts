// Deleting a newsletter list or one of its members asks for a recent sign-in.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth'

const h = vi.hoisted(() => ({ deleteMailingList: vi.fn(), deleteMember: vi.fn() }))
vi.mock('$lib/server/newsletter/backend/resolve', () => ({ resolveNewsletterBackendOr503: () => h }))

const list = await import('./lists/[id]/+server')
const member = await import('./lists/[id]/members/[memberId]/+server')

const now = () => Math.floor(Date.now() / 1000)
const locals = (signInAt: number) => ({ user: { id: 'u-fin', roles: [Role.Finance], loa: 1, authTime: 0, signInAt } })
const call = (handler: unknown, params: Record<string, string>, who: object) =>
  (handler as (e: unknown) => Promise<Response>)({ params, locals: who })

beforeEach(() => vi.clearAllMocks())

describe.each([
  ['a list', list.DELETE, { id: '1' }, h.deleteMailingList],
  ['a list member', member.DELETE, { id: '1', memberId: '2' }, h.deleteMember],
] as const)('deleting %s', (_, handler, params, write) => {
  it('asks to sign in again when the sign-in is old, and deletes nothing', async () => {
    const res = await call(handler, params, locals(now() - 3600))
    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe('SIGN_IN_AGAIN')
    expect(write).not.toHaveBeenCalled()
  })

  it('goes ahead right after a sign-in', async () => {
    expect((await call(handler, params, locals(now() - 5))).status).toBe(200)
    expect(write).toHaveBeenCalled()
  })
})
