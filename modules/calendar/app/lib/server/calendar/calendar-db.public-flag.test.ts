// The event the store answers with says whether it was put into the shared calendar (is_public): the rule for
// who sees a date reads it from there.
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ isPublic: null as unknown }))
vi.mock('$lib/server/db', () => ({
  getDb: () => async (strings: TemplateStringsArray) =>
    strings.join('?').includes('FROM calendar_events')
      ? [{ id: '2f9e8b10-7a41-4f3d-9c55-0a1b2c3d4e5f', source: 'manual', is_public: h.isPublic }]
      : [],
}))
vi.mock('$lib/server/config', () => ({ readConfig: () => ({}) }))

import { getEvent } from './calendar-db'

describe('calendar store: the public flag of an event', () => {
  it.each([
    [true, true],
    [false, false],
    [null, false],
  ])('a stored %s reads as %s', async (stored, read) => {
    h.isPublic = stored
    expect((await getEvent('2f9e8b10-7a41-4f3d-9c55-0a1b2c3d4e5f'))!.isPublic).toBe(read)
  })
})
