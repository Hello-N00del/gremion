// @vitest-environment node
// The member administration routes that end or take back something (offices in bulk, a grant, a role, an invitation) ask for a recent sign-in after
// the right check and before the write. The routes and flows are real; the right decision, the model reads and the write are stood in for.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ commit: vi.fn(), authorise: vi.fn(), revokeWrite: vi.fn() }))

vi.mock('$lib/server/rollout', async (orig) => ({ ...(await orig<object>()), getRolloutFresh: async () => 'kernel' }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/rate-limit', () => ({ requireInviteRateLimit: () => null }))
vi.mock('$lib/server/members-admin/flow', async (orig) => ({ ...(await orig<object>()), commit: h.commit }))
vi.mock('$lib/server/members-admin/audit', async (orig) => ({ ...(await orig<object>()), audit: async () => true, customerScopeId: async () => 'administration' }))
vi.mock('$lib/server/members-admin/scope', async (orig) => ({
  ...(await orig<object>()),
  authorise: h.authorise,
  scopeIdOf: async () => 'administration',
  locateGrant: async (id: string) => ({ scope: 'customer', row: { grantId: id, kind: 'capability', key: 'idt.members.view', appUnitId: null, state: 'active' } }),
  locateRole: async (key: string) => ({ scope: 'customer', row: { roleKey: key, ownerAppUnitId: null } }),
}))
vi.mock('$lib/server/roster/ids', async (orig) => ({
  ...(await orig<object>()),
  rosterRead: async () => [{ tenure_id: '00000000-0000-4000-8000-000000000001', app_unit_id: '00000000-0000-4000-8000-0000000000a1' }],
}))
// the invite flow has its own tests (invite.test.ts); here only what the route hands to it
vi.mock('$lib/server/members-admin/invite', () => ({
  revokeInvite: async (_actor: unknown, _id: string, _site: string, confirm?: () => Response | null) => {
    const { InviteSignInAgain } = await import('$lib/server/members-admin/invite-errors')
    const again = confirm?.()
    if (again) throw new InviteSignInAgain(again)
    h.revokeWrite()
    return { inviteId: 'i', accountDisabled: false, warnings: [] }
  },
}))

import { POST as endBulk } from './tenures/end-bulk/+server'
import { POST as revokeGrant } from './grants/[id]/revoke/+server'
import { POST as retireRole } from './roles/[key]/retire/+server'
import { POST as revokeInvitation } from '../members/invite/[id]/revoke/+server'

const ID = '00000000-0000-4000-8000-000000000001'
const user = (signedInAgo: number) => ({ id: 'u-admin', roles: ['council-admin'], groups: [], loa: 1, authTime: 0, signInAt: Math.floor(Date.now() / 1000) - signedInAgo })
const event = (signedInAgo: number, params: Record<string, string>, body?: unknown) =>
  ({
    locals: { user: user(signedInAgo) },
    params,
    request: new Request('http://localhost/x', { method: 'POST', ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) }),
  }) as never

const ROUTES = [
  ['ending offices in bulk', endBulk, {}, { tenureIds: [ID], now: true, basis: { kind: 'decision', note: 'end of term' } }],
  ['taking back a grant', revokeGrant, { id: ID }, undefined],
  ['retiring a role', retireRole, { key: 'cr_000000000000' }, undefined],
] as const

beforeEach(() => {
  h.authorise.mockReset().mockResolvedValue(null)
  h.commit.mockReset().mockResolvedValue({ ok: false, response: new Response(null, { status: 299 }), code: 'x' })
  h.revokeWrite.mockReset()
})

describe.each(ROUTES)('%s asks for a recent sign-in', (_name, route, params, body) => {
  it('an old sign-in answers 403 SIGN_IN_AGAIN and writes nothing', async () => {
    const res = await route(event(900, params, body))
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe('SIGN_IN_AGAIN')
    expect(h.commit).not.toHaveBeenCalled()
  })

  it('a recent sign-in goes on to the write', async () => {
    expect((await route(event(5, params, body))).status).toBe(299)
    expect(h.commit).toHaveBeenCalledTimes(1)
  })

  it('without the right an old sign-in gets the plain refusal, no sign-in prompt', async () => {
    h.authorise.mockResolvedValue({ code: 'forbidden', scopeId: 'administration' })
    const res = await route(event(900, params, body))
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe('forbidden')
    expect(h.commit).not.toHaveBeenCalled()
  })
})

describe('taking back an invitation asks for a recent sign-in', () => {
  it('an old sign-in answers 403 SIGN_IN_AGAIN', async () => {
    const res = await revokeInvitation(event(900, { id: ID }))
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe('SIGN_IN_AGAIN')
    expect(h.revokeWrite).not.toHaveBeenCalled()
  })

  it('a recent sign-in takes it back', async () => {
    expect((await revokeInvitation(event(5, { id: ID }))).status).toBe(200)
    expect(h.revokeWrite).toHaveBeenCalledTimes(1)
  })
})
