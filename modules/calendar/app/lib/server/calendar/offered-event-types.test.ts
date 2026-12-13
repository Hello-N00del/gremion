import { describe, expect, it, vi, beforeEach } from 'vitest'

// The event type "Wahl" belongs to the elections module. While that module is not served to the customer the
// calendar must not offer it: an event of a type that leads nowhere. The gate is the module gate (level 1 and
// level 2), not a flag of the calendar's own.
const moduleStateForCurrentTenant = vi.fn<(id: string, memo?: object) => Promise<{ served: boolean }>>()
vi.mock('$lib/server/module-gate', () => ({
  moduleStateForCurrentTenant: (id: string, memo?: object) => moduleStateForCurrentTenant(id, memo),
}))

import { electionsServed, offeredEventTypes } from './offered-event-types'

const type = (id: string, name: string, isSystem = true) => ({ id, name, color: '#000000', isSystem })
const TYPES = [type('t1', 'Treffen'), type('t2', 'Frist'), type('t3', 'Wahl'), type('t4', 'Soziales')]

beforeEach(() => {
  moduleStateForCurrentTenant.mockReset()
})

describe('offeredEventTypes', () => {
  it('leaves out the system type Wahl while elections is not served', () => {
    expect(offeredEventTypes(TYPES, false).map((t) => t.name)).toEqual(['Treffen', 'Frist', 'Soziales'])
  })

  it('offers every type while elections is served', () => {
    expect(offeredEventTypes(TYPES, true).map((t) => t.name)).toEqual(['Treffen', 'Frist', 'Wahl', 'Soziales'])
  })

  it('does not touch a custom type that someone named Wahl', () => {
    const custom = [...TYPES, type('t9', 'Wahl', false)]
    expect(offeredEventTypes(custom, false).map((t) => t.id)).toEqual(['t1', 't2', 't4', 't9'])
  })

  it('keeps the type an event already has, so the edit form still shows it', () => {
    expect(offeredEventTypes(TYPES, false, 't3').map((t) => t.name)).toEqual(['Treffen', 'Frist', 'Wahl', 'Soziales'])
  })
})

describe('electionsServed', () => {
  it('asks the module gate about elections, with the request as memo', async () => {
    moduleStateForCurrentTenant.mockResolvedValue({ served: true })
    const locals = {}
    expect(await electionsServed(locals)).toBe(true)
    expect(moduleStateForCurrentTenant).toHaveBeenCalledWith('elections', locals)
  })

  it('is false when the gate says off', async () => {
    moduleStateForCurrentTenant.mockResolvedValue({ served: false })
    expect(await electionsServed({})).toBe(false)
  })

  it('is false, not an error, when the gate cannot answer', async () => {
    moduleStateForCurrentTenant.mockRejectedValue(new Error('no tenant'))
    expect(await electionsServed({})).toBe(false)
  })
})
