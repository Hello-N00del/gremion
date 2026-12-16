// modules/handover/app/lib/server/handover/tracks-service.ts
//
// What a person may do with tracks and the playbook, on top of the leaf (backend/tracks-client.ts).
//
//   reading      follows the leaf's visibility rule, which the leaf enforces in its query: a track the person
//                cannot see comes back as null (listSections too), and the routes answer 404, never 403.
//   creating and administering (create, edit, bindings, contribution selection, archive): the install admin.
//   the playbook (add a section, save one): an admin, or a member of an org unit the track is bound to (a role
//                binding counts through the unit its role sits in). Which section is required, the order and
//                module sections (adding one, and changing the title or text of one) are the admin's, because
//                the completeness gate counts on them.
//
// A role binding is stored with the unit its role sits in. The unit is read here, from the roster (the offices of
// every unit through the roster port: roster-reads.ts), before the leaf is called: the leaf has no kernel tables and
// no foreign key to them, so a role or unit that does not exist is refused HERE (422 unknown_role / unknown_org_unit),
// never stored. A role id is the one the port returns (the legacy id of an office that existed at the cutover, the seat
// id of a later one); a stored one keeps resolving.
//
// Failures: TracksServiceError(status, code, details) for this file's own refusals (403 forbidden, 404 not_found,
// 422 invalid_input / unknown_role / unknown_org_unit); a refusal of the leaf is passed on as it is, a
// HandoverServiceError (looks_like_secret with its reason, too_long, binding_exists, section_limit...).
import { z } from 'zod'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import { handoverAccess, type HandoverAccess, type HandoverUser } from './access'
import { HandoverServiceError } from './backend/http'
import {
  tracksClient,
  type CallerScope,
  type LeafBinding,
  type LeafCreateSection,
  type LeafSectionPatch,
  type SectionView,
  type TrackView,
  type TracksClient,
} from './backend/tracks-client'
import { allOffices } from './roster-reads'

/** The person who acts: their id and realm roles (see access.ts). */
export type TracksUser = HandoverUser

export class TracksServiceError extends Error {
  constructor(
    readonly status: 403 | 404 | 422,
    readonly code: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(code)
    this.name = 'TracksServiceError'
  }
}

const forbidden = (): TracksServiceError => new TracksServiceError(403, 'forbidden')
const notFound = (): TracksServiceError => new TracksServiceError(404, 'not_found')

// An id in a route is anything a caller typed. One that is no guid names nothing: it is answered as an id that
// does not exist (null for a read, 404 for a write) here, before the leaf client, whose path check refuses a
// segment such as `a/b` with a plain Error (a 500 for the caller).
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isGuid = (value: string): boolean => GUID.test(value)
function assertGuid(value: string): void {
  if (!isGuid(value)) throw notFound()
}

// Kernel ids: z.guid, not z.uuid: seed units carry non-RFC ids (version nibble 0). The kernel stores them in
// lower case, so a typed upper-case id is lowered before anything looks it up or sends it on.
const id = z.guid().transform((value) => value.toLowerCase())
// The playbook position is a small number (the leaf bounds it the same way): never a count, never near int4.
const sortOrder = z.number().int().min(-1_000_000).max(1_000_000)
const bindingSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('role'), roleId: id }),
  z.strictObject({ kind: z.literal('org_unit'), orgUnitId: id }),
])
const bindingsSchema = z.array(bindingSchema).max(50)
const modulesSchema = z.array(z.string()).max(20)

const createSchema = z.strictObject({
  key: z.string().nullable().optional(),
  name: z.string().trim().min(1),
  description: z.string().nullable().optional(),
  countersignRequired: z.boolean().optional(),
  proposalWindowDays: z.number().int().min(1).max(365).optional(),
  bindings: bindingsSchema.optional(),
  modules: modulesSchema.optional(),
})

const patchSchema = z.strictObject({
  name: z.string().trim().min(1).optional(),
  description: z.string().nullable().optional(),
  countersignRequired: z.boolean().optional(),
  proposalWindowDays: z.number().int().min(1).max(365).optional(),
})

const bindingsBody = z.strictObject({ bindings: bindingsSchema })
const modulesBody = z.strictObject({ modules: modulesSchema })

const sectionCreateSchema = z.strictObject({
  sourceKind: z.enum(['module', 'guided', 'free']),
  sectionType: z.string().min(1),
  moduleId: z.string().nullable().optional(),
  title: z.string().trim().min(1),
  body: z.string().nullable().optional(),
  required: z.boolean().optional(),
  sortOrder: sortOrder.optional(),
})

const sectionSaveSchema = z
  .strictObject({
    title: z.string().trim().min(1).optional(),
    body: z.string().nullable().optional(),
    required: z.boolean().optional(),
    sortOrder: sortOrder.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'empty' })

/** The parsed input, or 422 invalid_input naming the first field that is wrong. */
function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const r = schema.safeParse(input)
  if (r.success) return r.data
  const path = r.error.issues[0]?.path ?? []
  throw new TracksServiceError(422, 'invalid_input', { field: path.length > 0 ? path.map(String).join('.') : '(body)' })
}

export interface TracksServiceDeps {
  client: TracksClient
  access: HandoverAccess
  /** The kernel's role id -> the org unit the role sits in; ids of unknown roles are absent. A failure is thrown. */
  roleUnits(roleIds: readonly string[]): Promise<ReadonlyMap<string, string>>
  /** Which of these org unit ids exist in the kernel. A failure is thrown. */
  existingOrgUnits(orgUnitIds: readonly string[]): Promise<ReadonlySet<string>>
}

export async function kernelRoleUnits(roleIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
  if (roleIds.length === 0) return new Map()
  const wanted = new Set(roleIds)
  return new Map((await allOffices()).filter((o) => wanted.has(o.id)).map((o) => [o.id, o.orgUnitId]))
}

async function kernelOrgUnits(orgUnitIds: readonly string[]): Promise<ReadonlySet<string>> {
  const found = await Promise.all(orgUnitIds.map(async (unitId) => ((await getOrgUnit(unitId)) ? unitId : null)))
  return new Set(found.filter((u): u is string => u !== null))
}

export interface TracksService {
  listVisibleTracks: (user: TracksUser) => Promise<TrackView[]>
  /** The track, or null when the person cannot see it (or it does not exist): the route answers 404. */
  getTrack: (user: TracksUser, trackId: string) => Promise<TrackView | null>
  createTrack: (user: TracksUser, input: unknown) => Promise<TrackView>
  updateTrack: (user: TracksUser, trackId: string, patch: unknown) => Promise<TrackView>
  setBindings: (user: TracksUser, trackId: string, input: unknown) => Promise<TrackView>
  setModules: (user: TracksUser, trackId: string, input: unknown) => Promise<TrackView>
  archiveTrack: (user: TracksUser, trackId: string) => Promise<TrackView>
  /** Whether the person may edit the playbook of `track` (a track they can see): an admin, or a member of a unit it is bound to. Archived tracks are read-only for everyone. */
  canEditPlaybook: (user: TracksUser, track: TrackView) => Promise<boolean>
  /** The playbook, or null when the person cannot see the track. */
  listSections: (user: TracksUser, trackId: string) => Promise<SectionView[] | null>
  createSection: (user: TracksUser, trackId: string, input: unknown) => Promise<SectionView>
  saveSection: (user: TracksUser, trackId: string, sectionId: string, body: unknown) => Promise<SectionView>
}

export function createTracksService(deps: TracksServiceDeps): TracksService {
  const { client, access } = deps

  // An admin sees every track whatever their units: the units are not sent (the leaf would not read them).
  const scopeOf = async (user: TracksUser): Promise<CallerScope> => {
    const scope = await access.visibleUnitIds(user)
    return scope.admin ? { admin: true, unitIds: [] } : scope
  }

  /** The scope of an admin, or 403. */
  async function adminScope(user: TracksUser): Promise<CallerScope> {
    const scope = await scopeOf(user)
    if (!scope.admin) throw forbidden()
    return scope
  }

  /** A leaf 404 not_found as null; everything else (including a 404 of another code) passes on. */
  async function orNull<T>(run: () => Promise<T>): Promise<T | null> {
    try {
      return await run()
    } catch (err) {
      if (err instanceof HandoverServiceError && err.status === 404 && err.code === 'not_found') return null
      throw err
    }
  }

  /** The leaf's bindings: each role with the unit it sits in (read from the kernel), each unit checked to exist. */
  async function resolveBindings(bindings: z.infer<typeof bindingsSchema>): Promise<LeafBinding[]> {
    const roleIds = bindings.flatMap((b) => (b.kind === 'role' ? [b.roleId] : []))
    const unitIds = bindings.flatMap((b) => (b.kind === 'org_unit' ? [b.orgUnitId] : []))
    const [roles, units] = await Promise.all([deps.roleUnits(roleIds), deps.existingOrgUnits(unitIds)])
    return bindings.map((b): LeafBinding => {
      if (b.kind === 'role') {
        const unit = roles.get(b.roleId)
        if (!unit) throw new TracksServiceError(422, 'unknown_role', { roleId: b.roleId })
        return { kind: 'role', roleId: b.roleId, resolvedOrgUnitId: unit }
      }
      if (!units.has(b.orgUnitId)) throw new TracksServiceError(422, 'unknown_org_unit', { orgUnitId: b.orgUnitId })
      return { kind: 'org_unit', orgUnitId: b.orgUnitId }
    })
  }

  /** Whether the person may edit the playbook of `track`: an admin, or a member of a unit it is bound to. */
  function mayEditPlaybook(scope: CallerScope, track: TrackView): boolean {
    if (scope.admin) return true
    const mine = new Set(scope.unitIds)
    return track.bindings.some((b) => (b.resolvedOrgUnitId !== null && mine.has(b.resolvedOrgUnitId)) || (b.orgUnitId !== null && mine.has(b.orgUnitId)))
  }

  /** The visible track and the right to edit its playbook, or 404 / 403. */
  async function editableTrack(user: TracksUser, trackId: string): Promise<{ scope: CallerScope; track: TrackView }> {
    assertGuid(trackId)
    const scope = await scopeOf(user)
    const track = await orNull(() => client.get(user.id, scope, trackId))
    if (!track) throw notFound()
    if (!mayEditPlaybook(scope, track)) throw forbidden()
    return { scope, track }
  }

  return {
    async listVisibleTracks(user) {
      return client.list(user.id, await scopeOf(user))
    },

    async getTrack(user, trackId) {
      if (!isGuid(trackId)) return null
      const scope = await scopeOf(user)
      return orNull(() => client.get(user.id, scope, trackId))
    },

    async createTrack(user, input) {
      const scope = await adminScope(user)
      const body = parse(createSchema, input)
      const bindings = body.bindings === undefined ? undefined : await resolveBindings(body.bindings)
      const { bindings: _unresolved, ...rest } = body
      return client.create(user.id, scope, { ...rest, ...(bindings ? { bindings } : {}) })
    },

    async updateTrack(user, trackId, patch) {
      const scope = await adminScope(user)
      assertGuid(trackId)
      return client.update(user.id, scope, trackId, parse(patchSchema, patch))
    },

    async setBindings(user, trackId, input) {
      const scope = await adminScope(user)
      assertGuid(trackId)
      const { bindings } = parse(bindingsBody, input)
      return client.setBindings(user.id, scope, trackId, await resolveBindings(bindings))
    },

    async setModules(user, trackId, input) {
      const scope = await adminScope(user)
      assertGuid(trackId)
      return client.setModules(user.id, scope, trackId, parse(modulesBody, input).modules)
    },

    async archiveTrack(user, trackId) {
      const scope = await adminScope(user)
      assertGuid(trackId)
      return client.archive(user.id, scope, trackId)
    },

    async canEditPlaybook(user, track) {
      if (track.archivedAt !== null) return false
      return mayEditPlaybook(await scopeOf(user), track)
    },

    async listSections(user, trackId) {
      if (!isGuid(trackId)) return null
      const scope = await scopeOf(user)
      return orNull(() => client.listSections(user.id, scope, trackId))
    },

    async createSection(user, trackId, input) {
      const { scope } = await editableTrack(user, trackId)
      const body: LeafCreateSection = parse(sectionCreateSchema, input)
      if (!scope.admin && (body.sourceKind === 'module' || body.required === true || body.sortOrder !== undefined)) throw forbidden()
      return client.createSection(user.id, scope, trackId, body)
    },

    async saveSection(user, trackId, sectionId, body) {
      const { scope } = await editableTrack(user, trackId)
      assertGuid(sectionId)
      const patch: LeafSectionPatch = parse(sectionSaveSchema, body)
      if (!scope.admin && (patch.required !== undefined || patch.sortOrder !== undefined)) throw forbidden()
      if (!scope.admin) {
        // a module section is the admin's to change: the gate counts on what its title and text say
        const current = (await orNull(() => client.listSections(user.id, scope, trackId)))?.find((s) => s.id === sectionId.toLowerCase())
        if (!current) throw notFound()
        if (current.sourceKind === 'module') throw forbidden()
      }
      return client.updateSection(user.id, scope, trackId, sectionId, patch)
    },
  }
}

const defaultService = createTracksService({ client: tracksClient, access: handoverAccess, roleUnits: kernelRoleUnits, existingOrgUnits: kernelOrgUnits })

export const listVisibleTracks = defaultService.listVisibleTracks
export const getTrack = defaultService.getTrack
export const createTrack = defaultService.createTrack
export const updateTrack = defaultService.updateTrack
export const setBindings = defaultService.setBindings
export const setModules = defaultService.setModules
export const archiveTrack = defaultService.archiveTrack
export const canEditPlaybook = defaultService.canEditPlaybook
export const listSections = defaultService.listSections
export const createSection = defaultService.createSection
export const saveSection = defaultService.saveSection
