// @vitest-environment node
// The realm-role projection of the member import and the roster adoption: a logout that a run could not carry out is noted in the audit trail, and
// the next run of the command ends the sessions, although no role is left to remove by then. Real projection; the model read, the trail and Keycloak
// are stood in for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectionKc } from '$lib/server/roster/realm-projection'

vi.mock('$lib/server/roster/kernel-read', () => ({ kernelRead: async () => ({ idp_subject: 'subject', account_state: 'active', admin_roles: [], placed: false }) }))

import { projectWithFollowUp, sessionTrail } from './project-roles'

const SAVED = { ...sessionTrail }
let trail: string[]
let down: boolean
let held: Set<string>
let logouts: number

/** `down`: ending sessions fails from the moment a role was removed. */
const kc = {
  listRealmRoles: async () => [{ id: 'r1', name: 'it-admin' }],
  listUserRoles: async () => [...held].map((name) => ({ id: 'r1', name })),
  listDirectRealmRoles: async () => [...held].map((name) => ({ id: 'r1', name })),
  assignRoles: async () => undefined,
  removeRealmRoles: async () => {
    held.clear()
  },
  addRequiredActions: async () => undefined,
  hasOtpCredential: async () => true,
  logoutUser: async () => {
    if (down && held.size === 0) throw new Error('directory down')
    logouts += 1
  },
} as unknown as ProjectionKc

const run = () => projectWithFollowUp('person', { kc, mode: 'shadow', retryDelayMs: 0 })

beforeEach(() => {
  trail = []
  down = false
  held = new Set()
  logouts = 0
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  sessionTrail.latest = async () => trail.at(-1) ?? null
  sessionTrail.record = async (personId, result) => void trail.push(`scope:${personId}:${result}`)
})
afterEach(() => {
  Object.assign(sessionTrail, SAVED)
  vi.restoreAllMocks()
})

describe('a run again after the sessions could not be ended', () => {
  const failOnce = async () => {
    held = new Set(['it-admin'])
    down = true
    await expect(run()).rejects.toMatchObject({ code: 'sessions_not_ended' })
    logouts = 0
  }

  it('ends them although no role is left to remove, and only until that succeeded', async () => {
    await failOnce()
    expect(trail).toEqual(['scope:person:sessions_not_ended'])
    down = false
    await run()
    expect(logouts).toBe(1)
    expect(trail.at(-1)).toBe('scope:person:sessions_ended')
    logouts = 0
    await run()
    expect(logouts).toBe(0)
  })

  it('keeps them owed while they still cannot be ended', async () => {
    await failOnce()
    await expect(run()).rejects.toMatchObject({ code: 'sessions_not_ended' })
    expect(trail.at(-1)).toBe('scope:person:sessions_not_ended')
  })

  it('reads the entry the roster cutover writes for a failed projection', async () => {
    trail = ['scope:person:projection_failed:sessions_not_ended']
    await run()
    expect(logouts).toBe(1)
  })

  it('ends the sessions when the trail cannot be read', async () => {
    sessionTrail.latest = async () => {
      throw new Error('no database')
    }
    await run()
    expect(logouts).toBe(1)
  })
})

describe('a run with nothing owed', () => {
  it('ends no session and notes nothing', async () => {
    await run()
    expect([logouts, trail]).toEqual([0, []])
  })
})
