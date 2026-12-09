// modules/handover/app/lib/server/handover/backend/tracks-client.ts
//
// The app half's typed calls to the leaf's track routes (tracks, bindings, contribution selection, the
// playbook). One function per leaf route; every call names the person who acts and their scope (the org units
// they belong to and whether they administer the install): the leaf applies its visibility rule on every route
// from those two facts, so a track outside the scope answers 404 not_found here as a HandoverServiceError.
//
// The types are what the leaf answers (camelCase, dates as ISO strings). Nothing here decides who may do what:
// that is tracks-service.ts.
import { handoverFetch } from './http'

export interface TrackBindingView {
  id: string
  kind: 'role' | 'org_unit'
  roleId: string | null
  orgUnitId: string | null
  /** The org unit the binding stands for: the unit of the role, or the unit itself. */
  resolvedOrgUnitId: string | null
}

export interface TrackView {
  id: string
  key: string
  name: string
  description: string | null
  countersignRequired: boolean
  proposalWindowDays: number
  createdBy: string | null
  createdAt: string
  archivedAt: string | null
  bindings: TrackBindingView[]
  modules: string[]
}

export type SectionSourceKind = 'module' | 'guided' | 'free'

export interface SectionView {
  id: string
  trackId: string
  sectionType: string
  sourceKind: SectionSourceKind
  moduleId: string | null
  title: string
  body: string | null
  required: boolean
  sortOrder: number
  updatedBy: string | null
  createdAt: string
  updatedAt: string
}

/** What the leaf needs to know about the caller to apply its visibility rule. */
export interface CallerScope {
  admin: boolean
  unitIds: readonly string[]
}

/** A binding as the leaf takes it: a role together with the unit it sits in, or a unit. */
export type LeafBinding = { kind: 'role'; roleId: string; resolvedOrgUnitId: string } | { kind: 'org_unit'; orgUnitId: string }

export interface LeafCreateTrack {
  key?: string | null
  name: string
  description?: string | null
  countersignRequired?: boolean
  proposalWindowDays?: number
  bindings?: LeafBinding[]
  modules?: string[]
}

export interface LeafTrackPatch {
  name?: string
  description?: string | null
  countersignRequired?: boolean
  proposalWindowDays?: number
}

export interface LeafCreateSection {
  sourceKind: SectionSourceKind
  sectionType: string
  moduleId?: string | null
  title: string
  body?: string | null
  required?: boolean
  sortOrder?: number
}

export interface LeafSectionPatch {
  title?: string
  body?: string | null
  required?: boolean
  sortOrder?: number
}

type Fetch = typeof handoverFetch

export interface TracksClient {
  list(actorId: string, scope: CallerScope): Promise<TrackView[]>
  get(actorId: string, scope: CallerScope, trackId: string): Promise<TrackView>
  create(actorId: string, scope: CallerScope, input: LeafCreateTrack): Promise<TrackView>
  update(actorId: string, scope: CallerScope, trackId: string, patch: LeafTrackPatch): Promise<TrackView>
  archive(actorId: string, scope: CallerScope, trackId: string): Promise<TrackView>
  setBindings(actorId: string, scope: CallerScope, trackId: string, bindings: LeafBinding[]): Promise<TrackView>
  setModules(actorId: string, scope: CallerScope, trackId: string, modules: string[]): Promise<TrackView>
  listSections(actorId: string, scope: CallerScope, trackId: string): Promise<SectionView[]>
  createSection(actorId: string, scope: CallerScope, trackId: string, input: LeafCreateSection): Promise<SectionView>
  updateSection(actorId: string, scope: CallerScope, trackId: string, sectionId: string, patch: LeafSectionPatch): Promise<SectionView>
}

/**
 * `?units=a,b&admin=0|1`: the ids are uuids (the leaf refuses anything else), so nothing needs escaping. An admin
 * is sent without units: the leaf does not read them for an admin, and a long list would only be refused.
 */
function scopeQuery(scope: CallerScope): string {
  const units = scope.admin ? [] : scope.unitIds
  return `units=${units.map(encodeURIComponent).join(',')}&admin=${scope.admin ? '1' : '0'}`
}

export function createTracksClient(fetchLeaf: Fetch = handoverFetch): TracksClient {
  const call = async <T>(actorId: string, scope: CallerScope, method: string, path: string, body?: unknown): Promise<T> =>
    (await fetchLeaf(`${path}?${scopeQuery(scope)}`, body === undefined ? { method } : { method, body }, actorId)) as T
  const id = encodeURIComponent

  return {
    list: (actorId, scope) => call(actorId, scope, 'GET', '/tracks'),
    get: (actorId, scope, trackId) => call(actorId, scope, 'GET', `/tracks/${id(trackId)}`),
    create: (actorId, scope, input) => call(actorId, scope, 'POST', '/tracks', input),
    update: (actorId, scope, trackId, patch) => call(actorId, scope, 'PATCH', `/tracks/${id(trackId)}`, patch),
    archive: (actorId, scope, trackId) => call(actorId, scope, 'POST', `/tracks/${id(trackId)}/archive`),
    setBindings: (actorId, scope, trackId, bindings) => call(actorId, scope, 'PUT', `/tracks/${id(trackId)}/bindings`, { bindings }),
    setModules: (actorId, scope, trackId, modules) => call(actorId, scope, 'PUT', `/tracks/${id(trackId)}/modules`, { modules }),
    listSections: (actorId, scope, trackId) => call(actorId, scope, 'GET', `/tracks/${id(trackId)}/sections`),
    createSection: (actorId, scope, trackId, input) => call(actorId, scope, 'POST', `/tracks/${id(trackId)}/sections`, input),
    updateSection: (actorId, scope, trackId, sectionId, patch) => call(actorId, scope, 'PATCH', `/sections/${id(sectionId)}`, { ...patch, trackId }),
  }
}

export const tracksClient: TracksClient = createTracksClient()
