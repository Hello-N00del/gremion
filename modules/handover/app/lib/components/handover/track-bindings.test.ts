// Binding offices to a track, end to end without a database: the picker, the browser call, the real PUT route
// and service, a fake leaf that stores what it is sent, and the real list load that shows the names.
//
//   - binding two offices posts BOTH kernel ids (and no name) all the way to the leaf
//   - a later rename of the office in the kernel changes nothing stored: the leaf's rows are byte-identical,
//     and the screen shows the new name because it reads the name at load time
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import BindingPicker from './BindingPicker.svelte'
import { createTrackClient } from '$lib/handover/track-client'
import type { BindingSelection } from '$lib/handover/track-card'

const U1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const R1 = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'
const R2 = 'd2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2'
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'

type Stored = { id: string; kind: string; roleId: string | null; orgUnitId: string | null; resolvedOrgUnitId: string | null }

const h = vi.hoisted(() => ({
  store: [] as Array<Record<string, unknown>>,
  setBindingsCalls: [] as unknown[][],
  roleRows: [] as Array<{ id: string; name: string; org_unit_id: string }>,
  unitName: 'StuRa',
}))

// the leaf: setBindings stores what it is given; list shows the stored bindings of the track
vi.mock('$lib/server/handover/backend/tracks-client', () => ({
  tracksClient: {
    setBindings: async (...args: unknown[]) => {
      h.setBindingsCalls.push(args)
      const bindings = args[3] as Array<{ kind: string; roleId?: string; orgUnitId?: string; resolvedOrgUnitId?: string }>
      h.store = bindings.map((b, i): Stored => ({
        id: `bind-${i}`,
        kind: b.kind,
        roleId: b.roleId ?? null,
        orgUnitId: b.orgUnitId ?? null,
        resolvedOrgUnitId: b.resolvedOrgUnitId ?? b.orgUnitId ?? null,
      }))
      return { id: TRACK }
    },
    list: async () => [
      {
        id: TRACK, key: 'k', name: 'Finanzreferat', description: null, countersignRequired: false, proposalWindowDays: 60,
        createdBy: null, createdAt: 'x', archivedAt: null, bindings: h.store, modules: [],
      },
    ],
  },
}))
vi.mock('$lib/server/handover/access', () => {
  const access = { visibleUnitIds: async (u: { roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: [] }) }
  return { handoverAccess: access, visibleUnitIds: access.visibleUnitIds }
})
vi.mock('$lib/server/handover/roster-reads', () => ({ allOffices: async () => h.roleRows.map((r) => ({ id: r.id, name: r.name, orgUnitId: r.org_unit_id })) }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: async () => null,
  listOrgUnits: async () => [{ id: U1, name: h.unitName }],
}))

import { PUT } from '../../../routes/api/handover/tracks/[id]/bindings/+server'
import { load } from '../../../routes/handover/+page.server'

const root = { id: 'root', roles: ['it-admin', 'member'] }

// the browser's fetch, answered by the real route handler
const fetchViaRoute = vi.fn(async (_url: string, init: RequestInit) =>
  PUT({ locals: { auth: async () => ({ user: root }) }, params: { id: TRACK }, request: new Request('http://x.invalid', init) } as never),
)

beforeEach(() => {
  h.store = []
  h.setBindingsCalls = []
  h.unitName = 'StuRa'
  h.roleRows = [
    { id: R1, name: 'Finanzreferentin', org_unit_id: U1 },
    { id: R2, name: 'Vorsitzende', org_unit_id: U1 },
  ]
  fetchViaRoute.mockClear()
})
afterEach(cleanup)

const cards = async () => (await (load as unknown as (e: unknown) => Promise<{ tracks: Array<{ bindings: unknown[] }> }>)({ locals: { auth: async () => ({ user: root }) } })).tracks[0]!.bindings

describe('binding offices to a track', () => {
  it('two chosen roles are posted as both kernel ids, with the unit each sits in, and no name', async () => {
    const onchange = vi.fn()
    render(BindingPicker, {
      units: [{ id: U1, name: 'StuRa' }],
      roles: [{ id: R1, name: 'Finanzreferentin', orgUnitId: U1 }, { id: R2, name: 'Vorsitzende', orgUnitId: U1 }],
      selected: [],
      onchange,
    })
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Finanzreferentin' }))
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Vorsitzende' }))
    const selection = onchange.mock.calls.at(-1)![0] as BindingSelection[]

    const client = createTrackClient(fetchViaRoute as never)
    const result = await client.setBindings(TRACK, selection)
    expect(result).toEqual({ ok: true, data: { id: TRACK } })

    expect(fetchViaRoute.mock.calls[0]![0]).toBe(`/api/handover/tracks/${TRACK}/bindings`)
    const body = JSON.parse(fetchViaRoute.mock.calls[0]![1].body as string)
    expect(body).toEqual({ bindings: [{ kind: 'role', roleId: R1 }, { kind: 'role', roleId: R2 }] })
    expect(h.setBindingsCalls).toHaveLength(1)
    expect(h.setBindingsCalls[0]![3]).toEqual([
      { kind: 'role', roleId: R1, resolvedOrgUnitId: U1 },
      { kind: 'role', roleId: R2, resolvedOrgUnitId: U1 },
    ])
    expect(JSON.stringify(h.setBindingsCalls)).not.toMatch(/Finanzreferentin|Vorsitzende|StuRa/)
  })

  it('a later rename of the office in the kernel changes nothing stored; the screen shows the new name', async () => {
    const client = createTrackClient(fetchViaRoute as never)
    await client.setBindings(TRACK, [{ kind: 'role', roleId: R1 }, { kind: 'role', roleId: R2 }])
    const before = JSON.stringify(h.store)
    const calls = h.setBindingsCalls.length

    expect(await cards()).toMatchObject([{ roleName: 'Finanzreferentin', unitName: 'StuRa' }, { roleName: 'Vorsitzende' }])

    h.roleRows = [
      { id: R1, name: 'Kassenwartin', org_unit_id: U1 },
      { id: R2, name: 'Erste Vorsitzende', org_unit_id: U1 },
    ]
    h.unitName = 'Studierendenrat'

    expect(JSON.stringify(h.store)).toBe(before)
    expect(h.setBindingsCalls).toHaveLength(calls)
    expect(await cards()).toMatchObject([
      { roleId: R1, roleName: 'Kassenwartin', unitName: 'Studierendenrat' },
      { roleId: R2, roleName: 'Erste Vorsitzende', unitName: 'Studierendenrat' },
    ])
    expect(JSON.stringify(h.store)).toBe(before)
    expect(h.store).toHaveLength(2)
  })

  it('a role that is not in the kernel is refused by the route as unknown_role, and nothing reaches the leaf', async () => {
    h.roleRows = []
    const result = await createTrackClient(fetchViaRoute as never).setBindings(TRACK, [{ kind: 'role', roleId: R1 }])
    expect(result).toMatchObject({ ok: false, status: 422, code: 'unknown_role' })
    expect(h.setBindingsCalls).toHaveLength(0)
  })
})
