import { describe, test, expect, vi, beforeEach } from 'vitest'

// The legend of the calendar lists the event types the form offers: the system type "Wahl" only while the
// elections module is served to the customer.
const moduleStateForCurrentTenant = vi.fn<(id: string, memo?: object) => Promise<{ served: boolean }>>()
vi.mock('$lib/server/module-gate', () => ({
  moduleStateForCurrentTenant: (id: string, memo?: object) => moduleStateForCurrentTenant(id, memo),
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnits: async () => [],
  getOrgUnitIdsWithOfficesForUser: async () => [],
}))
vi.mock('$lib/server/calendar/backend/resolve', () => ({
  resolveCalendarBackendForPage: () => ({
    listEventTypes: async () => [
      { id: 't1', name: 'Treffen', color: '#3b82f6', isSystem: true },
      { id: 't3', name: 'Wahl', color: '#8b5cf6', isSystem: true },
    ],
  }),
}))

import { load } from './+page.server'

const stub = () => ({ locals: { auth: async () => null } }) as unknown as Parameters<typeof load>[0]
const legend = async () => ((await load(stub())) as { eventTypes: Array<{ name: string }> }).eventTypes.map((t) => t.name)

beforeEach(() => {
  moduleStateForCurrentTenant.mockReset()
})

describe('calendar page: event type legend', () => {
  test('without Wahl while elections is not served', async () => {
    moduleStateForCurrentTenant.mockResolvedValue({ served: false })
    expect(await legend()).toEqual(['Treffen'])
  })

  test('with Wahl while elections is served', async () => {
    moduleStateForCurrentTenant.mockResolvedValue({ served: true })
    expect(await legend()).toEqual(['Treffen', 'Wahl'])
  })
})
