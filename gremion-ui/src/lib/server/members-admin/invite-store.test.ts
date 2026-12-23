// @vitest-environment node
// The statements of the invitation rows and of the reads beside them hand a moment back to the database AS TEXT. The database client converts a
// parameter that the server types as `timestamptz` through a JavaScript date, which keeps milliseconds only: a claim compared that way would not
// equal the value it was read from. So such a parameter is typed `text` first and cast in the database.
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ statements: [] as string[] }))

const sql = Object.assign(
  async (strings: TemplateStringsArray) => {
    h.statements.push(strings.join('$?'))
    return []
  },
  { json: (v: unknown) => v },
)
vi.mock('$lib/server/db', () => ({ getDb: () => sql }))
vi.mock('$lib/server/roster/ids', () => ({ rosterRead: async (_o: unknown, read: (tx: unknown) => Promise<unknown>) => read(sql) }))

import { liveGrant, liveMembership, liveTenure } from './invite-reads'
import { claimRevoke, markApplied, markFailed, markRevoked, releaseRevoke, savePlaced } from './invite-store'

const held = { id: '00000000-0000-7000-8000-000000000001', claim: '2030-01-01 10:00:00.123456+00' }

describe('a moment that goes back to the database', () => {
  it('is typed text before it is cast, in every statement of a claim and of a read bounded by a moment', async () => {
    await savePlaced(held, {})
    await markApplied(held)
    await markFailed(held, 'failed')
    await markRevoked(held)
    await releaseRevoke(held)
    await claimRevoke(held.id)
    await liveMembership('p', 'u', held.claim)
    await liveTenure('p', 's', held.claim)
    await liveGrant('p', 'r', null, held.claim)
    const all = h.statements.join('\n')
    expect(all.match(/\$\?::timestamptz/g)).toBeNull()
    // the five writes of a holder and the three bounded reads do compare with the moment
    expect(all.match(/\$\?::text::timestamptz/g)).toHaveLength(8)
  })
})
