// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

// The seconds deferResource hands to the database. What the statement does with them is in ledger.integration.test.ts.
const h = vi.hoisted(() => ({ bound: [] as unknown[] }))
vi.mock('../../db', () => ({ getDb: () => async (_sql: unknown, ...values: unknown[]) => { h.bound = values } }))

import { deferResource } from './ledger'

describe('the wait kept for a row another system asked to try later', () => {
  it.each([
    ['of 58 seconds is kept as it is', 58_000, 58],
    ['with a part of a second is rounded up', 57_123, 58],
    ['of two hours is cut to one hour', 7_200_000, 3600],
  ])('a time %s', async (_what, waitMs, seconds) => {
    await deferResource('u1', 'matrix', waitMs)
    expect(h.bound).toEqual([seconds, 'u1', 'matrix'])
  })
})
