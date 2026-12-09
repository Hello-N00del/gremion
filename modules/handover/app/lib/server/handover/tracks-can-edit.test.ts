// @vitest-environment node
// canEditPlaybook: the one rule the track page shows an editor by. An admin and a member of a unit the track is
// bound to (directly, or through the unit of a bound role) may edit; a signatory who sits in no bound unit, and
// everyone on an archived track, may not.
import { describe, expect, it, vi } from 'vitest'
import { createTracksService } from './tracks-service'
import type { TrackView } from './backend/tracks-client'

const UNIT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ROLE = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'

const track = (over: Partial<TrackView> = {}): TrackView => ({
  id: '0192f0c4-0000-7000-8000-0000000000a1',
  key: 'k',
  name: 'Finanzreferat',
  description: null,
  countersignRequired: false,
  proposalWindowDays: 60,
  createdBy: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  archivedAt: null,
  bindings: [{ id: 'b1', kind: 'role', roleId: ROLE, orgUnitId: null, resolvedOrgUnitId: UNIT }],
  modules: [],
  ...over,
})

const service = (scope: { admin: boolean; unitIds: string[] }) =>
  createTracksService({
    client: {} as never,
    access: { visibleUnitIds: vi.fn(async () => scope) },
    roleUnits: async () => new Map(),
    existingOrgUnits: async () => new Set(),
  })
const user = { id: 'alice', roles: ['member'] }

describe('canEditPlaybook', () => {
  it('a member of the unit a bound role sits in may edit', async () => {
    expect(await service({ admin: false, unitIds: [UNIT] }).canEditPlaybook(user, track())).toBe(true)
  })

  it('a member of a unit the track is bound to directly may edit', async () => {
    const t = track({ bindings: [{ id: 'b2', kind: 'org_unit', roleId: null, orgUnitId: UNIT, resolvedOrgUnitId: UNIT }] })
    expect(await service({ admin: false, unitIds: [UNIT] }).canEditPlaybook(user, t)).toBe(true)
  })

  it('a person in another unit (a signatory) may not', async () => {
    expect(await service({ admin: false, unitIds: [OTHER] }).canEditPlaybook(user, track())).toBe(false)
    expect(await service({ admin: false, unitIds: [] }).canEditPlaybook(user, track())).toBe(false)
  })

  it('a track bound to nothing is edited by the admin only', async () => {
    expect(await service({ admin: false, unitIds: [UNIT] }).canEditPlaybook(user, track({ bindings: [] }))).toBe(false)
    expect(await service({ admin: true, unitIds: [] }).canEditPlaybook(user, track({ bindings: [] }))).toBe(true)
  })

  it('an archived track is read-only for everyone, the admin included', async () => {
    const archived = track({ archivedAt: '2026-12-05T00:00:00.000Z' })
    expect(await service({ admin: true, unitIds: [] }).canEditPlaybook(user, archived)).toBe(false)
    expect(await service({ admin: false, unitIds: [UNIT] }).canEditPlaybook(user, archived)).toBe(false)
  })
})
