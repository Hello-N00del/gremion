// modules/handover/app/lib/server/handover/contributions.ts
//
// What the modules contribute to a handover event, asked and stored.
//
// For each module the TRACK selects, one call to its provider ('<module>:handover-section', registered by the
// module itself) and one PUT /events/:id/contributions/:moduleId to the leaf with the answer:
//   ok           the provider answered; its sections are stored (items cut to 200, titles and details cut)
//   inactive     the module is not served to this customer (switched off by them or not enabled by the platform: the
//                module gate decides, a provider that is still registered is not asked), or no provider is registered
//                (not installed)
//   unavailable  the provider threw, rejected, or did not answer within 5 s, or whether the module is served could
//                not be read (an outage, never "off")
// An outage is a STORED status, never an error of the page: the event still loads, and the completeness gate keeps
// a required module section open until a gap is documented, so an outage is never read as "nothing to hand over".
// For inactive and unavailable the sections stored are the module's section types as the playbook of the track
// asks for them (plus the types the module is known to answer with), because the gate looks a contribution up by
// module and section type.
//
// WHICH org units: the ones of the track's stored bindings, read from the leaf with the install's own scope
// (the unit a role sits in, or the bound unit itself). Nothing from the client is read: a body naming other units
// is ignored, because the route gives this function an event id and nothing else.
//
// WHOSE rights: the refresh asks with the rights of the person who asks for it (the outgoing person or an admin:
// roles.ts), as `actorUserId` and `actorRoles`. A provider that holds content with its own visibility refuses an
// actor who may not read a requested unit in full, and that refusal is stored as `unavailable` for the whole
// module: never a thinned answer that would read as "nothing open".
//
// WHO READS what is stored: the actor's rights decide only what is ASKED. The stored answer is part of the event
// and the event is read by more people (the other party, witnesses, the members of the units, an admin), so a
// closed unit's content must not travel with it to somebody who could not have asked for it. That is decided at
// every way out (contribution-visibility.ts): an admin, or a person who belongs to every unit the answer covers,
// reads the items; everybody else sees the entry with its content withheld. For that, each stored payload carries
// the units it was fetched for (`orgUnitIds`).
import { getDataProvider, type HandoverSectionRequest, type HandoverSectionResult } from '$lib/server/modules/runtime-registry'
import { MODULE_MANIFESTS } from '$lib/modules/registry'
import { moduleStateForCurrentTenant, type ModuleState } from '$lib/server/module-gate'
import type { ModuleManifest } from '$lib/modules/types'
import { eventsClient, type Contribution, type ContributionStatus, type EventsClient } from './backend/events-client'
import { tracksClient, type TracksClient } from './backend/tracks-client'

/** How long a provider may take. */
export const PROVIDER_TIMEOUT_MS = 5000
/** The most items one stored section carries (the providers cap at the same number; this is the guard). */
export const SECTION_ITEM_CAP = 200
const TITLE_MAX = 300
const DETAIL_MAX = 500

/** The section types a module answers with, for a module that is off or down (the playbook may name more). */
const KNOWN_SECTION_TYPES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  board: ['open_cards'],
  minutes: ['open_action_items', 'resolutions_in_term'],
  calendar: ['upcoming_events'],
  files: ['unit_folder'],
})

type Provider = (req: HandoverSectionRequest) => Promise<HandoverSectionResult[]>

export interface ContributionDeps {
  events: Pick<EventsClient, 'get' | 'putContributions'>
  tracks: Pick<TracksClient, 'get' | 'listSections'>
  provider(moduleId: string): Provider | undefined
  /** The module gate's answer for the current tenant; `memo` is one object per refresh (one platform read at most). */
  served(moduleId: string, memo: object): Promise<ModuleState>
  now(): Date
}

export interface ContributionActor {
  id: string
  roles: readonly string[]
}

class ProviderTimeout extends Error {}

function withTimeout<T>(run: () => Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ProviderTimeout()), ms)
    let started: Promise<T>
    try {
      started = run()
    } catch (err) {
      clearTimeout(timer)
      reject(err)
      return
    }
    started.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err: unknown) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

const clip = (text: string | null, max: number): string | null => (text === null ? null : Array.from(text).length <= max ? text : `${Array.from(text).slice(0, max - 1).join('')}…`)

function payloadOf(r: HandoverSectionResult, orgUnitIds: readonly string[]): Record<string, unknown> {
  const items = r.items.slice(0, SECTION_ITEM_CAP).map((i) => ({ ...i, title: clip(i.title, TITLE_MAX) ?? '', detail: clip(i.detail, DETAIL_MAX) }))
  const totalCount = Math.max(r.totalCount, r.items.length)
  // the units it was fetched for stay with it: who may read it later is decided by them (contribution-visibility.ts)
  return { items, totalCount, truncated: r.truncated || totalCount > items.length, link: r.link, orgUnitIds: [...orgUnitIds] }
}

const emptyPayload = { items: [], totalCount: 0, truncated: false, link: null }

export interface Contributions {
  /** Asks every module the track selects and stores the answers. Returns what was stored. */
  refreshContributions: (actor: ContributionActor, eventId: string) => Promise<Contribution[]>
}

export function createContributions(deps: ContributionDeps): Contributions {
  return {
    async refreshContributions(actor, eventId) {
      const event = await deps.events.get(actor.id, eventId)
      const installScope = { admin: true, unitIds: [] as string[] }
      const track = await deps.tracks.get(actor.id, installScope, event.trackId)
      if (track.modules.length === 0) return []
      const orgUnitIds = [...new Set(track.bindings.map((b) => b.resolvedOrgUnitId ?? b.orgUnitId).filter((id): id is string => id !== null))]
      const playbook = await deps.tracks.listSections(actor.id, installScope, event.trackId)
      const request: HandoverSectionRequest = { orgUnitIds, at: deps.now().toISOString(), actorUserId: actor.id, actorRoles: [...actor.roles] }

      const sectionTypesOf = (moduleId: string): string[] => [
        ...new Set([...(KNOWN_SECTION_TYPES[moduleId] ?? []), ...playbook.filter((s) => s.sourceKind === 'module' && s.moduleId === moduleId).map((s) => s.sectionType)]),
      ]

      const memo = {}
      const unavailable = (moduleId: string) => ({ status: 'unavailable' as const, sections: sectionTypesOf(moduleId).map((sectionType) => ({ sectionType })) })

      async function one(moduleId: string): Promise<{ status: ContributionStatus; sections: { sectionType: string; payload?: unknown }[] }> {
        // a module the tenant switched off at runtime keeps its provider registered: the gate decides, not the registry
        let state: ModuleState
        try {
          state = await deps.served(moduleId, memo)
        } catch {
          console.warn(`[handover] whether the ${moduleId} module is served could not be read`)
          return unavailable(moduleId)
        }
        if (!state.served && state.reason === 'unavailable') return unavailable(moduleId)
        const provider = state.served ? deps.provider(moduleId) : undefined
        if (!provider) return { status: 'inactive', sections: sectionTypesOf(moduleId).map((sectionType) => ({ sectionType })) }
        try {
          const answer = await withTimeout(async () => provider(request), PROVIDER_TIMEOUT_MS)
          if (!Array.isArray(answer)) throw new Error('not a list')
          if (answer.length === 0) return { status: 'ok', sections: sectionTypesOf(moduleId).map((sectionType) => ({ sectionType, payload: emptyPayload })) }
          return { status: 'ok', sections: answer.map((r) => ({ sectionType: r.sectionType, payload: payloadOf(r, orgUnitIds) })) }
        } catch (err) {
          console.warn(`[handover] the ${moduleId} contribution is unavailable (${err instanceof ProviderTimeout ? 'timeout' : 'error'})`)
          return unavailable(moduleId)
        }
      }

      const answers = await Promise.all(track.modules.map(async (moduleId) => ({ moduleId, answer: await one(moduleId) })))
      const stored: Contribution[][] = []
      for (const { moduleId, answer } of answers) {
        // a module with no section type at all (unknown to the install, no section of the playbook) has nothing to show
        if (answer.sections.length === 0) continue
        stored.push(await deps.events.putContributions(actor.id, eventId, moduleId, answer))
      }
      return stored.flat()
    },
  }
}

/** The steps the selected modules declare as required for a handover (ModuleManifest.handover.requiredSteps). */
export function requiredStepsFor(moduleIds: readonly string[], manifests: readonly ModuleManifest[] = MODULE_MANIFESTS): { moduleId: string; stepId: string }[] {
  const selected = new Set(moduleIds)
  return manifests.flatMap((m) => (selected.has(m.id) ? (m.handover?.requiredSteps ?? []).map((s) => ({ moduleId: m.id, stepId: s.id })) : []))
}

const defaultContributions = createContributions({
  events: eventsClient,
  tracks: tracksClient,
  served: (moduleId, memo) => moduleStateForCurrentTenant(moduleId, memo),
  provider: (moduleId) => getDataProvider(`${moduleId}:handover-section` as 'board:handover-section') as Provider | undefined,
  now: () => new Date(),
})

export const refreshContributions = defaultContributions.refreshContributions
