// @vitest-environment node
// Who may do what with tracks and the playbook: reading follows the leaf's visibility rule (a track the person
// cannot see is null, the route answers 404, never 403), creating and administering is for the install admin,
// the playbook is edited by members of a unit the track is bound to, and a role binding is stored with the unit
// the role sits in, resolved here from the kernel's roles before the leaf is called.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from './backend/http'
import type { SectionView, TrackView, TracksClient } from './backend/tracks-client'
import { TracksServiceError, createTracksService } from './tracks-service'

const UNIT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const UNIT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const UNIT_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const ROLE_1 = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'
const ROLE_2 = 'd2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2'
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const SECTION = '0192f0c4-0000-7000-8000-0000000000b2'

const alice = { id: 'alice', roles: ['member'] }
const bob = { id: 'bob', roles: ['member'] }
const root = { id: 'root', roles: ['it-admin', 'member'] }

const view = (over: Partial<TrackView> = {}): TrackView => ({
  id: TRACK,
  key: 'vorstand',
  name: 'Vorstand',
  description: null,
  countersignRequired: false,
  proposalWindowDays: 60,
  createdBy: 'root',
  createdAt: '2027-01-01T00:00:00.000Z',
  archivedAt: null,
  bindings: [{ id: 'b1', kind: 'org_unit', roleId: null, orgUnitId: UNIT_A, resolvedOrgUnitId: UNIT_A }],
  modules: [],
  ...over,
})
const section: SectionView = {
  id: SECTION,
  trackId: TRACK,
  sectionType: 'contacts',
  sourceKind: 'guided',
  moduleId: null,
  title: 'Kontakte',
  body: null,
  required: false,
  sortOrder: 1,
  updatedBy: null,
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
}

const client = {
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  setBindings: vi.fn(),
  setModules: vi.fn(),
  listSections: vi.fn(),
  createSection: vi.fn(),
  updateSection: vi.fn(),
}
const units: Record<string, string[]> = { alice: [UNIT_A], bob: [UNIT_B], root: [] }
const access = { visibleUnitIds: vi.fn(async (u: { id: string; roles: readonly string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: units[u.id] ?? [] })) }
const roleUnits = vi.fn(async (ids: readonly string[]) => new Map(ids.filter((i) => i === ROLE_1 || i === ROLE_2).map((i) => [i, i === ROLE_1 ? UNIT_A : UNIT_C] as const)))
const existingOrgUnits = vi.fn(async (ids: readonly string[]) => new Set(ids.filter((i) => i === UNIT_A || i === UNIT_B)))

const svc = () => createTracksService({ client: client as unknown as TracksClient, access, roleUnits, existingOrgUnits })
const notFound = () => new HandoverServiceError(404, 'not_found')

async function refused(run: () => Promise<unknown>): Promise<TracksServiceError> {
  const err = await run().then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(err, 'expected a TracksServiceError').toBeInstanceOf(TracksServiceError)
  return err as TracksServiceError
}

beforeEach(() => {
  for (const f of Object.values(client)) f.mockReset()
  access.visibleUnitIds.mockClear()
  roleUnits.mockClear()
  existingOrgUnits.mockClear()
})

// An id that is no guid never reaches the leaf client: the client refuses a path segment such as `a/b` with a
// plain Error (a 500 for the caller), and the leaf would answer 404 for it anyway. The person gets that 404.
const ODD_IDS = ['a/b', '..', 'x y', 'a\b', '%2e%2e', '', 'not-a-guid', `${TRACK}/sections`]

describe('an id that is no guid', () => {
  it.each(ODD_IDS)('%j reads as not visible and the leaf is not called', async (odd) => {
    expect(await svc().getTrack(alice, odd)).toBeNull()
    expect(await svc().listSections(alice, odd)).toBeNull()
    expect(client.get).not.toHaveBeenCalled()
    expect(client.listSections).not.toHaveBeenCalled()
  })

  it.each(ODD_IDS)('%j is 404 not_found for every write and the leaf is not called', async (odd) => {
    const writes = [
      () => svc().createSection(alice, odd, { sourceKind: 'free', sectionType: 'custom', title: 'x' }),
      () => svc().saveSection(alice, odd, SECTION, { body: 'x' }),
      () => svc().saveSection(alice, TRACK, odd, { body: 'x' }),
      () => svc().updateTrack(root, odd, { name: 'x' }),
      () => svc().setBindings(root, odd, { bindings: [] }),
      () => svc().setModules(root, odd, { modules: [] }),
      () => svc().archiveTrack(root, odd),
    ]
    client.get.mockResolvedValue(view())
    for (const write of writes) expect(await refused(write), String(write)).toMatchObject({ status: 404, code: 'not_found' })
    for (const f of [client.update, client.setBindings, client.setModules, client.archive, client.createSection, client.updateSection]) expect(f).not.toHaveBeenCalled()
  })
})

describe('listVisibleTracks', () => {
  it('asks the leaf with the units of a member', async () => {
    client.list.mockResolvedValueOnce([view()])
    expect(await svc().listVisibleTracks(alice)).toEqual([view()])
    expect(client.list).toHaveBeenCalledWith('alice', { admin: false, unitIds: [UNIT_A] })
  })

  it('asks as an admin for an it-admin', async () => {
    client.list.mockResolvedValueOnce([])
    await svc().listVisibleTracks(root)
    expect(client.list).toHaveBeenCalledWith('root', { admin: true, unitIds: [] })
  })

  it('an admin sends no units at all, also when the roster has some', async () => {
    units.root = [UNIT_A, UNIT_B]
    try {
      client.list.mockResolvedValueOnce([])
      await svc().listVisibleTracks(root)
      expect(client.list).toHaveBeenCalledWith('root', { admin: true, unitIds: [] })
      client.get.mockResolvedValueOnce(view())
      await svc().getTrack(root, TRACK)
      expect(client.get).toHaveBeenCalledWith('root', { admin: true, unitIds: [] }, TRACK)
    } finally {
      units.root = []
    }
  })

  it('a failing read of the units is an error, never an empty list', async () => {
    access.visibleUnitIds.mockRejectedValueOnce(new Error('roster down'))
    await expect(svc().listVisibleTracks(alice)).rejects.toThrow('roster down')
    expect(client.list).not.toHaveBeenCalled()
  })
})

describe('getTrack', () => {
  it('a visible track is returned', async () => {
    client.get.mockResolvedValueOnce(view())
    expect(await svc().getTrack(alice, TRACK)).toEqual(view())
    expect(client.get).toHaveBeenCalledWith('alice', { admin: false, unitIds: [UNIT_A] }, TRACK)
  })

  it('a track the person cannot see is null (the route answers 404, never 403)', async () => {
    client.get.mockRejectedValueOnce(notFound())
    expect(await svc().getTrack(bob, TRACK)).toBeNull()
  })

  it('any other failure is not read as "not visible"', async () => {
    client.get.mockRejectedValueOnce(new HandoverServiceError(503, 'tenant_unavailable'))
    await expect(svc().getTrack(bob, TRACK)).rejects.toMatchObject({ status: 503 })
    client.get.mockRejectedValueOnce(new HandoverServiceError(404, 'tenant_not_provisioned'))
    await expect(svc().getTrack(bob, TRACK)).rejects.toMatchObject({ code: 'tenant_not_provisioned' })
  })
})

describe('createTrack', () => {
  it('is for the install admin: a member gets 403 and nothing is read or sent', async () => {
    const e = await refused(() => svc().createTrack(alice, { name: 'Vorstand' }))
    expect(e).toMatchObject({ status: 403, code: 'forbidden' })
    expect(client.create).not.toHaveBeenCalled()
    expect(roleUnits).not.toHaveBeenCalled()
  })

  it('a member with a bad payload still gets 403, the payload is not looked at', async () => {
    expect((await refused(() => svc().createTrack(alice, {}))).status).toBe(403)
  })

  it('a payload without a name is 422 invalid_input naming the field', async () => {
    for (const input of [{}, { name: '' }, { name: '   ' }, { name: 5 }, null, 'x', []]) {
      const e = await refused(() => svc().createTrack(root, input))
      expect(e, JSON.stringify(input)).toMatchObject({ status: 422, code: 'invalid_input' })
    }
    expect((await refused(() => svc().createTrack(root, {}))).details).toMatchObject({ field: 'name' })
    expect(client.create).not.toHaveBeenCalled()
  })

  it('an unknown field and a malformed binding are 422, too', async () => {
    for (const input of [{ name: 'x', admin: true }, { name: 'x', bindings: [{ kind: 'role' }] }, { name: 'x', bindings: [{ kind: 'org_unit', orgUnitId: 5 }] }, { name: 'x', proposalWindowDays: 0 }]) {
      expect((await refused(() => svc().createTrack(root, input))).code, JSON.stringify(input)).toBe('invalid_input')
    }
  })

  it('stores a role binding with the unit the role sits in, resolved from the kernel (shared office: two roles)', async () => {
    client.create.mockResolvedValueOnce(view())
    await svc().createTrack(root, {
      name: 'Kassenwart',
      description: 'Zwei Rollen, ein Amt',
      countersignRequired: true,
      bindings: [
        { kind: 'role', roleId: ROLE_1 },
        { kind: 'role', roleId: ROLE_2 },
        { kind: 'org_unit', orgUnitId: UNIT_B },
      ],
      modules: ['board'],
    })
    expect(roleUnits).toHaveBeenCalledWith([ROLE_1, ROLE_2])
    expect(client.create).toHaveBeenCalledWith(
      'root',
      { admin: true, unitIds: [] },
      {
        name: 'Kassenwart',
        description: 'Zwei Rollen, ein Amt',
        countersignRequired: true,
        bindings: [
          { kind: 'role', roleId: ROLE_1, resolvedOrgUnitId: UNIT_A },
          { kind: 'role', roleId: ROLE_2, resolvedOrgUnitId: UNIT_C },
          { kind: 'org_unit', orgUnitId: UNIT_B },
        ],
        modules: ['board'],
      },
    )
  })

  it('an upper-case id is looked up as the lower-case id the kernel stores: the role is found, and the leaf gets the lower-case ids', async () => {
    client.create.mockResolvedValueOnce(view())
    await svc().createTrack(root, { name: 'x', bindings: [{ kind: 'role', roleId: ROLE_1.toUpperCase() }, { kind: 'org_unit', orgUnitId: UNIT_B.toUpperCase() }] })
    expect(roleUnits).toHaveBeenCalledWith([ROLE_1])
    expect(existingOrgUnits).toHaveBeenCalledWith([UNIT_B])
    expect(client.create).toHaveBeenCalledWith('root', { admin: true, unitIds: [] }, {
      name: 'x',
      bindings: [
        { kind: 'role', roleId: ROLE_1, resolvedOrgUnitId: UNIT_A },
        { kind: 'org_unit', orgUnitId: UNIT_B },
      ],
    })
  })

  it('a role the kernel does not know is 422 unknown_role and nothing is sent', async () => {
    const stranger = 'f0f0f0f0-f0f0-4f0f-8f0f-f0f0f0f0f0f0'
    const e = await refused(() => svc().createTrack(root, { name: 'x', bindings: [{ kind: 'role', roleId: ROLE_1 }, { kind: 'role', roleId: stranger }] }))
    expect(e).toMatchObject({ status: 422, code: 'unknown_role', details: { roleId: stranger } })
    expect(client.create).not.toHaveBeenCalled()
  })

  it('an org unit the kernel does not know is 422 unknown_org_unit', async () => {
    const e = await refused(() => svc().createTrack(root, { name: 'x', bindings: [{ kind: 'org_unit', orgUnitId: UNIT_C }] }))
    expect(e).toMatchObject({ status: 422, code: 'unknown_org_unit', details: { orgUnitId: UNIT_C } })
    expect(client.create).not.toHaveBeenCalled()
  })

  it('a failing read of the kernel roles is an error, never an accepted binding', async () => {
    roleUnits.mockRejectedValueOnce(new Error('db down'))
    await expect(svc().createTrack(root, { name: 'x', bindings: [{ kind: 'role', roleId: ROLE_1 }] })).rejects.toThrow('db down')
    expect(client.create).not.toHaveBeenCalled()
  })

  it('passes the leaf refusals on: a duplicate binding, a secret in the description', async () => {
    client.create.mockRejectedValueOnce(new HandoverServiceError(409, 'binding_exists'))
    await expect(svc().createTrack(root, { name: 'x', bindings: [{ kind: 'org_unit', orgUnitId: UNIT_A }] })).rejects.toMatchObject({ status: 409, code: 'binding_exists' })
  })
})

describe('administering a track', () => {
  it.each([
    ['updateTrack', (s: ReturnType<typeof svc>) => s.updateTrack(alice, TRACK, { name: 'x' })],
    ['setBindings', (s: ReturnType<typeof svc>) => s.setBindings(alice, TRACK, { bindings: [] })],
    ['setModules', (s: ReturnType<typeof svc>) => s.setModules(alice, TRACK, { modules: [] })],
    ['archiveTrack', (s: ReturnType<typeof svc>) => s.archiveTrack(alice, TRACK)],
  ])('%s is admin only: a member of the bound unit gets 403', async (_n, run) => {
    expect((await refused(() => run(svc()))).status).toBe(403)
    for (const f of Object.values(client)) expect(f).not.toHaveBeenCalled()
  })

  it('updateTrack sends the patch, setBindings resolves roles, archive and modules go through', async () => {
    client.update.mockResolvedValueOnce(view())
    await svc().updateTrack(root, TRACK, { countersignRequired: true })
    expect(client.update).toHaveBeenCalledWith('root', { admin: true, unitIds: [] }, TRACK, { countersignRequired: true })
    client.setBindings.mockResolvedValueOnce(view())
    await svc().setBindings(root, TRACK, { bindings: [{ kind: 'role', roleId: ROLE_2 }] })
    expect(client.setBindings).toHaveBeenCalledWith('root', { admin: true, unitIds: [] }, TRACK, [{ kind: 'role', roleId: ROLE_2, resolvedOrgUnitId: UNIT_C }])
    client.setModules.mockResolvedValueOnce(view())
    await svc().setModules(root, TRACK, { modules: ['board', 'files'] })
    expect(client.setModules).toHaveBeenCalledWith('root', { admin: true, unitIds: [] }, TRACK, ['board', 'files'])
    client.archive.mockResolvedValueOnce(view())
    await svc().archiveTrack(root, TRACK)
    expect(client.archive).toHaveBeenCalledWith('root', { admin: true, unitIds: [] }, TRACK)
  })

  it('an empty or malformed patch is 422', async () => {
    expect((await refused(() => svc().updateTrack(root, TRACK, { proposalWindowDays: 'x' }))).code).toBe('invalid_input')
    expect((await refused(() => svc().setBindings(root, TRACK, {}))).code).toBe('invalid_input')
    expect((await refused(() => svc().setModules(root, TRACK, { modules: 'board' }))).code).toBe('invalid_input')
  })
})

describe('the playbook', () => {
  it('listSections is null for a track the person cannot see', async () => {
    client.listSections.mockRejectedValueOnce(notFound())
    expect(await svc().listSections(bob, TRACK)).toBeNull()
    client.listSections.mockResolvedValueOnce([section])
    expect(await svc().listSections(alice, TRACK)).toEqual([section])
  })

  it('saveSection: a member of the bound unit saves, the leaf is asked with the track', async () => {
    client.get.mockResolvedValueOnce(view())
    client.listSections.mockResolvedValueOnce([section])
    client.updateSection.mockResolvedValueOnce(section)
    expect(await svc().saveSection(alice, TRACK, SECTION, { body: 'Ordner Finanzen, Aktenschrank 2' })).toEqual(section)
    expect(client.updateSection).toHaveBeenCalledWith('alice', { admin: false, unitIds: [UNIT_A] }, TRACK, SECTION, { body: 'Ordner Finanzen, Aktenschrank 2' })
  })

  it('saveSection: a role binding counts through the unit it resolved to', async () => {
    client.get.mockResolvedValueOnce(view({ bindings: [{ id: 'b', kind: 'role', roleId: ROLE_1, orgUnitId: null, resolvedOrgUnitId: UNIT_A }] }))
    client.listSections.mockResolvedValueOnce([section])
    client.updateSection.mockResolvedValueOnce(section)
    await svc().saveSection(alice, TRACK, SECTION, { title: 'Neu' })
    expect(client.updateSection).toHaveBeenCalled()
  })

  it('saveSection: a track the person cannot see is 404, not 403', async () => {
    client.get.mockRejectedValueOnce(notFound())
    const e = await refused(() => svc().saveSection(bob, TRACK, SECTION, { body: 'x' }))
    expect(e).toMatchObject({ status: 404, code: 'not_found' })
    expect(client.updateSection).not.toHaveBeenCalled()
  })

  it('saveSection: a person who sees the track without belonging to its unit (a signatory) gets 403', async () => {
    client.get.mockResolvedValueOnce(view({ bindings: [{ id: 'b', kind: 'org_unit', roleId: null, orgUnitId: UNIT_A, resolvedOrgUnitId: UNIT_A }] }))
    const e = await refused(() => svc().saveSection(bob, TRACK, SECTION, { body: 'x' }))
    expect(e).toMatchObject({ status: 403, code: 'forbidden' })
    expect(client.updateSection).not.toHaveBeenCalled()
  })

  it('saveSection: an unbound track is edited by the admin only', async () => {
    client.get.mockResolvedValueOnce(view({ bindings: [] }))
    expect((await refused(() => svc().saveSection(alice, TRACK, SECTION, { body: 'x' }))).status).toBe(403)
    client.get.mockResolvedValueOnce(view({ bindings: [] }))
    client.updateSection.mockResolvedValueOnce(section)
    await svc().saveSection(root, TRACK, SECTION, { body: 'x' })
    expect(client.updateSection).toHaveBeenCalledTimes(1)
  })

  it('saveSection: which section is required, and the order, are the admin\'s: a member sending them gets 403', async () => {
    client.get.mockResolvedValue(view())
    expect((await refused(() => svc().saveSection(alice, TRACK, SECTION, { required: false }))).status).toBe(403)
    expect((await refused(() => svc().saveSection(alice, TRACK, SECTION, { sortOrder: 3 }))).status).toBe(403)
    expect(client.updateSection).not.toHaveBeenCalled()
    client.updateSection.mockResolvedValueOnce(section)
    await svc().saveSection(root, TRACK, SECTION, { required: true })
    expect(client.updateSection).toHaveBeenCalledTimes(1)
  })

  it('saveSection: an empty edit, an unknown field and a wrong type are 422', async () => {
    client.get.mockResolvedValue(view())
    for (const body of [{}, { sectionType: 'contacts' }, { title: 5 }, { body: 5 }, null]) {
      expect((await refused(() => svc().saveSection(alice, TRACK, SECTION, body))).code, JSON.stringify(body)).toBe('invalid_input')
    }
  })

  it('saveSection: the leaf refusal of a secret reaches the caller with its reason', async () => {
    client.get.mockResolvedValueOnce(view())
    client.listSections.mockResolvedValueOnce([section])
    client.updateSection.mockRejectedValueOnce(new HandoverServiceError(422, 'looks_like_secret', { reason: 'password_label', field: 'body' }))
    await expect(svc().saveSection(alice, TRACK, SECTION, { body: 'Passwort: hunter2hunter2' })).rejects.toMatchObject({ status: 422, code: 'looks_like_secret', details: { reason: 'password_label' } })
  })

  it('saveSection: a module section is the admin\'s: a member of the unit gets 403 and nothing is sent, the admin saves it', async () => {
    const moduleSection: SectionView = { ...section, id: '0192f0c4-0000-7000-8000-0000000000c4', sourceKind: 'module', sectionType: 'open_cards', moduleId: 'board', title: 'Offene Karten' }
    client.get.mockResolvedValue(view())
    client.listSections.mockResolvedValue([section, moduleSection])
    const e = await refused(() => svc().saveSection(alice, TRACK, moduleSection.id, { title: 'Nichts', body: null }))
    expect(e).toMatchObject({ status: 403, code: 'forbidden' })
    expect(client.updateSection).not.toHaveBeenCalled()
    client.updateSection.mockResolvedValueOnce(moduleSection)
    await svc().saveSection(root, TRACK, moduleSection.id, { title: 'Offene Karten (Vorstand)' })
    expect(client.updateSection).toHaveBeenCalledTimes(1)
  })

  it('saveSection: a section the track does not have is 404 for a member, before the leaf is asked to change anything', async () => {
    const other = '0192f0c4-0000-7000-8000-0000000000c3'
    client.get.mockResolvedValueOnce(view())
    client.listSections.mockResolvedValueOnce([section])
    expect(await refused(() => svc().saveSection(alice, TRACK, other, { body: 'x' }))).toMatchObject({ status: 404, code: 'not_found' })
    expect(client.updateSection).not.toHaveBeenCalled()
  })

  it('a position outside the small range is 422 invalid_input on create and on save (never sent to the leaf)', async () => {
    client.get.mockResolvedValue(view())
    client.listSections.mockResolvedValue([section])
    for (const sortOrder of [2147483648, 2147483647, 1_000_001, -1_000_001, 1.5]) {
      const c = await refused(() => svc().createSection(root, TRACK, { sourceKind: 'guided', sectionType: 'contacts', title: 'K', sortOrder }))
      expect(c, String(sortOrder)).toMatchObject({ status: 422, code: 'invalid_input', details: { field: 'sortOrder' } })
      const p = await refused(() => svc().saveSection(root, TRACK, SECTION, { sortOrder }))
      expect(p, String(sortOrder)).toMatchObject({ status: 422, code: 'invalid_input', details: { field: 'sortOrder' } })
    }
    expect(client.createSection).not.toHaveBeenCalled()
    expect(client.updateSection).not.toHaveBeenCalled()
  })

  it('createSection: a member of the unit adds a guided or free section; module sections and required are the admin\'s', async () => {
    client.get.mockResolvedValue(view())
    client.createSection.mockResolvedValue(section)
    await svc().createSection(alice, TRACK, { sourceKind: 'guided', sectionType: 'contacts', title: 'Kontakte' })
    await svc().createSection(alice, TRACK, { sourceKind: 'free', sectionType: 'custom', title: 'Notizen', body: 'x' })
    expect(client.createSection).toHaveBeenCalledTimes(2)
    expect((await refused(() => svc().createSection(alice, TRACK, { sourceKind: 'module', sectionType: 'open_cards', moduleId: 'board', title: 'Karten' }))).status).toBe(403)
    expect((await refused(() => svc().createSection(alice, TRACK, { sourceKind: 'guided', sectionType: 'contacts', title: 'K', required: true }))).status).toBe(403)
    await svc().createSection(root, TRACK, { sourceKind: 'module', sectionType: 'open_cards', moduleId: 'board', title: 'Karten', required: true })
    expect(client.createSection).toHaveBeenCalledTimes(3)
  })

  it('createSection: not visible is 404, visible but not of the unit is 403, a bad payload is 422', async () => {
    client.get.mockRejectedValueOnce(notFound())
    expect((await refused(() => svc().createSection(bob, TRACK, { sourceKind: 'free', sectionType: 'custom', title: 'x' }))).status).toBe(404)
    client.get.mockResolvedValueOnce(view())
    expect((await refused(() => svc().createSection(bob, TRACK, { sourceKind: 'free', sectionType: 'custom', title: 'x' }))).status).toBe(403)
    client.get.mockResolvedValueOnce(view())
    expect((await refused(() => svc().createSection(alice, TRACK, { sourceKind: 'free', sectionType: 'custom' }))).code).toBe('invalid_input')
  })
})
