// @vitest-environment node
// Review Focus 4 (user management, U12b): the gate of the first-login auto-join is converted to the shared rights check and
// decides as before while the module is in shadow. (The other messaging sites are converted with their module's unit.)
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHECK_MAP, OLD_ROLES } from '@gremion/rights'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Role } from '$lib/auth/types'

const h = vi.hoisted(() => ({
  mode: 'shadow' as 'shadow' | 'decide',
  grants: new Set<string>(),
  asked: [] as { right: string; scope: unknown }[],
  logged: [] as { site: string; right: string; oldAllow: boolean; newAllow: boolean; tag: string }[],
  lookups: 0,
}))

vi.mock('$lib/server/rollout', () => ({ getRollout: async (key: string) => (key === 'roster.source' ? 'app' : h.mode) }))
vi.mock('$lib/rights/can', async (original) => ({
  ...(await original<typeof import('$lib/rights/can')>()),
  canStrict: async (_user: unknown, right: string, scope: unknown) => {
    h.asked.push({ right, scope })
    return h.grants.has(right)
  },
}))
vi.mock('$lib/rights/shadow', async (original) => ({
  ...(await original<typeof import('$lib/rights/shadow')>()),
  shadowLog: async (e: { site: string; right: string; oldAllow: boolean; newAllow: boolean; tag: string }) => {
    h.logged.push(e)
  },
}))
// the lookup of the person's units is the first thing behind the gate: counting it tells whether the gate let them through
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnitIdsForUser: async () => {
    h.lookups++
    return []
  },
}))
vi.mock('$lib/server/db', () => ({ getDb: () => () => Promise.resolve([]) }))
vi.mock('./backend', () => ({ getMessagesBackend: () => ({}) }))
vi.mock('./admin/room-admin', () => ({ getRoomArchiveMarker: async () => null }))

import { autoJoinOwnUnitRooms } from './auto-join'

const SITE = 'modules/messaging/app/lib/server/messages/auto-join.ts#fn:autoJoinOwnUnitRooms:1'
const entry = CHECK_MAP.find((c) => c.site === SITE)!
const passes = async (role: string): Promise<boolean> => {
  h.lookups = 0
  await autoJoinOwnUnitRooms({ id: 'u1', roles: [role as Role] }, async () => '@u:matrix.test', 'test')
  return h.lookups === 1
}
// the old gate of this site is "member or above": every old role but the guest and the auditor
const BEFORE: Record<string, boolean> = {
  guest: false, member: true, finance: true, 'council-admin': true, vorstand: true, 'it-admin': true, auditor: false,
}

beforeEach(() => {
  Object.assign(h, { mode: 'shadow', grants: new Set<string>(), asked: [], logged: [], lookups: 0 })
})

describe('the auto-join gate', () => {
  it('is in its file as the site of the check map, once, and tests no role by hand', () => {
    const src = readFileSync(resolve(fileURLToPath(new URL('.', import.meta.url)), 'auto-join.ts'), 'utf8')
    expect(src.split(`site: '${SITE}'`).length - 1).toBe(1)
    expect(src).not.toMatch(/hasRole\(/)
  })

  it.each(OLD_ROLES)('in shadow mode decides as before for %s', async (role) => {
    expect(await passes(role)).toBe(BEFORE[role])
  })

  it('logs one disagreement row for a member without the grant, and keeps the old answer', async () => {
    expect(await passes('member')).toBe(true)
    expect(h.logged).toEqual([expect.objectContaining({ site: SITE, right: entry.right, oldAllow: true, newAllow: false, tag: 'shadow' })])
    expect(h.asked).toEqual([{ right: 'messages.use', scope: 'customer' }])
  })

  it('in decide mode can() decides', async () => {
    h.mode = 'decide'
    expect(await passes('member')).toBe(false)
    h.grants = new Set(['messages.use'])
    expect(await passes('guest')).toBe(true)
  })
})
