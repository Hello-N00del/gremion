import { describe, expect, it, vi, beforeEach } from 'vitest'
import { Role } from '$lib/auth'

// GET /api/calendar/event-types feeds the type list of the event form. The system type "Wahl" is offered only
// while the elections module is served; the backend still lists it (the Helios automation finds the type by name).
const moduleStateForCurrentTenant = vi.fn<(id: string, memo?: object) => Promise<{ served: boolean }>>()
vi.mock('$lib/server/module-gate', () => ({
  moduleStateForCurrentTenant: (id: string, memo?: object) => moduleStateForCurrentTenant(id, memo),
}))
const listEventTypes = vi.fn()
vi.mock('$lib/server/calendar/backend/resolve', () => ({
  resolveCalendarBackendOr503: () => ({ listEventTypes }),
}))

import { GET } from './+server'

const T = (id: string, name: string, isSystem = true) => ({ id, name, color: '#000000', isSystem, createdAt: new Date('2026-01-01') })

function call(search = '') {
  return GET({
    locals: { auth: async () => ({ user: { id: 'u1', roles: [Role.Member] } }) },
    url: new URL(`http://localhost/api/calendar/event-types${search}`),
  } as unknown as Parameters<typeof GET>[0])
}
const names = async (res: Response) => ((await res.json()) as { data: Array<{ name: string }> }).data.map((t) => t.name)

beforeEach(() => {
  moduleStateForCurrentTenant.mockReset()
  listEventTypes.mockReset()
  listEventTypes.mockResolvedValue([T('t1', 'Treffen'), T('t3', 'Wahl'), T('t4', 'Soziales')])
})

describe('GET /api/calendar/event-types', () => {
  it('does not offer Wahl while elections is not served', async () => {
    moduleStateForCurrentTenant.mockResolvedValue({ served: false })
    expect(await names(await call())).toEqual(['Treffen', 'Soziales'])
  })

  it('offers Wahl while elections is served', async () => {
    moduleStateForCurrentTenant.mockResolvedValue({ served: true })
    expect(await names(await call())).toEqual(['Treffen', 'Wahl', 'Soziales'])
  })

  it('keeps the type named by ?keep=, for the form of an event that already has it', async () => {
    moduleStateForCurrentTenant.mockResolvedValue({ served: false })
    expect(await names(await call('?keep=t3'))).toEqual(['Treffen', 'Wahl', 'Soziales'])
  })

  it('does not offer Wahl when the module gate cannot be read', async () => {
    moduleStateForCurrentTenant.mockRejectedValue(new Error('no tenant'))
    expect(await names(await call())).toEqual(['Treffen', 'Soziales'])
  })
})
