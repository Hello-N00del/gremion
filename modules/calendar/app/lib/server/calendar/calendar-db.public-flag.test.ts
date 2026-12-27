// The event the store answers with says whether it was put into the shared calendar (is_public) and what
// entered it (source): the rule for who sees a date reads both from there. An update changes no source.
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ isPublic: null as unknown, source: 'manual', statements: [] as string[] }))
vi.mock('$lib/server/db', () => {
  const tag = async (strings: TemplateStringsArray) => {
    const text = strings.join('?')
    h.statements.push(text)
    return text.includes('FROM calendar_events')
      ? [{ id: '2f9e8b10-7a41-4f3d-9c55-0a1b2c3d4e5f', source: h.source, is_public: h.isPublic }]
      : []
  }
  return { getDb: () => Object.assign(tag, { begin: async (work: (tx: typeof tag) => unknown) => work(tag) }) }
})
vi.mock('$lib/server/config', () => ({ readConfig: () => ({}) }))

import { getEvent, updateEvent } from './calendar-db'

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

describe('calendar store: the source of an event', () => {
  it.each(['manual', 'helios'])('a stored %s reads as it is', async (source) => {
    h.source = source
    expect((await getEvent('2f9e8b10-7a41-4f3d-9c55-0a1b2c3d4e5f'))!.source).toBe(source)
  })

  it('an update writes none, whatever its input holds', async () => {
    h.statements.length = 0
    const input = { title: 'Neu', source: 'helios' }
    await updateEvent('2f9e8b10-7a41-4f3d-9c55-0a1b2c3d4e5f', input)
    const written = h.statements.filter((text) => text.includes('UPDATE calendar_events'))
    expect(written).toHaveLength(1)
    expect(written[0]).not.toMatch(/\bsource\b/)
  })
})
